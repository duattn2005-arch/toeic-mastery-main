"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { getCurrentProfile } from "@/lib/auth";
import { balancedReviewDay, computeNextReview, srsDay, srsDayKey, srsDueCutoff, type ReviewRating } from "@/lib/services/spaced-repetition";
import { touchStudyStreak } from "@/lib/services/study-streak";
import { canUseSavedWordReview } from "@/lib/constants/saved-word-review";

export interface ActionResult {
  error?: string;
}

export async function startLearningWordsAction(vocabularyWordIds: string[]): Promise<ActionResult> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập" };

  // Outside a $transaction — each word is an independent upsert, and topics
  // with many words (band-tier topics run up to 18) risk the default 5s
  // interactive-transaction timeout (P2028) over a slower connection; same
  // fix already applied elsewhere for the same reason.
  await Promise.all(
    vocabularyWordIds.map((vocabularyWordId) =>
      db.userVocabulary.upsert({
        where: { userId_vocabularyWordId: { userId: profile.id, vocabularyWordId } },
        create: { userId: profile.id, vocabularyWordId, nextReviewDate: new Date() },
        update: {},
      })
    )
  );

  revalidatePath("/vocabulary");
  return {};
}

/** Shared by the graded review flow and the flashcard/quiz/matching games —
 * one SRS update, one place. `existing` must already belong to `profile`. */
async function applyReview(
  existing: {
    id: string;
    userId: string;
    repetitions: number;
    intervalDays: number;
    easeFactor: number;
    isLearned: boolean;
    lastReviewedAt: Date | null;
    nextReviewDate: Date;
  },
  rating: ReviewRating
) {
  const result = computeNextReview(existing, rating);

  // A freshly scheduled mastered review lands on the least busy day around
  // its interval (balancedReviewDay), so words learned together don't all
  // come back together. Same-day repeats keep their schedule untouched.
  const rescheduled = result.isLearned && result.intervalDays >= 4 && result.nextReviewDate.getTime() !== existing.nextReviewDate.getTime();
  if (rescheduled) {
    const fuzz = Math.max(1, Math.round(result.intervalDays * 0.2));
    const load = await db.userVocabulary.groupBy({
      by: ["nextReviewDate"],
      where: {
        userId: existing.userId,
        id: { not: existing.id },
        nextReviewDate: { gte: srsDay(Math.max(2, result.intervalDays - fuzz)), lte: srsDay(result.intervalDays + fuzz) },
      },
      _count: { _all: true },
    });
    const { day, offset } = balancedReviewDay(result.intervalDays, new Map(load.map((l) => [srsDayKey(l.nextReviewDate), l._count._all])));
    result.nextReviewDate = day;
    result.intervalDays = offset;
  }

  await db.$transaction([
    db.userVocabulary.update({
      where: { id: existing.id },
      data: {
        repetitions: result.repetitions,
        intervalDays: result.intervalDays,
        easeFactor: result.easeFactor,
        nextReviewDate: result.nextReviewDate,
        lastReviewedAt: new Date(),
        isLearned: result.isLearned,
      },
    }),
    db.vocabularyReview.create({
      data: {
        userVocabularyId: existing.id,
        rating,
        previousInterval: existing.intervalDays,
        newInterval: result.intervalDays,
        previousEase: existing.easeFactor,
        newEase: result.easeFactor,
      },
    }),
  ]);
}

/**
 * Same SRS update as a graded flashcard rating, but keyed by `vocabularyWordId` (what
 * the study-game components actually know about a word) and auto-starts
 * tracking if this is the first time the word's been practiced anywhere —
 * so playing a game with a not-yet-tracked word still counts, exactly like
 * `startLearningWordsAction` + a review would. This is what makes "Từ vựng
 * đã học" (and the XP derived from it) move when playing games, not just
 * when using the dedicated /vocabulary/review flow.
 */
export async function practiceVocabularyWordAction(vocabularyWordId: string, rating: ReviewRating): Promise<ActionResult> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập" };

  const existing = await db.userVocabulary.upsert({
    where: { userId_vocabularyWordId: { userId: profile.id, vocabularyWordId } },
    create: { userId: profile.id, vocabularyWordId, nextReviewDate: new Date() },
    update: {},
  });

  await applyReview(existing, rating);

  revalidatePath("/dashboard");
  return {};
}

/** One SRS rating for a word in Đã lưu ("Từ đã lưu" review mode) — same
 * rules as the web words (computeNextReview), with the next review spread to
 * the least busy day among the learner's saved words. No daily cap. */
export async function practiceSavedWordAction(savedWordId: string, rating: ReviewRating): Promise<ActionResult> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập" };
  if (!canUseSavedWordReview(profile.email)) return { error: "Tính năng chưa mở cho tài khoản này" };

  const existing = await db.savedWord.findFirst({ where: { id: savedWordId, userId: profile.id } });
  if (!existing) return { error: "Không tìm thấy từ đã lưu" };

  const result = computeNextReview(existing, rating);
  if (result.isLearned && result.intervalDays >= 4 && result.nextReviewDate.getTime() !== existing.nextReviewDate.getTime()) {
    const fuzz = Math.max(1, Math.round(result.intervalDays * 0.2));
    const load = await db.savedWord.groupBy({
      by: ["nextReviewDate"],
      where: {
        userId: profile.id,
        id: { not: existing.id },
        nextReviewDate: { gte: srsDay(Math.max(2, result.intervalDays - fuzz)), lte: srsDay(result.intervalDays + fuzz) },
      },
      _count: { _all: true },
    });
    const { day, offset } = balancedReviewDay(result.intervalDays, new Map(load.map((l) => [srsDayKey(l.nextReviewDate), l._count._all])));
    result.nextReviewDate = day;
    result.intervalDays = offset;
  }

  await db.savedWord.update({
    where: { id: existing.id },
    data: {
      repetitions: result.repetitions,
      intervalDays: result.intervalDays,
      easeFactor: result.easeFactor,
      nextReviewDate: result.nextReviewDate,
      lastReviewedAt: new Date(),
      isLearned: result.isLearned,
    },
  });

  revalidatePath("/dashboard");
  return {};
}

/**
 * Switches /vocabulary/review between the web words ("WEB") and Đã lưu
 * ("SAVED"). Going to SAVED pauses the web schedule; coming back pushes every
 * web word that was still scheduled after the pause day forward by the
 * number of paused days, so nothing piles up while it was paused (words
 * rated meanwhile, e.g. in a topic game, already have a fresh date and are
 * left alone).
 */
export async function setVocabReviewModeAction(mode: "WEB" | "SAVED"): Promise<ActionResult> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập" };
  if (mode !== "WEB" && mode !== "SAVED") return { error: "Chế độ không hợp lệ" };
  if (!canUseSavedWordReview(profile.email)) return { error: "Tính năng chưa mở cho tài khoản này" };

  const current = await db.profile.findUnique({
    where: { id: profile.id },
    select: { vocabReviewMode: true, webReviewPausedAt: true },
  });
  if (!current || current.vocabReviewMode === mode) return {};

  if (mode === "SAVED") {
    await db.profile.update({ where: { id: profile.id }, data: { vocabReviewMode: "SAVED", webReviewPausedAt: new Date() } });
  } else {
    const pausedAt = current.webReviewPausedAt;
    const pausedDay = pausedAt ? srsDueCutoff(pausedAt) : null;
    const days = pausedDay ? Math.round((srsDueCutoff().getTime() - pausedDay.getTime()) / 86_400_000) : 0;
    await db.$transaction([
      ...(pausedAt && pausedDay && days > 0
        ? [
            db.$executeRaw`UPDATE "user_vocabulary" SET "next_review_date" = "next_review_date" + ${days}::int
              WHERE "user_id" = ${profile.id}::uuid AND "next_review_date" > ${pausedDay}::date
              AND ("last_reviewed_at" IS NULL OR "last_reviewed_at" < ${pausedAt})`,
          ]
        : []),
      db.profile.update({ where: { id: profile.id }, data: { vocabReviewMode: "WEB", webReviewPausedAt: null } }),
    ]);
  }

  revalidatePath("/vocabulary/review");
  revalidatePath("/dashboard");
  return {};
}

/** Logs time spent in a flashcard/quiz/matching game or graded review
 * session so it counts toward "Tổng giờ học" and the activity heatmap, same
 * as exam/practice time. Called once when a session ends (not incrementally
 * — these sessions are short, so there's no mid-session sync to keep current). */
export async function logStudySessionAction(durationSec: number): Promise<ActionResult> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập" };
  if (durationSec <= 0) return {};

  await db.studySession.create({
    data: { userId: profile.id, activityType: "VOCABULARY", durationSec, endedAt: new Date() },
  });
  await touchStudyStreak(profile);

  revalidatePath("/dashboard");
  return {};
}

/** "Học lại từ đầu" — wipes the signed-in user's own vocabulary learning
 * state: SRS rows (+ their review history, via cascade), 20-day/IIG path
 * day progress, and the AI Mentor's per-vocab-topic mastery/unlocks. With
 * `includeSaved`, also clears Đã lưu (SavedWord + vocabulary bookmarks).
 * Study time (StudySession) and exam history are left untouched. One
 * transaction, so it either fully resets or not at all. */
export async function resetVocabularyProgressAction(includeSaved: boolean): Promise<ActionResult & { deletedWords?: number }> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập" };
  const userId = profile.id;

  const [srs] = await db.$transaction([
    db.userVocabulary.deleteMany({ where: { userId } }),
    db.userVocabularyPathDayProgress.deleteMany({ where: { userId } }),
    db.skillMastery.deleteMany({ where: { userId, dimensionType: "VOCAB_TOPIC" } }),
    db.skillUnlock.deleteMany({ where: { userId, dimensionType: "VOCAB_TOPIC" } }),
    ...(includeSaved
      ? [db.savedWord.deleteMany({ where: { userId } }), db.bookmark.deleteMany({ where: { userId, type: "VOCABULARY" } })]
      : [
          // Keep the saved words, but start their review schedule over too.
          db.savedWord.updateMany({
            where: { userId },
            data: { repetitions: 0, intervalDays: 0, easeFactor: 2.5, nextReviewDate: new Date(), lastReviewedAt: null, isLearned: false },
          }),
        ]),
  ]);

  revalidatePath("/vocabulary");
  revalidatePath("/dashboard");
  revalidatePath("/bookmarks");
  return { deletedWords: srs.count };
}

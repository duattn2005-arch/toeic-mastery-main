"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/lib/db";
import { getCurrentProfile } from "@/lib/auth";
import { touchStudyStreak } from "@/lib/services/study-streak";
import { rateLimit } from "@/lib/rate-limit";
import { normalizeIpa, normalizePartOfSpeech } from "@/lib/vocab-import";
import { fillMissingVocabDetails } from "@/lib/services/vocab-fill";
import { MAX_AI_ROWS } from "@/lib/services/vocab-ai";
import { canUseSavedWordReview } from "@/lib/constants/saved-word-review";

export interface ActionResult {
  error?: string;
  saved?: boolean;
}

/** Flat credit per lookup toward "Tổng giờ học" — a dictionary lookup has no
 * natural start/end to time like a game session does, so this stands in for
 * the few seconds spent reading the definition. */
const DICTIONARY_LOOKUP_CREDIT_SEC = 20;

export async function logDictionaryHistoryAction(word: string, source: "SEARCH" | "SELECTION") {
  const profile = await getCurrentProfile();
  if (!profile) return;
  const normalized = word.trim().toLowerCase();
  if (!normalized) return;

  await db.$transaction([
    db.dictionaryHistory.create({
      data: { userId: profile.id, word: normalized, source },
    }),
    db.studySession.create({
      data: {
        userId: profile.id,
        activityType: "DICTIONARY",
        durationSec: DICTIONARY_LOOKUP_CREDIT_SEC,
        endedAt: new Date(),
      },
    }),
  ]);
  await touchStudyStreak(profile);
  // No revalidatePath("/dashboard") here: this is called both from a client
  // effect (fine) and directly during /dictionary/[word]'s own render
  // (Next.js 16 disallows revalidatePath during a render pass — it would
  // throw and crash the page). /dashboard reads cookies via auth, which
  // already makes it fully dynamic, so it re-fetches fresh data on every
  // visit regardless; revalidating it was never doing anything anyway.
}

export async function toggleSaveWordAction(word: string): Promise<ActionResult> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập để lưu từ" };

  const normalized = word.trim().toLowerCase();
  if (!normalized) return { error: "Từ không hợp lệ" };

  const existing = await db.savedWord.findUnique({
    where: { userId_word: { userId: profile.id, word: normalized } },
  });

  if (existing) {
    await db.savedWord.delete({ where: { id: existing.id } });
    revalidatePath("/dictionary");
    revalidatePath("/bookmarks");
    return { saved: false };
  }

  await db.savedWord.create({ data: { userId: profile.id, word: normalized } });
  revalidatePath("/dictionary");
  revalidatePath("/bookmarks");
  return { saved: true };
}

/** Quizlet-style "add your own word" — unlike toggleSaveWordAction, this
 * doesn't depend on the dictionary API resolving the term first, so a
 * learner can save proper nouns, TOEIC-specific jargon, or phrases the
 * dictionary provider doesn't know. The custom meaningVi takes precedence
 * over the DictionaryEntry cache when both exist (see getSavedWordStudyItems). */
/**
 * The learner's "Thêm từ mới" save. Besides word + meaning, a row can carry
 * IPA, word type and a note (typed, pasted as a table, or AI-filled in the
 * dialog); any IPA/type still empty is filled by AI here, best-effort — a
 * failed AI call never blocks the save (`aiFilled`/`aiFailed` just tell the
 * dialog what to say).
 */
export async function bulkAddCustomWordsAction(
  rows: { term: string; definition: string; ipa?: string; partOfSpeech?: string; note?: string }[],
  category?: string | null,
  options: { autoFill?: boolean } = {}
): Promise<ActionResult & { count?: number; aiFilled?: number; aiFailed?: boolean }> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập" };

  let clean = rows
    .map((r) => ({
      term: r.term.trim(),
      definition: r.definition.trim(),
      ipa: normalizeIpa(r.ipa ?? ""),
      partOfSpeech: normalizePartOfSpeech(r.partOfSpeech ?? ""),
      note: (r.note ?? "").trim().slice(0, 1000),
    }))
    .filter((r) => r.term && r.definition);
  if (clean.length === 0) return { error: "Không có từ hợp lệ để thêm" };
  const normalizedCategory = category?.trim() || null;

  let aiFilled = 0;
  let aiFailed = false;
  if (options.autoFill !== false && clean.length <= MAX_AI_ROWS && clean.some((r) => !r.ipa || !r.partOfSpeech)) {
    if (rateLimit(`vocab-ai:${profile.id}`, 30, 60 * 60 * 1000).ok) {
      const filled = await fillMissingVocabDetails(clean);
      clean = filled.rows;
      aiFilled = filled.filled;
      aiFailed = filled.aiFailed;
    } else {
      aiFailed = true;
    }
  }

  // Run outside a $transaction — each word is an independent upsert, and a
  // large pasted list (Quizlet sets often run 50-100+ terms) can otherwise
  // blow the default 5s interactive-transaction timeout (P2028), same
  // failure mode already root-caused for attempt submission and bulk
  // question import.
  await Promise.all(
    clean.map((r) => {
      const word = r.term.toLowerCase();
      const details = {
        meaningVi: r.definition,
        ipa: r.ipa || null,
        partOfSpeech: r.partOfSpeech || null,
        ...(r.note ? { note: r.note } : {}),
      };
      return db.savedWord.upsert({
        where: { userId_word: { userId: profile.id, word } },
        create: { userId: profile.id, word, category: normalizedCategory, ...details },
        update: { ...details, ...(normalizedCategory ? { category: normalizedCategory } : {}) },
      });
    })
  );

  const elapsedSec = Math.min(clean.length * 5, 300);
  await db.studySession.create({
    data: { userId: profile.id, activityType: "VOCABULARY", durationSec: elapsedSec, endedAt: new Date() },
  });
  await touchStudyStreak(profile);

  revalidatePath("/bookmarks");
  revalidatePath("/dashboard");
  return { count: clean.length, aiFilled, aiFailed };
}

export async function setSavedWordCategoryAction(word: string, category: string | null): Promise<ActionResult> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập" };

  await db.savedWord.update({
    where: { userId_word: { userId: profile.id, word: word.trim().toLowerCase() } },
    data: { category: category?.trim() || null },
  });
  revalidatePath("/bookmarks");
  return {};
}

export interface SavedWordEdit {
  word: string;
  meaningVi: string;
  ipa: string;
  partOfSpeech: string;
  exampleEn: string;
  note: string;
  category: string;
}

/** "Sửa từ" in Đã lưu — the learner's own version of every field. Saved
 * meaning/IPA/type/example take precedence over the dictionary and the
 * site's word lists everywhere the word shows up (list, review, PDF);
 * clearing a field falls back to those again. Renaming keeps the review
 * schedule, unless the new spelling is already saved. */
export async function updateSavedWordAction(id: string, input: SavedWordEdit): Promise<ActionResult> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập" };

  const existing = await db.savedWord.findFirst({ where: { id, userId: profile.id } });
  if (!existing) return { error: "Không tìm thấy từ này" };

  const word = input.word.trim().replace(/\s+/g, " ").toLowerCase().slice(0, 80);
  if (!word) return { error: "Từ không được để trống" };
  if (word !== existing.word) {
    const clash = await db.savedWord.findUnique({ where: { userId_word: { userId: profile.id, word } } });
    if (clash) return { error: `"${word}" đã có trong Đã lưu` };
  }

  const text = (v: string, max: number) => v.trim().slice(0, max) || null;
  await db.savedWord.update({
    where: { id },
    data: {
      word,
      meaningVi: text(input.meaningVi, 500),
      ipa: input.ipa.trim() ? normalizeIpa(input.ipa.trim().slice(0, 80)) : null,
      partOfSpeech: input.partOfSpeech.trim() ? normalizePartOfSpeech(input.partOfSpeech.trim().slice(0, 40)) || input.partOfSpeech.trim().slice(0, 40) : null,
      exampleEn: text(input.exampleEn, 500),
      note: text(input.note, 1000),
      category: text(input.category, 60),
    },
  });

  revalidatePath("/bookmarks");
  revalidatePath("/vocabulary/review");
  return {};
}

export async function updateSavedWordNoteAction(word: string, note: string): Promise<ActionResult> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập" };

  await db.savedWord.update({
    where: { userId_word: { userId: profile.id, word: word.trim().toLowerCase() } },
    data: { note },
  });
  revalidatePath("/dictionary");
  return {};
}

export async function toggleFavoriteWordAction(word: string): Promise<ActionResult> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập" };

  const key = { userId_word: { userId: profile.id, word: word.trim().toLowerCase() } };
  const existing = await db.savedWord.findUnique({ where: key });
  if (!existing) return { error: "Từ chưa được lưu" };

  await db.savedWord.update({ where: key, data: { isFavorite: !existing.isFavorite } });
  revalidatePath("/dictionary");
  return {};
}

export async function deleteSavedWordAction(word: string): Promise<ActionResult> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập" };

  await db.savedWord.delete({
    where: { userId_word: { userId: profile.id, word: word.trim().toLowerCase() } },
  });
  revalidatePath("/dictionary");
  revalidatePath("/bookmarks");
  return {};
}

/** Auto-star/unstar a word as a side effect of rating it "chưa nhớ" (AGAIN)
 * vs. anything else, across every flashcard/quiz flow in the app — so
 * "words gotten wrong or not yet remembered" become the same starred list
 * shown in Đã lưu, with no separate tracking needed. Idempotent (upsert /
 * deleteMany), unlike deleteSavedWordAction which throws if absent. */
export async function ensureSavedWordAction(word: string): Promise<void> {
  const profile = await getCurrentProfile();
  if (!profile) return;
  const normalized = word.trim().toLowerCase();
  if (!normalized) return;

  await db.savedWord.upsert({
    where: { userId_word: { userId: profile.id, word: normalized } },
    create: { userId: profile.id, word: normalized },
    update: {},
  });
  revalidatePath("/bookmarks");
}

/** Puts every word the learner has studied on the web (UserVocabulary)
 * back into Đã lưu — the ones earlier right answers removed — keeping each
 * word's review schedule and status. Allow-listed accounts only. */
export async function restoreStudiedWordsAction(): Promise<ActionResult & { count?: number }> {
  const profile = await getCurrentProfile();
  if (!profile) return { error: "Vui lòng đăng nhập" };
  if (!canUseSavedWordReview(profile.email)) return { error: "Tính năng chưa mở cho tài khoản này" };

  const [studied, starred] = await Promise.all([
    db.userVocabulary.findMany({
      where: { userId: profile.id },
      include: { vocabularyWord: { select: { word: true } } },
    }),
    // Older vocabulary stars were kept as VOCABULARY bookmarks, not SavedWord.
    db.bookmark.findMany({
      where: { userId: profile.id, type: "VOCABULARY", vocabularyWordId: { not: null } },
      select: { vocabularyWord: { select: { word: true } } },
    }),
  ]);
  const seen = new Set<string>();
  const rows = studied.flatMap((u) => {
    const word = u.vocabularyWord.word.trim().toLowerCase();
    if (!word || seen.has(word)) return [];
    seen.add(word);
    return [
      {
        userId: profile.id,
        word,
        repetitions: u.repetitions,
        intervalDays: u.intervalDays,
        easeFactor: u.easeFactor,
        nextReviewDate: u.nextReviewDate,
        lastReviewedAt: u.lastReviewedAt,
        isLearned: u.isLearned,
      },
    ];
  });
  for (const b of starred) {
    const word = b.vocabularyWord?.word.trim().toLowerCase();
    if (!word || seen.has(word)) continue;
    seen.add(word);
    rows.push({ userId: profile.id, word, repetitions: 0, intervalDays: 0, easeFactor: 2.5, nextReviewDate: new Date(), lastReviewedAt: null, isLearned: false });
  }
  const res = rows.length > 0 ? await db.savedWord.createMany({ data: rows, skipDuplicates: true }) : { count: 0 };

  revalidatePath("/bookmarks");
  revalidatePath("/vocabulary/review");
  return { count: res.count };
}

export async function unsaveWordIfExistsAction(word: string): Promise<void> {
  const profile = await getCurrentProfile();
  if (!profile) return;
  // Accounts with the "Từ đã lưu" review keep every saved word — Đã lưu is
  // their word bank (each word shows Đang học / Đã thuộc instead), not a
  // "still wrong" list a right answer empties.
  if (canUseSavedWordReview(profile.email)) return;
  const normalized = word.trim().toLowerCase();
  if (!normalized) return;

  await db.savedWord.deleteMany({ where: { userId: profile.id, word: normalized } });
  revalidatePath("/bookmarks");
}

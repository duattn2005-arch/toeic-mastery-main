import "server-only";
import { db } from "@/lib/db";
import type { StudyItem } from "@/lib/services/study-game";
import type { SavedWord } from "@/generated/prisma/client";
import type { MistakeQuestion } from "@/lib/data/mistakes";
import { PRO_EXPLANATION_NOTE } from "@/lib/data/question-access";
import { srsDueCutoff, vocabStatus, type VocabStatus } from "@/lib/services/spaced-repetition";

/** Fully-hydrated saved questions (options/passage/correct answer/
 * explanation included) — needed both to open a question's detail (fixes
 * the old dead `/history/<testId>` link, which treated a Test id as an
 * Attempt id and 404'd) and to feed selected questions straight into
 * MistakePracticeRunner for "Học lại". Order follows the bookmark's own
 * (most-recently-saved first), not Prisma's default `question.findMany`
 * order. */
async function getBookmarkedQuestions(userId: string, pro: boolean): Promise<MistakeQuestion[]> {
  const bookmarks = await db.bookmark.findMany({
    where: { userId, type: "QUESTION" },
    orderBy: { createdAt: "desc" },
    select: { questionId: true },
  });
  const orderedIds = bookmarks.map((b) => b.questionId).filter((id): id is string => !!id);
  if (orderedIds.length === 0) return [];

  const rows = await db.question.findMany({
    where: { id: { in: orderedIds } },
    include: { options: { orderBy: { label: "asc" } }, passage: true },
  });
  const byId = new Map(rows.map((q) => [q.id, q]));

  return orderedIds
    .map((id) => byId.get(id))
    .filter((q): q is NonNullable<typeof q> => !!q)
    .map((q) => ({
      id: q.id,
      part: q.part,
      prompt: q.prompt,
      imageUrl: q.imageUrl,
      audioUrl: q.audioUrl,
      options: q.options.map((o) => ({ label: o.label, content: o.content })),
      correctLabel: q.correctLabel,
      explanationVi: pro ? q.explanationVi : PRO_EXPLANATION_NOTE,
      passage: q.passage
        ? {
            title: q.passage.title,
            texts: q.passage.texts as { label: string; content: string }[],
            imageUrl: q.passage.imageUrl,
            audioUrl: q.passage.audioUrl,
          }
        : null,
    }));
}

export async function getBookmarks(userId: string, pro: boolean) {
  const [questionBookmarks, savedWords] = await Promise.all([
    getBookmarkedQuestions(userId, pro),
    db.savedWord.findMany({ where: { userId }, orderBy: { createdAt: "desc" } }),
  ]);

  // What each saved word actually shows (learner's edits, else the TOEIC
  // word lists / dictionary) — the list and the "Sửa từ" form start from it.
  const [resolvedList, studied] = await Promise.all([
    resolveSavedWords(savedWords),
    savedWords.length > 0
      ? db.userVocabulary.findMany({
          where: { userId, vocabularyWord: { word: { in: savedWords.map((w) => w.word), mode: "insensitive" } } },
          select: { isLearned: true, lastReviewedAt: true, vocabularyWord: { select: { word: true } } },
        })
      : Promise.resolve([]),
  ]);
  const resolved = new Map(resolvedList.map((r) => [r.savedWordId, r]));
  // Status = the word's most recent rating anywhere: the saved-word review,
  // or studying the same word on the web.
  const webByWord = new Map<string, { isLearned: boolean; lastReviewedAt: Date | null }>();
  for (const u of studied) {
    const key = u.vocabularyWord.word.toLowerCase();
    const prev = webByWord.get(key);
    if (!prev || (u.lastReviewedAt?.getTime() ?? 0) > (prev.lastReviewedAt?.getTime() ?? 0)) webByWord.set(key, u);
  }
  const statusOf = (w: SavedWord): VocabStatus => {
    const web = webByWord.get(w.word.toLowerCase());
    const savedAt = w.lastReviewedAt?.getTime() ?? 0;
    if (web && (web.lastReviewedAt?.getTime() ?? 0) > savedAt) return vocabStatus(web);
    if (w.lastReviewedAt) return vocabStatus(w);
    return web ? vocabStatus(web) : "new";
  };
  return {
    questionBookmarks,
    savedWords: savedWords.map((w) => {
      const r = resolved.get(w.id);
      return {
        ...w,
        status: statusOf(w),
        display: {
          meaningVi: r?.meaningVi ?? w.meaningVi,
          ipa: r?.ipa ?? w.ipa,
          partOfSpeech: r?.partOfSpeech ?? w.partOfSpeech,
          exampleEn: r?.exampleEn ?? w.exampleEn,
        },
      };
    }),
  };
}

interface ResolvedSavedWord {
  savedWordId: string;
  term: string;
  ipa: string | null;
  partOfSpeech: string | null;
  meaningVi: string;
  exampleEn: string | null;
  audioUrl: string | null;
  note: string | null;
}

/**
 * A `SavedWord` gets its meaning/IPA/audio from one of three places, in
 * order: the learner's own custom `meaningVi` (added via the "add your own
 * word" Quizlet-style flow, takes precedence since it's what they explicitly
 * typed) — then the app's own curated `VocabularyWord` table, for words
 * auto-starred while studying (rated "Học lại"/wrong — see
 * ensureSavedWordAction's callers in flashcard-browse.tsx/quiz-mode.tsx/
 * review-session.tsx, none of which ever set `meaningVi`) — then, only for
 * words saved from an actual dictionary lookup, the dictionary cache. A word
 * matching none of the three is skipped (nothing to show yet) rather than
 * rendering blank. Shared by getSavedWordStudyItems and
 * getSavedWordExportRows so both stay in sync — missing the VocabularyWord
 * fallback here previously meant auto-starred study words silently
 * vanished from both the study session AND the PDF export. */
async function resolveSavedWords(saved: SavedWord[]): Promise<ResolvedSavedWord[]> {
  if (saved.length === 0) return [];
  const words = saved.map((s) => s.word);

  const [vocabWords, dictEntries] = await Promise.all([
    db.vocabularyWord.findMany({ where: { word: { in: words } } }),
    db.dictionaryEntry.findMany({ where: { word: { in: words } } }),
  ]);
  const vocabByWord = new Map(vocabWords.map((w) => [w.word, w]));
  const dictByWord = new Map(dictEntries.map((e) => [e.word, e]));

  const resolved: ResolvedSavedWord[] = [];
  for (const s of saved) {
    // Field by field: whatever the learner saved/edited wins, the rest
    // comes from the site's TOEIC word lists, then the dictionary cache.
    const vw = vocabByWord.get(s.word);
    const entry = dictByWord.get(s.word);
    const meaningVi = s.meaningVi || vw?.meaningVi || entry?.meaningVi;
    if (!meaningVi) continue;
    resolved.push({
      savedWordId: s.id,
      term: s.word,
      ipa: s.ipa || vw?.ipa || entry?.ipa || null,
      partOfSpeech: s.partOfSpeech || vw?.partOfSpeech || entry?.partOfSpeech || null,
      meaningVi,
      exampleEn: s.exampleEn || vw?.exampleEn || null,
      audioUrl: vw?.audioUrlUk ?? vw?.audioUrlUs ?? entry?.audioUrlUk ?? entry?.audioUrlUs ?? null,
      note: s.note,
    });
  }
  return resolved;
}

export interface SavedWordStudyFilter {
  /** Exact category match; pass `null` explicitly to mean "chưa phân loại"
   * (uncategorized only). Omit entirely to include every category. */
  category?: string | null;
  /** Individual word selection — when given, wins over `category`. */
  wordIds?: string[];
}

export async function getSavedWordStudyItems(userId: string, filter: SavedWordStudyFilter = {}): Promise<StudyItem[]> {
  const saved = await db.savedWord.findMany({
    where: {
      userId,
      ...(filter.wordIds ? { id: { in: filter.wordIds } } : filter.category !== undefined ? { category: filter.category } : {}),
    },
    orderBy: { createdAt: "desc" },
  });

  const resolved = await resolveSavedWords(saved);
  return resolved.map((r) => ({
    id: r.savedWordId,
    term: r.term,
    ipa: r.ipa,
    partOfSpeech: r.partOfSpeech,
    meaningVi: r.meaningVi,
    exampleEn: r.exampleEn,
    audioUrl: r.audioUrl,
  }));
}

export interface SavedWordExportRow {
  word: string;
  ipa: string | null;
  meaningVi: string;
  exampleEn: string | null;
  note: string | null;
}

/** Rows for the "Xuất PDF từ vựng" feature — same resolution as
 * getSavedWordStudyItems, plus IPA (a custom-added word has one when it
 * was typed, pasted or AI-filled on import) and the learner's own note. */
export async function getSavedWordExportRows(userId: string, wordIds?: string[]): Promise<SavedWordExportRow[]> {
  const saved = await db.savedWord.findMany({
    where: { userId, ...(wordIds ? { id: { in: wordIds } } : {}) },
    orderBy: { createdAt: "desc" },
  });

  const resolved = await resolveSavedWords(saved);
  return resolved.map((r) => ({ word: r.term, ipa: r.ipa, meaningVi: r.meaningVi, exampleEn: r.exampleEn, note: r.note }));
}

/** Chưa học until first rated, then Đang học / Đã thuộc — same buckets as
 * the web words' UserVocabulary rows. */
function savedWordStatus(s: SavedWord) {
  return vocabStatus(s.lastReviewedAt ? { isLearned: s.isLearned } : null);
}

/**
 * The "Từ đã lưu" spaced-repetition queue for /vocabulary/review: every
 * saved word due today (no daily cap, unlike the web words), "Đang học"
 * and the longest overdue first. `all` is every saved word, offered for free
 * practice on a day with nothing due.
 */
export async function getSavedWordReviewQueue(userId: string): Promise<{ due: StudyItem[]; all: StudyItem[] }> {
  const saved = await db.savedWord.findMany({
    where: { userId },
    orderBy: [{ isLearned: "asc" }, { nextReviewDate: "asc" }, { createdAt: "desc" }],
  });
  const byId = new Map(saved.map((s) => [s.id, s]));
  const cutoff = srsDueCutoff().getTime();

  const all: StudyItem[] = (await resolveSavedWords(saved)).map((r) => ({
    id: r.savedWordId,
    term: r.term,
    ipa: r.ipa,
    partOfSpeech: r.partOfSpeech,
    meaningVi: r.meaningVi,
    exampleEn: r.exampleEn,
    audioUrl: r.audioUrl,
    status: savedWordStatus(byId.get(r.savedWordId)!),
  }));
  const due = all.filter((i) => byId.get(i.id)!.nextReviewDate.getTime() <= cutoff);
  return { due, all };
}

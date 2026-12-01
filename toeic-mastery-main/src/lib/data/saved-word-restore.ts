import "server-only";
import { db } from "@/lib/db";

/**
 * Bringing back saved words that were removed from Đã lưu — a right answer
 * in a flashcard/quiz/game used to delete the word, and in the "Từ đã lưu"
 * review that emptied the list (fixed by keeping words for allow-listed
 * accounts, see unsaveWordIfExistsAction). The deleted rows are gone, so
 * this rebuilds them from the traces that mean "saved": words studied on
 * the web (with their review progress) and old-style vocabulary stars.
 * Dictionary lookups are NOT used: looking a word up is not saving it.
 */

export type RestoreSource = "web" | "star";

export interface RestoreCandidate {
  word: string;
  meaningVi: string | null;
  sources: RestoreSource[];
  /** Earliest trace (study / star / lookup), ISO — the restored word is
   * dated to it so it lands back near where it was in the list. */
  firstSeenAt: string | null;
  /** Most recent trace, ISO — for sorting the picker. */
  lastSeenAt: string | null;
}

export async function findRestoreCandidates(userId: string): Promise<RestoreCandidate[]> {
  const [saved, studied, starred] = await Promise.all([
    db.savedWord.findMany({ where: { userId }, select: { word: true } }),
    db.userVocabulary.findMany({
      where: { userId },
      select: { lastReviewedAt: true, createdAt: true, vocabularyWord: { select: { word: true, meaningVi: true } } },
    }),
    // Older vocabulary stars were kept as VOCABULARY bookmarks, not SavedWord.
    db.bookmark.findMany({
      where: { userId, type: "VOCABULARY", vocabularyWordId: { not: null } },
      select: { createdAt: true, vocabularyWord: { select: { word: true, meaningVi: true } } },
    }),
  ]);

  const inSaved = new Set(saved.map((s) => s.word.toLowerCase()));
  const byWord = new Map<string, RestoreCandidate>();
  const add = (raw: string | undefined, source: RestoreSource, first: Date | null, last: Date | null, meaningVi: string | null) => {
    const word = raw?.trim().toLowerCase();
    if (!word || word.length > 80 || inSaved.has(word)) return;
    const c = byWord.get(word) ?? { word, meaningVi: null, sources: [], firstSeenAt: null, lastSeenAt: null };
    if (!c.sources.includes(source)) c.sources.push(source);
    if (!c.meaningVi && meaningVi) c.meaningVi = meaningVi;
    if (first && (!c.firstSeenAt || first.toISOString() < c.firstSeenAt)) c.firstSeenAt = first.toISOString();
    if (last && (!c.lastSeenAt || last.toISOString() > c.lastSeenAt)) c.lastSeenAt = last.toISOString();
    byWord.set(word, c);
  };
  for (const u of studied) add(u.vocabularyWord.word, "web", u.createdAt, u.lastReviewedAt ?? u.createdAt, u.vocabularyWord.meaningVi);
  for (const b of starred) add(b.vocabularyWord?.word, "star", b.createdAt, b.createdAt, b.vocabularyWord?.meaningVi ?? null);

  const missingMeaning = [...byWord.values()].filter((c) => !c.meaningVi).map((c) => c.word);
  if (missingMeaning.length > 0) {
    const entries = await db.dictionaryEntry.findMany({ where: { word: { in: missingMeaning } }, select: { word: true, meaningVi: true } });
    for (const e of entries) {
      const c = byWord.get(e.word);
      if (c && e.meaningVi) c.meaningVi = e.meaningVi;
    }
  }

  return [...byWord.values()].sort((x, y) => (y.lastSeenAt ?? "").localeCompare(x.lastSeenAt ?? ""));
}

/** Puts `words` back into Đã lưu. A word studied on the web keeps its review
 * schedule and status; any other word starts as Chưa học. Each is dated to
 * its first trace. Words already saved are left alone. */
export async function restoreSavedWords(userId: string, words: string[], firstSeen: Map<string, string | null> = new Map()): Promise<number> {
  const picked = [...new Set(words.map((w) => w.trim().toLowerCase()).filter((w) => w && w.length <= 80))].slice(0, 5000);
  if (picked.length === 0) return 0;

  const studied = await db.userVocabulary.findMany({
    where: { userId, vocabularyWord: { word: { in: picked, mode: "insensitive" } } },
    select: {
      repetitions: true,
      intervalDays: true,
      easeFactor: true,
      nextReviewDate: true,
      lastReviewedAt: true,
      isLearned: true,
      createdAt: true,
      vocabularyWord: { select: { word: true } },
    },
  });
  const srsByWord = new Map(studied.map((u) => [u.vocabularyWord.word.toLowerCase(), u]));

  const rows = picked.map((word) => {
    const u = srsByWord.get(word);
    const seen = firstSeen.get(word);
    const createdAt = seen ? new Date(seen) : (u?.createdAt ?? new Date());
    return u
      ? {
          userId,
          word,
          createdAt,
          repetitions: u.repetitions,
          intervalDays: u.intervalDays,
          easeFactor: u.easeFactor,
          nextReviewDate: u.nextReviewDate,
          lastReviewedAt: u.lastReviewedAt,
          isLearned: u.isLearned,
        }
      : { userId, word, createdAt };
  });
  const res = await db.savedWord.createMany({ data: rows, skipDuplicates: true });
  return res.count;
}

const autoRestoreKey = (userId: string) => `saved-words-auto-restored:${userId}`;

/** Runs once per account (marker in app_settings): restores every candidate
 * without the learner having to pick — they can delete extras themselves. */
export async function autoRestoreSavedWordsOnce(userId: string): Promise<number> {
  const key = autoRestoreKey(userId);
  if (await db.appSetting.findUnique({ where: { key } })) return 0;
  // Claim first so two page loads at once don't both run it.
  try {
    await db.appSetting.create({ data: { key, value: "running", updatedBy: userId } });
  } catch {
    return 0;
  }
  try {
    const candidates = await findRestoreCandidates(userId);
    const count = await restoreSavedWords(
      userId,
      candidates.map((c) => c.word),
      new Map(candidates.map((c) => [c.word, c.firstSeenAt]))
    );
    await db.appSetting.update({ where: { key }, data: { value: `${new Date().toISOString()} restored=${count}` } });
    return count;
  } catch (err) {
    // Let the next visit try again.
    await db.appSetting.delete({ where: { key } }).catch(() => {});
    throw err;
  }
}

const undoLookupKey = (userId: string) => `saved-words-lookup-undo:${userId}`;

/**
 * Undoes the part of the first auto-restore (PR #58) that wrongly treated
 * dictionary lookups as saved words. A row it added from a lookup alone is
 * recognisable exactly: dated to the word's first lookup to the
 * millisecond, not studied on the web, not an old star. It is only removed
 * if the learner hasn't touched it since (no meaning, note, topic, IPA,
 * type, example, favourite or review). Runs once per account.
 */
export async function undoLookupRestoreOnce(userId: string): Promise<number> {
  const key = undoLookupKey(userId);
  const [done, restored] = await Promise.all([
    db.appSetting.findUnique({ where: { key } }),
    db.appSetting.findUnique({ where: { key: autoRestoreKey(userId) } }),
  ]);
  if (done || !restored) return 0;
  try {
    await db.appSetting.create({ data: { key, value: "running", updatedBy: userId } });
  } catch {
    return 0;
  }
  try {
    const [lookups, studied, starred, untouched] = await Promise.all([
      db.dictionaryHistory.groupBy({ by: ["word"], where: { userId }, _min: { createdAt: true } }),
      db.userVocabulary.findMany({ where: { userId }, select: { vocabularyWord: { select: { word: true } } } }),
      db.bookmark.findMany({
        where: { userId, type: "VOCABULARY", vocabularyWordId: { not: null } },
        select: { vocabularyWord: { select: { word: true } } },
      }),
      db.savedWord.findMany({
        where: {
          userId,
          lastReviewedAt: null,
          meaningVi: null,
          note: null,
          category: null,
          ipa: null,
          partOfSpeech: null,
          exampleEn: null,
          isFavorite: false,
        },
        select: { id: true, word: true, createdAt: true },
      }),
    ]);
    const firstLookup = new Map<string, number>();
    for (const l of lookups) {
      const w = l.word.trim().toLowerCase();
      const t = l._min.createdAt?.getTime();
      if (t === undefined) continue;
      const prev = firstLookup.get(w);
      if (prev === undefined || t < prev) firstLookup.set(w, t);
    }
    const kept = new Set<string>();
    for (const r of [...studied, ...starred]) {
      const w = r.vocabularyWord?.word.trim().toLowerCase();
      if (w) kept.add(w);
    }
    const ids = untouched.filter((s) => !kept.has(s.word) && firstLookup.get(s.word) === s.createdAt.getTime()).map((s) => s.id);
    const res = ids.length > 0 ? await db.savedWord.deleteMany({ where: { id: { in: ids }, userId } }) : { count: 0 };
    await db.appSetting.update({ where: { key }, data: { value: `${new Date().toISOString()} removed=${res.count}` } });
    return res.count;
  } catch (err) {
    await db.appSetting.delete({ where: { key } }).catch(() => {});
    throw err;
  }
}

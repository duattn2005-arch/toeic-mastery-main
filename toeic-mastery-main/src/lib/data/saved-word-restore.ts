import "server-only";
import { db } from "@/lib/db";

/**
 * Bringing back saved words that were removed from Đã lưu. Since the app's
 * first version, rating a word "Học lại" (AGAIN) in any flashcard/quiz/game
 * added it to Đã lưu and any other rating removed it. The "Từ đã lưu"
 * review (PR #54, live from SAVED_REVIEW_LAUNCH) ran on top of that rule and
 * deleted the words answered right. The deleted rows are gone, but every
 * rating is kept in vocabulary_reviews, so the list as it stood just before
 * that launch can be rebuilt exactly for the rated words: a word was in
 * Đã lưu then if its last rating before the launch was AGAIN. Old-style
 * vocabulary stars count too.
 *
 * NOT evidence of saving: merely studying a word on the web (PR #58 wrongly
 * used every UserVocabulary row) and looking a word up in the dictionary.
 */

export type RestoreSource = "again" | "star";

/** PR #54 was merged at this moment and deployed after it — every rating
 * before it ran under the old add-on-AGAIN / remove-otherwise rule. */
const SAVED_REVIEW_LAUNCH = new Date("2026-11-30T06:14:46Z");

export interface RestoreCandidate {
  word: string;
  meaningVi: string | null;
  sources: RestoreSource[];
  /** When the word went into Đã lưu (start of its last AGAIN run, or the
   * star), ISO — the restored word is dated to it. */
  firstSeenAt: string | null;
  /** Most recent trace, ISO — for sorting the picker. */
  lastSeenAt: string | null;
}

interface SavedEvidence {
  source: RestoreSource;
  addedAt: Date;
  meaningVi: string | null;
}

/** word -> evidence it was in Đã lưu just before SAVED_REVIEW_LAUNCH. */
async function savedEvidence(userId: string): Promise<Map<string, SavedEvidence>> {
  const [reviews, starred] = await Promise.all([
    db.vocabularyReview.findMany({
      where: { userVocabulary: { userId }, reviewedAt: { lt: SAVED_REVIEW_LAUNCH } },
      orderBy: { reviewedAt: "asc" },
      select: {
        rating: true,
        reviewedAt: true,
        userVocabulary: { select: { vocabularyWord: { select: { word: true, meaningVi: true } } } },
      },
    }),
    // Older vocabulary stars were kept as VOCABULARY bookmarks, not SavedWord.
    db.bookmark.findMany({
      where: { userId, type: "VOCABULARY", vocabularyWordId: { not: null } },
      select: { createdAt: true, vocabularyWord: { select: { word: true, meaningVi: true } } },
    }),
  ]);

  // Replay the old rule in time order, per word.
  const state = new Map<string, { addedAt: Date | null; meaningVi: string | null }>();
  for (const r of reviews) {
    const word = r.userVocabulary.vocabularyWord.word.trim().toLowerCase();
    if (!word) continue;
    const cur = state.get(word) ?? { addedAt: null, meaningVi: r.userVocabulary.vocabularyWord.meaningVi };
    if (r.rating === "AGAIN") {
      if (!cur.addedAt) cur.addedAt = r.reviewedAt;
    } else {
      cur.addedAt = null;
    }
    state.set(word, cur);
  }

  const out = new Map<string, SavedEvidence>();
  for (const [word, st] of state) if (st.addedAt) out.set(word, { source: "again", addedAt: st.addedAt, meaningVi: st.meaningVi });
  for (const b of starred) {
    const word = b.vocabularyWord?.word.trim().toLowerCase();
    if (!word || out.has(word)) continue;
    out.set(word, { source: "star", addedAt: b.createdAt, meaningVi: b.vocabularyWord?.meaningVi ?? null });
  }
  return out;
}

export async function findRestoreCandidates(userId: string): Promise<RestoreCandidate[]> {
  const [saved, evidence] = await Promise.all([db.savedWord.findMany({ where: { userId }, select: { word: true } }), savedEvidence(userId)]);
  const inSaved = new Set(saved.map((s) => s.word.toLowerCase()));
  const candidates: RestoreCandidate[] = [];
  for (const [word, e] of evidence) {
    if (inSaved.has(word) || word.length > 80) continue;
    const at = e.addedAt.toISOString();
    candidates.push({ word, meaningVi: e.meaningVi, sources: [e.source], firstSeenAt: at, lastSeenAt: at });
  }
  return candidates.sort((x, y) => (y.lastSeenAt ?? "").localeCompare(x.lastSeenAt ?? ""));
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

const fixWebRestoreKey = (userId: string) => `saved-words-web-undo:${userId}`;

/**
 * Undoes what PR #58's restore wrongly added from "studied on the web": it
 * put back every studied word, though only some had been saved. A row it
 * added is recognisable exactly: dated to that word's UserVocabulary
 * createdAt, a star or first lookup to the millisecond, with the study
 * progress copied from UserVocabulary. Such a row is removed unless the
 * word really was in Đã lưu (see savedEvidence) or the learner has touched
 * it since (meaning, note, topic, IPA, type, example, favourite, or a review
 * in Đã lưu). Kept rows are re-dated to when the word went into Đã lưu.
 * Runs once per account.
 */
export async function fixWebRestoreOnce(userId: string): Promise<{ removed: number; redated: number }> {
  const key = fixWebRestoreKey(userId);
  const [done, restored] = await Promise.all([
    db.appSetting.findUnique({ where: { key } }),
    db.appSetting.findUnique({ where: { key: autoRestoreKey(userId) } }),
  ]);
  if (done || !restored) return { removed: 0, redated: 0 };
  try {
    await db.appSetting.create({ data: { key, value: "running", updatedBy: userId } });
  } catch {
    return { removed: 0, redated: 0 };
  }
  try {
    const [evidence, studied, starred, lookups, rows] = await Promise.all([
      savedEvidence(userId),
      db.userVocabulary.findMany({
        where: { userId },
        select: { createdAt: true, lastReviewedAt: true, vocabularyWord: { select: { word: true } } },
      }),
      db.bookmark.findMany({
        where: { userId, type: "VOCABULARY", vocabularyWordId: { not: null } },
        select: { createdAt: true, vocabularyWord: { select: { word: true } } },
      }),
      db.dictionaryHistory.groupBy({ by: ["word"], where: { userId }, _min: { createdAt: true } }),
      db.savedWord.findMany({
        where: { userId, meaningVi: null, note: null, category: null, ipa: null, partOfSpeech: null, exampleEn: null, isFavorite: false },
        select: { id: true, word: true, createdAt: true, lastReviewedAt: true },
      }),
    ]);

    // Every timestamp PR #58 could have dated a word to, and the review
    // date it copied from UserVocabulary.
    const stamps = new Map<string, Set<number>>();
    const stamp = (raw: string | undefined, at: Date | null | undefined) => {
      const w = raw?.trim().toLowerCase();
      if (!w || !at) return;
      const set = stamps.get(w) ?? new Set<number>();
      set.add(at.getTime());
      stamps.set(w, set);
    };
    const copiedReview = new Map<string, number | null>();
    for (const u of studied) {
      stamp(u.vocabularyWord.word, u.createdAt);
      copiedReview.set(u.vocabularyWord.word.trim().toLowerCase(), u.lastReviewedAt?.getTime() ?? null);
    }
    for (const b of starred) stamp(b.vocabularyWord?.word, b.createdAt);
    for (const l of lookups) stamp(l.word, l._min.createdAt);

    const remove: string[] = [];
    const redate: { id: string; at: Date }[] = [];
    for (const r of rows) {
      const fromRestore = stamps.get(r.word)?.has(r.createdAt.getTime()) && copiedReview.has(r.word) && (r.lastReviewedAt?.getTime() ?? null) === copiedReview.get(r.word);
      if (!fromRestore) continue;
      const e = evidence.get(r.word);
      if (!e) remove.push(r.id);
      else if (e.addedAt.getTime() !== r.createdAt.getTime()) redate.push({ id: r.id, at: e.addedAt });
    }

    const removed = remove.length > 0 ? (await db.savedWord.deleteMany({ where: { id: { in: remove }, userId } })).count : 0;
    for (let i = 0; i < redate.length; i += 200) {
      await db.$transaction(redate.slice(i, i + 200).map((x) => db.savedWord.update({ where: { id: x.id }, data: { createdAt: x.at } })));
    }
    await db.appSetting.update({ where: { key }, data: { value: `${new Date().toISOString()} removed=${removed} redated=${redate.length}` } });
    return { removed, redated: redate.length };
  } catch (err) {
    await db.appSetting.delete({ where: { key } }).catch(() => {});
    throw err;
  }
}

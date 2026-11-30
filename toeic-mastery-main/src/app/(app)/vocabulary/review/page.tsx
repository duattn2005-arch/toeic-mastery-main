import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { getDueReviewQueue, getStudiedWordsQueue, getVocabReviewMode } from "@/lib/data/vocabulary";
import { getSavedWordReviewQueue } from "@/lib/data/bookmarks";
import { db } from "@/lib/db";
import type { StudyItem } from "@/lib/services/study-game";
import { srsDueCutoff } from "@/lib/services/spaced-repetition";
import { ReviewSession } from "@/components/vocabulary/review-session";
import { ReviewModeSwitch } from "@/components/vocabulary/review-mode-switch";
import { canUseSavedWordReview } from "@/lib/constants/saved-word-review";

export const metadata: Metadata = { title: "Ôn tập từ vựng" };

type WebRow = Awaited<ReturnType<typeof getDueReviewQueue>>[number];

function webToItem(d: WebRow): StudyItem {
  return {
    id: d.vocabularyWordId,
    term: d.vocabularyWord.word,
    ipa: d.vocabularyWord.ipa,
    partOfSpeech: d.vocabularyWord.partOfSpeech,
    meaningVi: d.vocabularyWord.meaningVi,
    exampleEn: d.vocabularyWord.exampleEn,
    audioUrl: d.vocabularyWord.audioUrlUk ?? d.vocabularyWord.audioUrlUs,
    status: d.isLearned ? "mastered" : "learning",
  };
}

export default async function VocabularyReviewPage({ searchParams }: { searchParams: Promise<{ topic?: string }> }) {
  const { topic: topicSlug } = await searchParams;
  const profile = await requireUser();
  // A topic's own "Ôn tập" link always reviews that topic's web words; the
  // plain page follows the learner's chosen mode (web words or Đã lưu).
  // Only allow-listed accounts get the Đã lưu mode and the switch.
  const showSwitch = !topicSlug && canUseSavedWordReview(profile.email);
  const mode = showSwitch ? await getVocabReviewMode(profile.id) : "WEB";

  if (mode === "SAVED") {
    const { due, all } = await getSavedWordReviewQueue(profile.id);
    return (
      <div className="flex flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Ôn tập từ vựng — Từ đã lưu</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Ôn lại toàn bộ từ trong Đã lưu theo lịch lặp lại ngắt quãng, không giới hạn số từ mỗi ngày. Phần từ trên web đang tạm dừng.
          </p>
        </div>
        <ReviewModeSwitch mode="SAVED" webDue={null} savedDue={due.length} />
        <ReviewSession key="saved" source="saved" items={due} practiceItems={due.length === 0 ? all : []} starredTerms={[]} />
      </div>
    );
  }

  const [due, topic, savedDue] = await Promise.all([
    getDueReviewQueue(profile.id, undefined, topicSlug),
    topicSlug ? db.vocabularyTopic.findUnique({ where: { slug: topicSlug }, select: { name: true } }) : Promise.resolve(null),
    !showSwitch ? Promise.resolve(0) : db.savedWord.count({ where: { userId: profile.id, nextReviewDate: { lte: srsDueCutoff() } } }),
  ]);

  // Nothing due today -> offer the already-studied words for free practice.
  const studied = due.length === 0 ? await getStudiedWordsQueue(profile.id, 200, topicSlug) : [];

  const starredMatches = await db.savedWord.findMany({
    where: { userId: profile.id, word: { in: [...due, ...studied].map((d) => d.vocabularyWord.word.toLowerCase()) } },
    select: { word: true },
  });

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Ôn tập từ vựng{topic ? ` — ${topic.name}` : ""}</h1>
        <p className="mt-1 text-sm text-muted-foreground">Flashcard → Nối từ → Blast → Bong bóng → Kiểm tra, theo lịch lặp lại ngắt quãng (spaced repetition).</p>
      </div>
      {showSwitch && <ReviewModeSwitch mode="WEB" webDue={due.length} savedDue={savedDue} />}
      <ReviewSession key="web" source="web" items={due.map(webToItem)} practiceItems={studied.map(webToItem)} starredTerms={starredMatches.map((s) => s.word)} />
    </div>
  );
}

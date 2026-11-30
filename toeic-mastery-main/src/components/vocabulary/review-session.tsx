"use client";

import * as React from "react";
import { trackEvent } from "@/lib/analytics";
import Link from "next/link";
import { PartyPopper, Rocket, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { StudyFlow } from "@/components/study-game/study-flow";
import { VocabularyReviewOverview } from "@/components/vocabulary/vocabulary-review-overview";
import { practiceVocabularyWordAction, practiceSavedWordAction, logStudySessionAction } from "@/lib/actions/vocabulary";
import type { ReviewRating } from "@/lib/services/spaced-repetition";
import type { StudyItem } from "@/lib/services/study-game";
import { useLiveVocabStatus } from "@/hooks/use-live-vocab-status";

/**
 * The daily spaced-repetition due queue, run through the shared StudyFlow
 * (Flashcard -> Nối từ -> Blast -> Bong bóng -> Kiểm tra) — no per-day persistence: a
 * fresh due queue is generated every visit, so progress is local state.
 */
export type ReviewSource = "web" | "saved";

export function ReviewSession({
  items,
  practiceItems = [],
  starredTerms,
  source = "web",
}: {
  items: StudyItem[];
  /** Already-studied words, offered when nothing is due today. */
  practiceItems?: StudyItem[];
  starredTerms: string[];
  /** "web" rates UserVocabulary rows (ids = vocabularyWordId); "saved"
   * rates Đã lưu rows (ids = SavedWord id). */
  source?: ReviewSource;
}) {
  const [practicing, setPracticing] = React.useState(false);
  // Snapshot the word lists for this visit. Every rating writes progress
  // through a server action, whose revalidation re-renders this page with
  // a fresh due queue — which empties as words are rated. Following those
  // new props would drop the learner out of the session (to the "nothing
  // due" screen) right after the flashcards, before Nối từ/Blast/Bong bóng/Kiểm tra.
  const [session] = React.useState(() => ({ due: items, studied: practiceItems }));
  const { due, studied } = session;

  if (due.length > 0) return <ReviewRunner items={due} starredTerms={starredTerms} doneLabel="hôm nay" source={source} />;
  if (practicing) return <ReviewRunner items={studied} starredTerms={starredTerms} doneLabel={source === "saved" ? "đã lưu" : "đã học"} source={source} />;

  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-card p-6 text-center shadow-soft sm:p-10">
      <PartyPopper className="size-10 text-primary" />
      <h2 className="text-lg font-semibold">Không có từ {source === "saved" ? "đã lưu " : ""}nào đến hạn ôn hôm nay!</h2>
      <p className="max-w-md text-sm text-muted-foreground">
        {studied.length > 0
          ? `Bạn vẫn có thể ôn lại ${studied.length} từ ${source === "saved" ? "đã lưu" : "đã học"} với thẻ ghi nhớ, Nối từ, Blast, Bong bóng và bài Kiểm tra.`
          : source === "saved"
            ? "Bạn chưa lưu từ nào — lưu từ khi tra từ điển hoặc tự thêm ở mục Đã lưu, rồi quay lại đây để ôn."
            : "Học vài từ mới trước đã — sau đó bạn có thể quay lại đây để ôn bằng game."}
      </p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        {studied.length > 0 && (
          <Button onClick={() => setPracticing(true)}>
            <Rocket className="size-4" /> Ôn lại {studied.length} từ {source === "saved" ? "đã lưu" : "đã học"}
          </Button>
        )}
        <Button asChild variant="outline">
          {source === "saved" ? <Link href="/bookmarks">Mở Đã lưu</Link> : <Link href="/vocabulary/topics">Học thêm từ mới</Link>}
        </Button>
        {studied.length === 0 && (
          <Button asChild>
            <Link href="/dashboard">Về Tổng quan</Link>
          </Button>
        )}
      </div>
    </div>
  );
}

function ReviewRunner({
  items: studyItems,
  starredTerms,
  doneLabel,
  source,
}: {
  items: StudyItem[];
  starredTerms: string[];
  doneLabel: string;
  source: ReviewSource;
}) {

  // The words the 4-step flow is running on (null = not running): all of
  // them first, then whatever "Ôn tập lại" / "Ôn từ đang học" picks.
  const [flowItems, setFlowItems] = React.useState<StudyItem[] | null>(studyItems);
  const [flowRun, setFlowRun] = React.useState(0);
  const [showOverview, setShowOverview] = React.useState(false);
  const [sessionOverrides, setSessionOverrides] = React.useState<Record<string, boolean>>({});
  const startedAtRef = React.useRef<number | null>(null);

  const effectiveStarredTerms = React.useMemo(() => {
    const base = new Set(starredTerms.map((t) => t.toLowerCase()));
    for (const [term, needsReview] of Object.entries(sessionOverrides)) {
      if (needsReview) base.add(term);
      else base.delete(term);
    }
    return [...base];
  }, [starredTerms, sessionOverrides]);

  const [liveItems, recordStatus] = useLiveVocabStatus(studyItems);
  function handleItemResult(vocabularyWordId: string, rating: ReviewRating) {
    if (startedAtRef.current === null) startedAtRef.current = Date.now();
    recordStatus(vocabularyWordId, rating);
    trackEvent("vocab_word_rated", { rating, source: source === "saved" ? "review_saved" : "review" });
    void (source === "saved" ? practiceSavedWordAction(vocabularyWordId, rating) : practiceVocabularyWordAction(vocabularyWordId, rating));
    const term = studyItems.find((i) => i.id === vocabularyWordId)?.term.toLowerCase();
    if (term) setSessionOverrides((prev) => ({ ...prev, [term]: rating === "AGAIN" }));
  }

  function startFlow(list: StudyItem[]) {
    setShowOverview(false);
    setFlowItems(list);
    setFlowRun((r) => r + 1);
  }

  function finishFlow() {
    trackEvent("vocab_review_complete", { word_count: flowItems?.length ?? 0 });
    if (startedAtRef.current !== null) {
      void logStudySessionAction(Math.round((Date.now() - startedAtRef.current) / 1000));
      startedAtRef.current = null;
    }
    setFlowItems(null);
  }

  if (flowItems) {
    return <StudyFlow key={flowRun} items={flowItems} distractorPool={studyItems} onFinish={finishFlow} onItemResult={handleItemResult} />;
  }

  if (showOverview) {
    return (
      <VocabularyReviewOverview
        key={effectiveStarredTerms.join(",")}
        title={source === "saved" ? "Ôn từ đã lưu hôm nay" : "Ôn tập hôm nay"}
        items={liveItems}
        starredTerms={effectiveStarredTerms}
        onStartReview={startFlow}
      />
    );
  }

  const needsReviewCount = studyItems.filter((i) => effectiveStarredTerms.includes(i.term.toLowerCase())).length;
  return (
    <div className="flex flex-col items-center gap-4 rounded-3xl border border-success/30 bg-success/10 p-6 text-center sm:p-8">
      <span className="flex size-16 items-center justify-center rounded-full bg-success/20 text-success">
        <PartyPopper className="size-8" />
      </span>
      <p className="text-xl font-bold">Đã ôn xong {studyItems.length} từ {doneLabel}!</p>
      {needsReviewCount > 0 && (
        <p className="text-sm text-muted-foreground">
          Bạn có <strong className="text-foreground">{needsReviewCount}</strong>/{studyItems.length} từ chưa nhớ chắc — hãy ôn tập lại.
        </p>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="outline" onClick={() => setShowOverview(true)}>
          <RotateCcw className="size-4" /> Ôn tập lại
        </Button>
        <Button asChild>
          <Link href="/dashboard">Về Tổng quan</Link>
        </Button>
      </div>
    </div>
  );
}

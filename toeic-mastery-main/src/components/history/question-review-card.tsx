"use client";

import * as React from "react";
import Link from "next/link";
import { CheckCircle2, ChevronDown, Flag, MinusCircle, Star, XCircle } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PART_META } from "@/lib/constants/toeic";
import { AudioPlayer } from "@/components/exam/audio-player";
import { TtsAudioPlayer } from "@/components/exam/tts-audio-player";
import { PassageViewer } from "@/components/exam/passage-viewer";
import { AnswerOptionList } from "@/components/exam/answer-option";
import { ReportQuestionDialog } from "@/components/history/report-question-dialog";
import { answerMarkClass } from "@/components/history/answer-sheet";
import { DECISIONS } from "@/lib/services/attempt-analysis";
import { AskMentorButton } from "@/components/shared/ask-mentor-button";
import { toggleQuestionBookmarkAction, saveQuestionVocabularyAction } from "@/lib/actions/bookmarks";
import type { QuestionReview } from "@/lib/data/history";
import { ExplanationView } from "@/components/exam/explanation-view";

function StatusBadge({ review }: { review: QuestionReview }) {
  if (!review.selectedLabel) {
    return (
      <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
        <MinusCircle className="size-3.5" /> Bỏ qua
      </span>
    );
  }
  if (review.isCorrect) {
    return (
      <span className="flex items-center gap-1 text-xs font-medium text-success">
        <CheckCircle2 className="size-3.5" /> Đúng
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1 text-xs font-medium text-destructive">
      <XCircle className="size-3.5" /> Sai
    </span>
  );
}

function InsightNote({ insight, selectedLabel }: { insight: NonNullable<QuestionReview["insight"]>; selectedLabel: string | null }) {
  // Listening has no target: the recording sets the pace, so its time says nothing.
  const timed = !!selectedLabel && insight.timeSpentSec > 0 && !!insight.targetSec;
  const decision = insight.decision && insight.decision !== "guess" ? DECISIONS[insight.decision].label : null;
  if (!insight.label && !insight.changedFrom && !timed && !insight.bloomName) return null;

  return (
    <div className="rounded-xl border border-border p-4 text-sm">
      <p className="font-semibold text-foreground">Phân tích câu trả lời của bạn</p>
      {insight.label && (
        <p className="mt-1 text-foreground/90">
          <span className="font-medium text-destructive">{insight.label}.</span> {insight.tip}
        </p>
      )}
      {(insight.changedFrom || timed || insight.bloomName) && (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {insight.bloomName && <li>Bậc tư duy: {insight.bloomName}</li>}
          {decision && <li>{decision}</li>}
          {insight.decision === "guess" && <li>Dưới 8 giây, có thể là đoán</li>}
          {insight.changedFrom && (
            <li>
              Đổi từ {insight.changedFrom} sang {selectedLabel}
            </li>
          )}
          {timed && (
            <li>
              Làm trong {insight.timeSpentSec} giây, mức chuẩn {insight.targetSec} giây
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

export function QuestionReviewCard({
  review,
  index,
  attemptId,
  jumpSeq,
}: {
  review: QuestionReview;
  index: number;
  attemptId: string;
  /** Goes up each time the answer sheet links to this question; 0 otherwise. */
  jumpSeq: number;
}) {
  const [open, setOpen] = React.useState(false);
  const viewLogged = React.useRef(false);
  const cardRef = React.useRef<HTMLDivElement>(null);

  function logFirstView() {
    // First look at the explanation — a level-2 (Hiểu) side signal for the
    // Bloom distillation; fire-and-forget, never blocks the UI.
    if (!viewLogged.current && review.selectedLabel) {
      viewLogged.current = true;
      void fetch(`/api/attempts/${attemptId}/questions/${review.id}/explanation-view`, { method: "POST" }).catch(() => {});
    }
  }

  function toggleOpen() {
    setOpen((v) => !v);
    logFirstView();
  }

  const [handledJump, setHandledJump] = React.useState(0);
  if (jumpSeq && jumpSeq !== handledJump) {
    setHandledJump(jumpSeq);
    setOpen(true);
  }

  React.useEffect(() => {
    if (!jumpSeq) return;
    logFirstView();
    cardRef.current?.scrollIntoView({ block: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpSeq]);
  const [bookmarked, setBookmarked] = React.useState(review.isBookmarked);
  const [bookmarkPending, startBookmarkTransition] = React.useTransition();
  const [vocabPending, startVocabTransition] = React.useTransition();

  function handleBookmark() {
    startBookmarkTransition(async () => {
      const result = await toggleQuestionBookmarkAction(review.id);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      setBookmarked(!!result.bookmarked);
      toast.success(result.bookmarked ? "Đã lưu câu hỏi" : "Đã bỏ lưu câu hỏi");
    });
  }

  function handleSaveVocabulary() {
    if (review.vocabularyFocus.length === 0) {
      toast.info("Câu này chưa gắn từ vựng trọng tâm");
      return;
    }
    startVocabTransition(async () => {
      const result = await saveQuestionVocabularyAction(review.vocabularyFocus);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      toast.success(`Đã lưu ${review.vocabularyFocus.length} từ vựng`);
    });
  }

  return (
    <div
      ref={cardRef}
      id={`q-${review.id}`}
      className={cn("scroll-mt-24 rounded-2xl border bg-card shadow-soft", review.isFlagged ? "border-warning/40" : "border-border")}
    >
      <button
        type="button"
        onClick={toggleOpen}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left"
      >
        <div className="flex min-w-0 items-center gap-3">
          <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full text-xs tabular-nums", answerMarkClass(review))}>{index + 1}</span>
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">
              <span className="font-medium text-primary">{PART_META[review.part as keyof typeof PART_META].shortLabel}</span>
              {review.selectedLabel && !review.isCorrect && `, bạn chọn ${review.selectedLabel}, đáp án ${review.correctLabel}`}
            </p>
            <p className="truncate text-sm text-foreground/80">{review.prompt || "(Câu hỏi dạng nghe)"}</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {review.isFlagged && <Flag className="size-3.5 text-warning" />}
          <StatusBadge review={review} />
          <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")} />
        </div>
      </button>

      {open && (
        <div className="flex flex-col gap-4 border-t border-border px-4 py-4">
          {review.passage && (
            <div>
              {review.passage.audioUrl ? (
                <AudioPlayer src={review.passage.audioUrl} className="mb-3" />
              ) : (
                review.passage.transcript && <TtsAudioPlayer text={review.passage.transcript} className="mb-3" />
              )}
              <PassageViewer
                title={review.passage.title}
                texts={review.passage.texts}
                imageUrls={review.passage.imageUrl ? [review.passage.imageUrl] : []}
              />
            </div>
          )}
          {!review.passage &&
            (review.audioUrl ? (
              <AudioPlayer src={review.audioUrl} />
            ) : (
              review.transcript && <TtsAudioPlayer text={review.transcript} />
            ))}
          {review.prompt && <p className="text-sm leading-relaxed">{review.prompt}</p>}

          <AnswerOptionList options={review.options} selectedLabel={review.selectedLabel} correctLabel={review.correctLabel} onSelect={() => {}} disabled />

          {review.insight && <InsightNote insight={review.insight} selectedLabel={review.selectedLabel} />}

          <div className="rounded-xl bg-accent/50 p-4 text-sm">
            <p className="font-semibold text-foreground">Giải thích</p>
            <ExplanationView text={review.explanationVi} className="mt-1 text-foreground/90" />
            {review.explanationLocked && (
              <Link href="/pricing" className="mt-2 inline-block text-xs font-semibold text-primary hover:underline">
                Nâng cấp Pro để xem lời giải và transcript
              </Link>
            )}
            {review.options.some((o) => o.distractorExplanation) && (
              <ul className="mt-2 flex flex-col gap-1 text-xs text-muted-foreground">
                {review.options
                  .filter((o) => o.distractorExplanation)
                  .map((o) => (
                    <li key={o.label}>
                      <span className="font-medium">{o.label}.</span> {o.distractorExplanation}
                    </li>
                  ))}
              </ul>
            )}
          </div>

          {!review.explanationLocked && (review.transcript || review.passage?.transcript) && (
            <details>
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground">Xem transcript</summary>
              <p className="mt-1.5 whitespace-pre-line text-xs text-muted-foreground">
                {review.transcript ?? review.passage?.transcript}
              </p>
            </details>
          )}

          {review.evidenceText && (
            <p className="rounded-lg bg-warning/10 p-2.5 text-xs text-foreground/90">
              <span className="font-medium">Bằng chứng: </span>
              {review.evidenceText}
            </p>
          )}

          <div className="flex flex-wrap gap-2 border-t border-border pt-3.5">
            <Button size="sm" variant={bookmarked ? "default" : "outline"} disabled={bookmarkPending} onClick={handleBookmark}>
              <Star className={cn("size-3.5", bookmarked && "fill-current")} /> Lưu câu hỏi
            </Button>
            <Button size="sm" variant="outline" disabled={vocabPending} onClick={handleSaveVocabulary}>
              <Star className="size-3.5" /> Lưu từ vựng
            </Button>
            <AskMentorButton questionId={review.id} attemptId={attemptId} selectedLabel={review.selectedLabel} />
            <ReportQuestionDialog questionId={review.id} />
          </div>
        </div>
      )}
    </div>
  );
}

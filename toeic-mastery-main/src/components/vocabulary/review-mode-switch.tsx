"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Bookmark, Globe, Loader2, PauseCircle } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { setVocabReviewModeAction } from "@/lib/actions/vocabulary";

type Mode = "WEB" | "SAVED";

/**
 * Two review queues, one active at a time: "Từ trên web" (the site's own
 * words, up to 35 a day) and "Từ đã lưu" (Đã lưu, no daily cap). Switching to
 * one pauses the other — the paused web schedule is pushed forward when the
 * learner comes back, so nothing piles up meanwhile.
 */
export function ReviewModeSwitch({ mode, webDue, savedDue }: { mode: Mode; webDue: number | null; savedDue: number }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [target, setTarget] = React.useState<Mode | null>(null);

  function choose(next: Mode) {
    if (next === mode || pending) return;
    setTarget(next);
    startTransition(async () => {
      const res = await setVocabReviewModeAction(next);
      if (res.error) {
        toast.error(res.error);
        return;
      }
      toast.success(next === "SAVED" ? "Đã chuyển sang ôn từ đã lưu — tạm dừng từ trên web." : "Đã quay lại ôn từ trên web — tạm dừng từ đã lưu.");
      router.refresh();
    });
  }

  const options: { value: Mode; label: string; icon: typeof Globe; count: number | null; hint: string }[] = [
    { value: "WEB", label: "Từ trên web", icon: Globe, count: webDue, hint: "Tối đa 35 từ/ngày" },
    { value: "SAVED", label: "Từ đã lưu", icon: Bookmark, count: savedDue, hint: "Không giới hạn từ/ngày" },
  ];

  return (
    <div className="flex flex-col gap-2">
      <div role="radiogroup" aria-label="Chế độ ôn tập" className="grid grid-cols-2 gap-2 rounded-2xl border border-border bg-muted/40 p-1.5">
        {options.map((o) => {
          const active = o.value === mode;
          const Icon = o.icon;
          return (
            <button
              key={o.value}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={pending}
              onClick={() => choose(o.value)}
              className={cn(
                "flex min-w-0 flex-col items-start gap-0.5 rounded-xl px-3 py-2.5 text-left transition-colors sm:px-4",
                active ? "bg-card shadow-soft ring-1 ring-primary/40" : "text-muted-foreground hover:bg-card/60",
                pending && "opacity-70"
              )}
            >
              <span className="flex items-center gap-1.5 text-sm font-semibold">
                {pending && target === o.value ? <Loader2 className="size-4 animate-spin" /> : <Icon className={cn("size-4", active && "text-primary")} />}
                {o.label}
              </span>
              <span className="text-xs">
                {active ? (
                  <>
                    <strong className="text-foreground">{o.count ?? 0}</strong> từ đến hạn · {o.hint}
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <PauseCircle className="size-3.5" /> Tạm dừng{o.count ? ` (${o.count} từ chờ)` : ""} — bấm để chuyển
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { History, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { getRestoreCandidatesAction, restoreSavedWordsAction } from "@/lib/actions/dictionary";
import type { RestoreCandidate, RestoreSource } from "@/lib/data/saved-word-restore";

const SOURCE_LABEL: Record<RestoreSource, string> = {
  web: "Đã học trên web",
  star: "Đánh dấu sao cũ",
  lookup: "Đã tra từ điển",
};
const SOURCE_STYLE: Record<RestoreSource, string> = {
  web: "bg-primary/10 text-primary",
  star: "bg-warning/15 text-warning",
  lookup: "bg-muted text-muted-foreground",
};

/** "Khôi phục từ" — lists every word this account studied, starred or
 * looked up that isn't in Đã lưu now, and puts the ticked ones back. */
export function RestoreSavedWordsDialog() {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [candidates, setCandidates] = React.useState<RestoreCandidate[]>([]);
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const [query, setQuery] = React.useState("");
  const [saving, startSaving] = React.useTransition();

  async function openDialog() {
    setOpen(true);
    setLoading(true);
    setQuery("");
    const res = await getRestoreCandidatesAction();
    setLoading(false);
    if (res.error) {
      toast.error(res.error);
      setOpen(false);
      return;
    }
    const list = res.candidates ?? [];
    setCandidates(list);
    setPicked(new Set(list.map((c) => c.word)));
  }

  const q = query.trim().toLowerCase();
  const shown = q ? candidates.filter((c) => c.word.includes(q) || c.meaningVi?.toLowerCase().includes(q)) : candidates;

  function toggle(word: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(word)) next.delete(word);
      else next.add(word);
      return next;
    });
  }

  function setMany(words: string[], on: boolean) {
    setPicked((prev) => {
      const next = new Set(prev);
      for (const w of words) {
        if (on) next.add(w);
        else next.delete(w);
      }
      return next;
    });
  }

  function restore() {
    startSaving(async () => {
      const res = await restoreSavedWordsAction([...picked]);
      if (res.error) {
        toast.error(res.error);
        return;
      }
      toast.success(`Đã đưa lại ${res.count ?? 0} từ vào Đã lưu`);
      setOpen(false);
      router.refresh();
    });
  }

  const bySource = (s: RestoreSource) => candidates.filter((c) => c.sources.includes(s)).map((c) => c.word);

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-fit"
        onClick={() => void openDialog()}
        title="Đưa lại vào Đã lưu các từ bạn đã học, đánh dấu hoặc tra trước đây"
      >
        <History className="size-4" /> Khôi phục từ
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Khôi phục từ vào Đã lưu</DialogTitle>
            <DialogDescription>
              Các từ bạn từng học trên web, đánh dấu sao hoặc tra từ điển nhưng hiện không có trong Đã lưu. Tích chọn từ muốn đưa lại rồi bấm Khôi phục.
            </DialogDescription>
          </DialogHeader>

          {loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Đang tìm các từ cũ…
            </div>
          ) : candidates.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Không tìm thấy từ nào khác ngoài các từ đang có trong Đã lưu.</p>
          ) : (
            <div className="flex min-w-0 flex-col gap-3">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Tìm từ hoặc nghĩa…" className="pl-8" />
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <button type="button" className="font-medium text-primary hover:underline" onClick={() => setMany(shown.map((c) => c.word), true)}>
                  Chọn tất cả{q ? " kết quả" : ""} ({shown.length})
                </button>
                <button type="button" className="text-muted-foreground hover:underline" onClick={() => setMany(shown.map((c) => c.word), false)}>
                  Bỏ chọn{q ? " kết quả" : " tất cả"}
                </button>
                {(["web", "star", "lookup"] as const).map((s) => {
                  const words = bySource(s);
                  if (words.length === 0) return null;
                  const allOn = words.every((w) => picked.has(w));
                  return (
                    <button key={s} type="button" className="text-muted-foreground hover:underline" onClick={() => setMany(words, !allOn)}>
                      {allOn ? "Bỏ" : "Chọn"} nhóm “{SOURCE_LABEL[s]}” ({words.length})
                    </button>
                  );
                })}
              </div>
              <ScrollArea className="h-[45vh] rounded-lg border border-border">
                <div className="flex flex-col divide-y divide-border">
                  {shown.map((c) => (
                    <label key={c.word} className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-accent/40">
                      <input type="checkbox" checked={picked.has(c.word)} onChange={() => toggle(c.word)} className="size-4 shrink-0 accent-primary" />
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">{c.word}</span>
                        {c.meaningVi && <span className="ml-2 text-xs text-muted-foreground">{c.meaningVi}</span>}
                      </span>
                      <span className="flex shrink-0 flex-wrap justify-end gap-1">
                        {c.sources.map((s) => (
                          <span key={s} className={cn("rounded-full px-1.5 py-px text-[10px] font-semibold", SOURCE_STYLE[s])}>
                            {SOURCE_LABEL[s]}
                          </span>
                        ))}
                      </span>
                    </label>
                  ))}
                </div>
              </ScrollArea>
            </div>
          )}

          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)} disabled={saving}>
              Huỷ
            </Button>
            <Button onClick={restore} disabled={saving || loading || picked.size === 0}>
              {saving && <Loader2 className="size-4 animate-spin" />} Khôi phục {picked.size} từ
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

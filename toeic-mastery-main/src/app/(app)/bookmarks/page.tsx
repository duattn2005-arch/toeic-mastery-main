import type { Metadata } from "next";
import Link from "next/link";
import { BookA } from "lucide-react";
import { requireUser, isPro } from "@/lib/auth";
import { getBookmarks } from "@/lib/data/bookmarks";
import { canUseSavedWordReview } from "@/lib/constants/saved-word-review";
import { autoRestoreSavedWordsOnce, fixWebRestoreOnce, undoLookupRestoreOnce } from "@/lib/data/saved-word-restore";
import { BookmarksTabs } from "@/components/bookmarks/bookmarks-tabs";
import { DictionarySearch } from "@/components/dictionary/dictionary-search";

export const metadata: Metadata = { title: "Đã lưu" };

export default async function BookmarksPage() {
  const profile = await requireUser();
  const savedReview = canUseSavedWordReview(profile.email);
  // One time: bring back the saved words earlier right answers removed.
  if (savedReview) {
    await autoRestoreSavedWordsOnce(profile.id).catch((err) => console.error("saved words auto-restore failed", err));
    // ...and take back the dictionary lookups that restore wrongly added.
    await undoLookupRestoreOnce(profile.id).catch((err) => console.error("undo lookup restore failed", err));
    // ...and the studied-but-never-saved web words it added.
    await fixWebRestoreOnce(profile.id).catch((err) => console.error("fix web restore failed", err));
  }
  const { questionBookmarks, savedWords } = await getBookmarks(profile.id, isPro(profile));
  const categories = [...new Set(savedWords.map((w) => w.category).filter((c): c is string => !!c))].sort();

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Đã lưu</h1>
          <p className="mt-1 text-sm text-muted-foreground">Từ vựng và câu hỏi bạn đã đánh dấu.</p>
        </div>
        <div className="flex flex-col gap-1.5 sm:items-end">
          <DictionarySearch compact />
          <Link href="/dictionary" className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline">
            <BookA className="size-3.5" aria-hidden /> Mở từ điển đầy đủ
          </Link>
        </div>
      </div>

      <BookmarksTabs questionBookmarks={questionBookmarks} savedWords={savedWords} categories={categories} isPro={isPro(profile)} savedReview={savedReview} />
    </div>
  );
}

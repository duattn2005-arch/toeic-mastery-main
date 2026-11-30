"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteSavedWordAction,
  updateSavedWordAction,
  type SavedWordEdit,
} from "@/lib/actions/dictionary";

export interface EditableSavedWord {
  id: string;
  word: string;
  meaningVi?: string | null;
  ipa?: string | null;
  partOfSpeech?: string | null;
  exampleEn?: string | null;
  note?: string | null;
  category: string | null;
}

function toForm(w: EditableSavedWord): SavedWordEdit {
  return {
    word: w.word,
    meaningVi: w.meaningVi ?? "",
    ipa: w.ipa ?? "",
    partOfSpeech: w.partOfSpeech ?? "",
    exampleEn: w.exampleEn ?? "",
    note: w.note ?? "",
    category: w.category ?? "",
  };
}

/** "Sửa từ" — edit every field of one saved word (word, meaning, IPA,
 * type, example, note, topic), or delete it. */
export function EditSavedWordDialog({
  word,
  categories,
  open,
  onOpenChange,
}: {
  word: EditableSavedWord | null;
  categories: string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open && word !== null} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Sửa từ</DialogTitle>
          <DialogDescription>
            Nội dung bạn sửa sẽ được dùng ở mọi nơi: danh sách Đã lưu, ôn tập,
            game và file PDF.
          </DialogDescription>
        </DialogHeader>
        {word && (
          <EditForm
            key={word.id}
            word={word}
            categories={categories}
            onDone={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditForm({
  word,
  categories,
  onDone,
}: {
  word: EditableSavedWord;
  categories: string[];
  onDone: () => void;
}) {
  const router = useRouter();
  const [form, setForm] = React.useState<SavedWordEdit>(() => toForm(word));
  const [pending, startTransition] = React.useTransition();
  const [confirmDelete, setConfirmDelete] = React.useState(false);

  const set =
    (key: keyof SavedWordEdit) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm((f) => ({ ...f, [key]: e.target.value }));

  function save() {
    startTransition(async () => {
      const res = await updateSavedWordAction(word.id, form);
      if (res.error) {
        toast.error(res.error);
        return;
      }
      toast.success("Đã lưu thay đổi");
      onDone();
      router.refresh();
    });
  }

  function remove() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    startTransition(async () => {
      const res = await deleteSavedWordAction(word.word);
      if (res.error) {
        toast.error(res.error);
        return;
      }
      toast.success(`Đã xoá "${word.word}"`);
      onDone();
      router.refresh();
    });
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="sw-word">Từ / cụm từ</Label>
        <Input
          id="sw-word"
          value={form.word}
          onChange={set("word")}
          required
          maxLength={80}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="sw-meaning">Nghĩa tiếng Việt</Label>
        <Textarea
          id="sw-meaning"
          value={form.meaningVi}
          onChange={set("meaningVi")}
          rows={2}
          maxLength={500}
          placeholder="VD: nộp đơn, ứng tuyển"
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="grid gap-1.5">
          <Label htmlFor="sw-ipa">Phiên âm</Label>
          <Input
            id="sw-ipa"
            value={form.ipa}
            onChange={set("ipa")}
            maxLength={80}
            placeholder="/əˈplaɪ/"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="sw-pos">Loại từ</Label>
          <Input
            id="sw-pos"
            value={form.partOfSpeech}
            onChange={set("partOfSpeech")}
            maxLength={40}
            placeholder="n, v, adj…"
          />
        </div>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="sw-example">Câu ví dụ</Label>
        <Textarea
          id="sw-example"
          value={form.exampleEn}
          onChange={set("exampleEn")}
          rows={2}
          maxLength={500}
          placeholder="VD: Please apply for the position by Friday."
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="sw-note">Ghi chú</Label>
        <Textarea
          id="sw-note"
          value={form.note}
          onChange={set("note")}
          rows={2}
          maxLength={1000}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="sw-category">Chủ đề</Label>
        <Input
          id="sw-category"
          value={form.category}
          onChange={set("category")}
          maxLength={60}
          list="sw-categories"
          placeholder="Để trống = chưa phân loại"
        />
        <datalist id="sw-categories">
          {categories.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </div>

      <DialogFooter className="mt-2 flex-row items-center justify-between gap-2 sm:justify-between">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-destructive hover:text-destructive"
          disabled={pending}
          onClick={remove}
        >
          <Trash2 className="size-4" />{" "}
          {confirmDelete ? "Bấm lần nữa để xoá" : "Xoá từ"}
        </Button>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onDone}
          >
            Huỷ
          </Button>
          <Button type="submit" disabled={pending}>
            {pending && <Loader2 className="size-4 animate-spin" />} Lưu
          </Button>
        </div>
      </DialogFooter>
    </form>
  );
}

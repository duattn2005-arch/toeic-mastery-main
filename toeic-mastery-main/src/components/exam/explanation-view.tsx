import { Fragment } from "react";
import { cn } from "@/lib/utils";

/**
 * Renders a question explanation. Plain text keeps the old look; text written in the sectioned
 * format (imported ETS 2027 keys: "## Câu hỏi", "## Lựa chọn", "## Giải thích", "## Từ vựng",
 * "## Bài nghe"/"## Bài đọc") gets the answer-book layout: highlighted correct option, numbered
 * steps, tips and a vocabulary table. Parsing lives in parseExplanation so it can be tested alone.
 */
export function ExplanationView({ text, className }: { text: string; className?: string }) {
  const doc = parseExplanation(text);
  if (!doc) return <p className={cn("whitespace-pre-line", className)}>{text}</p>;

  return (
    <div className={cn("flex flex-col gap-4 text-left", className)}>
      {doc.sections.map((s, i) => (
        <Fragment key={i}>{renderSection(s, doc.correct)}</Fragment>
      ))}
    </div>
  );
}

export interface VocabRow {
  word: string;
  pos: string;
  ipa: string;
  meaning: string;
  fields: Record<string, string>;
}
export type Section =
  | { kind: "question"; en: string; vi: string }
  | { kind: "options"; items: { label: string; en: string; vi: string }[] }
  | { kind: "explain"; lines: string[] }
  | { kind: "vocab"; rows: VocabRow[] }
  | { kind: "passage"; title: string; pairs: { en: string; vi: string }[] };

/** Returns null when the text is not in the sectioned format. */
export function parseExplanation(text: string): { correct: string | null; sections: Section[] } | null {
  if (!/^## /m.test(text)) return null;
  const correct = text.match(/^Đáp án đúng:\s*([A-D])/m)?.[1] ?? null;
  const sections: Section[] = [];
  for (const chunk of text.split(/^## /m).slice(1)) {
    const [title, ...rest] = chunk.split("\n");
    const lines = rest.map((l) => l.trimEnd()).filter((l) => l.trim());
    const name = title.trim();
    if (name === "Câu hỏi") {
      sections.push({ kind: "question", en: lines.filter((l) => !l.startsWith("> ")).join(" "), vi: viOf(lines) });
    } else if (name === "Lựa chọn") {
      const items: { label: string; en: string; vi: string }[] = [];
      for (const l of lines) {
        const m = l.match(/^\(([A-D])\)\s*(.*)$/);
        if (m) items.push({ label: m[1], en: m[2], vi: "" });
        else if (l.startsWith("> ") && items.length) items[items.length - 1].vi = l.slice(2);
      }
      sections.push({ kind: "options", items });
    } else if (name === "Giải thích") {
      sections.push({ kind: "explain", lines });
    } else if (name === "Từ vựng") {
      const rows: VocabRow[] = [];
      for (const l of lines) {
        if (l.startsWith("- ")) {
          const [word = "", pos = "", ipa = "", meaning = ""] = l.slice(2).split(" | ").map((x) => x.trim());
          rows.push({ word, pos, ipa, meaning, fields: {} });
        } else if (rows.length) {
          const m = l.trim().match(/^([^:]+):\s*(.*)$/);
          if (m) rows[rows.length - 1].fields[m[1]] = m[2];
        }
      }
      sections.push({ kind: "vocab", rows });
    } else {
      const pairs: { en: string; vi: string }[] = [];
      for (const l of lines) {
        if (l.startsWith("> ") && pairs.length) pairs[pairs.length - 1].vi = l.slice(2);
        else pairs.push({ en: l, vi: "" });
      }
      sections.push({ kind: "passage", title: name, pairs });
    }
  }
  return { correct, sections };
}

function viOf(lines: string[]) {
  return lines
    .filter((l) => l.startsWith("> "))
    .map((l) => l.slice(2))
    .join(" ");
}

const HEADING = "text-[11px] font-bold uppercase tracking-wide text-primary";

function renderSection(s: Section, correct: string | null) {
  switch (s.kind) {
    case "question":
      return (
        <div>
          <p className="font-semibold text-foreground">{s.en}</p>
          {s.vi && <p className="mt-0.5 text-blue-700 dark:text-blue-300">{s.vi}</p>}
        </div>
      );
    case "options":
      return (
        <div className="grid gap-1.5 sm:grid-cols-2">
          {s.items.map((o) => {
            const ok = o.label === correct;
            return (
              <div key={o.label} className={cn("rounded-lg border px-2.5 py-1.5", ok ? "border-success/40 bg-success/10" : "border-transparent")}>
                <p className={cn(ok && "font-semibold text-success")}>
                  ({o.label}) {o.en}
                </p>
                {o.vi && <p className={cn("text-[0.92em]", ok ? "text-success" : "text-blue-700 dark:text-blue-300")}>{o.vi}</p>}
              </div>
            );
          })}
        </div>
      );
    case "explain":
      return (
        <div className="flex flex-col gap-2 rounded-xl border bg-background/60 p-3">
          <p className={HEADING}>Giải thích</p>
          {s.lines.map((l, i) => renderExplainLine(l, i))}
        </div>
      );
    case "vocab":
      return <VocabTable rows={s.rows} />;
    case "passage":
      return (
        <details className="rounded-xl border bg-background/60 p-3">
          <summary className={cn(HEADING, "cursor-pointer")}>{s.title} (song ngữ)</summary>
          <div className="mt-2 flex flex-col gap-2">
            {s.pairs.map((p, i) => (
              <div key={i}>
                <p className="text-foreground">{p.en}</p>
                {p.vi && <p className="text-blue-700 dark:text-blue-300">{p.vi}</p>}
              </div>
            ))}
          </div>
        </details>
      );
  }
}

function renderExplainLine(l: string, i: number) {
  const step = l.match(/^### (\d+)\.\s*(.*)$/);
  if (step)
    return (
      <p key={i} className="mt-1 flex items-center gap-2 font-semibold text-primary">
        <span className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-[11px] text-primary-foreground">{step[1]}</span>
        {step[2]}
      </p>
    );
  if (l.startsWith("#### ")) return <p key={i} className="mt-1 font-semibold text-foreground">{l.slice(5)}</p>;
  const lab = l.match(/^\*\*(.+?):\*\*\s*(.*)$/);
  if (lab && /^Mẹo/.test(lab[1]))
    return (
      <p key={i} className="rounded-lg bg-warning/15 px-2.5 py-1.5 text-foreground/90">
        <span className="font-semibold">{lab[1]}:</span> {lab[2]}
      </p>
    );
  if (lab)
    return (
      <p key={i} className="text-foreground/90">
        <span className="font-semibold text-foreground">{lab[1]}:</span> {lab[2]}
      </p>
    );
  return (
    <p key={i} className="text-foreground/90">
      {l}
    </p>
  );
}

const VOCAB_COLS = [
  { key: "Cụm từ", label: "Cụm từ", tone: "text-primary" },
  { key: "Đồng nghĩa", label: "Đồng nghĩa", tone: "text-success" },
  { key: "Trái nghĩa", label: "Trái nghĩa", tone: "text-destructive" },
  { key: "Họ từ", label: "Họ từ", tone: "text-foreground" },
];

/** "a = nghĩa a; b = nghĩa b" -> stacked items, English bold. */
function Pairs({ value }: { value?: string }) {
  if (!value) return null;
  return (
    <div className="flex flex-col gap-1">
      {value.split("; ").map((it, i) => {
        const [en, vi] = it.split(" = ");
        return (
          <div key={i}>
            <p className="font-semibold text-foreground">{en}</p>
            {vi && <p className="text-muted-foreground">{vi}</p>}
          </div>
        );
      })}
    </div>
  );
}

function VocabTable({ rows }: { rows: VocabRow[] }) {
  if (!rows.length) return null;
  return (
    <div className="flex flex-col gap-2">
      <p className={HEADING}>Từ vựng nên học</p>
      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full min-w-[640px] border-collapse text-[0.92em]">
          <thead className="bg-muted/60">
            <tr className="text-left">
              <th className="p-2 font-semibold text-primary">Từ vựng</th>
              <th className="p-2 font-semibold text-primary">Nghĩa và ví dụ</th>
              {VOCAB_COLS.map((c) => (
                <th key={c.key} className={cn("p-2 font-semibold", c.tone)}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const [exEn, exVi] = (r.fields["Ví dụ"] ?? "").split(" | ");
              const tip = r.fields["Mẹo TOEIC"];
              return (
                <Fragment key={i}>
                  <tr className="border-t align-top">
                    <td className="p-2">
                      <p className="font-bold text-foreground">{r.word}</p>
                      {r.pos && <p className="text-muted-foreground">{r.pos}</p>}
                      {r.ipa && <p className="text-muted-foreground">{r.ipa}</p>}
                    </td>
                    <td className="p-2">
                      <p className="font-semibold text-foreground">{r.meaning}</p>
                      {exEn && <p className="mt-0.5 text-foreground/90">{exEn}</p>}
                      {exVi && <p className="text-muted-foreground">{exVi}</p>}
                    </td>
                    {VOCAB_COLS.map((c) => (
                      <td key={c.key} className="p-2">
                        <Pairs value={r.fields[c.key]} />
                      </td>
                    ))}
                  </tr>
                  {tip && (
                    <tr>
                      <td colSpan={6} className="bg-warning/10 px-2 py-1.5 text-foreground/90">
                        <span className="font-semibold">Mẹo TOEIC:</span> {tip}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

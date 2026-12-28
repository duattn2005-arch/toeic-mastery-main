"""Builds import bundles (test.json + media/) for "TOEIC 2027" Test 01-10 from the answer-book PDFs
(De thi + Dap an, text layer) and the per-question cut audio, for scripts/import-ets-tests.ts.
Explanations are written in the sectioned format that components/exam/explanation-view.tsx renders.

usage: python -I -X utf8 scripts/build-ets2027-bundles.py <unzipped source dir> <out dir> [test numbers...]
then:  python -I -X utf8 scripts/check-ets-bundles.py <out dir>
"""
import json, re, shutil, sys
from pathlib import Path
import fitz

SRC, OUT = Path(sys.argv[1]), Path(sys.argv[2])
ONLY = [int(x) for x in sys.argv[3:]] or list(range(1, 11))
WHITE, GREEN, BLUE_H = 0xFFFFFF, 0x14532D, 0x1D4ED8
PART_OF = lambda n: "PART1" if n <= 6 else "PART2" if n <= 31 else "PART3" if n <= 70 else "PART4" if n <= 100 else "PART5" if n <= 130 else "PART6" if n <= 146 else "PART7"
ISSUES = []


def warn(msg):
    ISSUES.append(msg)
    print("  !", msg)


# ---------------------------------------------------------------- line model
class Line:
    def __init__(self, page, l):
        self.page = page
        self.spans = [s for s in l["spans"] if s["text"].strip() or s["text"] == "\xa0"]
        self.x, self.y, self.x1, self.y1 = l["bbox"]
        s0 = self.spans[0]
        self.size, self.color = s0["size"], s0["color"]
        self.bold = "Bold" in s0["font"] or "Semi" in s0["font"]
        self.text = clean("".join(s["text"] for s in l["spans"]))

    def text_without(self, pred):
        return clean("".join(s["text"] for s in self.spans if not pred(s)))


def clean(t):
    return re.sub(r"\s+", " ", t.replace("\xa0", " ")).strip()


def lines_of(doc):
    out = []
    for pn, p in enumerate(doc):
        if "Tô kín một ô" in p.get_text():
            continue  # answer sheet
        for b in p.get_text("dict")["blocks"]:
            for l in b.get("lines", []):
                if any(s["text"].strip() or s["text"] == "\xa0" for s in l["spans"]):
                    ln = Line(pn, l)
                    if 32 < ln.y < 805:  # drop running header/footer
                        out.append(ln)
    return out


def is_badge(ln):
    return ln.bold and 7.9 < ln.size < 8.5 and re.fullmatch(r"\d{1,3}", ln.text) and ln.x < 70


def bold_span(s):
    return "Bold" in s["font"] or "Semi" in s["font"]


# ---------------------------------------------------------------- test book (De thi)
def parse_book(path, first, last):
    """Questions (prompt/options), Part 1 photos, graph images and passage boxes from a test book PDF."""
    doc = fitz.open(path)
    lines = lines_of(doc)
    W = doc[0].rect.width
    # passage boxes: big stroked rectangles that hold text
    boxes = []
    for pn, p in enumerate(doc):
        for dr in p.get_drawings():
            r = dr["rect"]
            if r.width > W * 0.55 and r.height > 30 and dr.get("color") is not None and 40 < r.y0 < 800:
                if not any(b[0] == pn and abs(b[1].y0 - r.y0) < 2 and abs(b[1].x0 - r.x0) < 2 for b in boxes):
                    # skip boxes nested inside another box (tables inside a passage)
                    boxes.append((pn, fitz.Rect(r)))
    boxes = [b for b in boxes if not any(o is not b and o[0] == b[0] and o[1].contains(b[1]) and o[1] != b[1] for o in boxes)]
    in_box = lambda ln: any(b[0] == ln.page and b[1].contains(fitz.Point(ln.x + 1, ln.y + 2)) for b in boxes)

    headers = [ln for ln in lines if re.match(r"Questions \d+\s*[-–]\s*\d+ refer", ln.text)]
    # question lines in reading order: page, column, y (full-width headers/boxes excluded)
    qlines = [ln for ln in lines if not in_box(ln) and ln not in headers and ln.size < 11 and "GO ON TO THE NEXT PAGE" not in ln.text]
    # band = how many group headers sit above the line on its page, so two groups on one page read in order
    band = lambda ln: sum(1 for h in headers if h.page == ln.page and h.y < ln.y)
    col = lambda ln: band(ln) * 2 + (0 if ln.x < W / 2 - 10 else 1)
    qlines = merge_rows(qlines, col)
    qs, cur, expect = {}, None, first
    for ln in qlines:
        m = re.fullmatch(r"(\d{1,3})\.?", ln.text)
        m2 = re.match(r"^(\d{1,3})(?:\.\s*|\s+)(.*)$", ln.text) if not m else None
        if (m and int(m.group(1)) == expect) or (m2 and int(m2.group(1)) == expect and ln.x < (W / 2 + 40)):
            cur = {"n": expect, "prompt": [], "options": [], "page": ln.page, "x": ln.x, "y": ln.y, "col": col(ln), "last": ln}
            qs[expect] = cur
            expect += 1
            if m2 and m2.group(2).strip():
                start_option_or_prompt(cur, ln, m2.group(2))
            continue
        if not cur or ln.page != cur["last"].page and ln.page != cur["last"].page + 1:
            continue
        if ln.text.startswith("Mark your answer"):
            continue
        gap = ln.y - cur["last"].y1 if ln.page == cur["last"].page and col(ln) == col(cur["last"]) else 0
        if gap > 14:  # far from the question: directions, next part heading...
            continue
        start_option_or_prompt(cur, ln, None)
    missing = [n for n in range(first, last + 1) if n not in qs]
    if missing:
        warn(f"{path.name}: missing questions {missing[:10]}")

    # images: Part 1 photos & Part 3/4 graphics
    images = []
    for pn, p in enumerate(doc):
        for info in p.get_image_info(xrefs=True):
            r = fitz.Rect(info["bbox"])
            if r.width > 80 and r.height > 40 and info["xref"]:
                images.append((pn, r, info["xref"]))
    return doc, lines, qs, boxes, headers, images


def merge_rows(lines, col):
    """Joins line fragments on the same visual row (badge, text, blank, text) into one line, in reading order."""
    lines = sorted(lines, key=lambda ln: (ln.page, col(ln), ln.y))
    rows = []
    for ln in lines:
        r = rows[-1] if rows else None
        if r and r[0].page == ln.page and col(r[0]) == col(ln) and abs(r[0].y - ln.y) < 3.5:
            r.append(ln)
        else:
            rows.append([ln])
    out = []
    for r in rows:
        r.sort(key=lambda ln: ln.x)
        # a badge stays its own line; the rest of the row is merged
        badge = [ln for ln in r if is_badge_book(ln)]
        rest = [ln for ln in r if ln not in badge]
        out += badge
        if rest:
            m = rest[0]
            for o in rest[1:]:
                m.spans = m.spans + o.spans
                m.x1 = o.x1
            m.text = clean("".join(s["text"] for s in m.spans))
            out.append(m)
    return out


def is_badge_book(ln):
    return re.fullmatch(r"\d{1,3}\.?", ln.text) is not None and ln.x < 330


def start_option_or_prompt(q, ln, text):
    t = text if text is not None else ln.text
    m = re.match(r"^\(([A-D])\)\s*(.*)$", t)
    if m:
        q["options"].append([m.group(1), m.group(2), ln.x])
    elif q["options"]:
        q["options"][-1][1] += " " + t
    else:
        # Part 5 blank is a lone nbsp span
        t2 = "".join("-------" if s["text"] == "\xa0" else s["text"] for s in ln.spans) if text is None else t
        q["prompt"].append(clean(t2.replace("\xa0", " ")).replace("------- ", "-------").replace(" -------", " -------"))
    q["last"] = ln


def prompt_text(q):
    t = " ".join(q["prompt"])
    t = re.sub(r"\s*-------\s*", " ------- ", t).strip()
    return re.sub(r"\s+([.,;:?!])", r"\1", t)


# ---------------------------------------------------------------- answer book (Dap an)
COLS = [120, 240, 328, 404, 480]


def colno(x):
    for i, c in enumerate(COLS):
        if x < c:
            return i
    return 5


def parse_key(path, first, last):
    doc = fitz.open(path)
    lines = lines_of(doc)
    # answer table on page 2
    toks = [ln.text for ln in lines if ln.page == 1]
    key = {}
    i = 0
    while i < len(toks) - 1:
        if re.fullmatch(r"\d{1,3}", toks[i]) and re.fullmatch(r"[A-D]", toks[i + 1]):
            key[int(toks[i])] = toks[i + 1]
            i += 2
        else:
            i += 1
    if sorted(key) != list(range(first, last + 1)):
        warn(f"{path.name}: answer table has {len(key)} entries")

    cards, groups = {}, []
    mode, cur, group, row, vocab_target = None, None, None, None, None
    # reading order by position; badges and vocab row heads sit a hair lower than their neighbours
    lift = lambda ln: 3 if is_badge(ln) or (ln.x < 50 and ln.bold and 9.3 < ln.size < 10) else 0
    body = sorted((ln for ln in lines if ln.page >= 2), key=lambda ln: (ln.page, ln.y - lift(ln)))
    for ln in body:
        if ln.size >= 14:  # part title
            mode = "skip"
            continue
        if ln.size < 9.2 and ln.color == 0x475569 and ln.x < 45 and mode == "skip":
            continue  # part subtitle
        if re.match(r"Questions \d+\s*[-–]\s*\d+ refer", ln.text):
            a, b = map(int, re.findall(r"\d+", ln.text)[:2])
            group = {"range": (a, b), "title": ln.text, "lines": []}
            groups.append(group)
            mode, cur = "group", None
            continue
        if is_badge(ln) and first <= int(ln.text) <= last:
            n = int(ln.text)
            cur = {"n": n, "head": [], "expl": [], "vocab": [], "group": group if group and group["range"][0] <= n <= group["range"][1] else None}
            cards[n] = cur
            mode = "card"
            vocab_target = cur
            continue
        if ln.text == "Từ vựng nên học" or (ln.bold and ln.size < 8.3 and ln.color in (BLUE_H, 0x166534, 0xB91C1C, 0x334155) and ln.text in ("Nghĩa và ví dụ", "Cụm từ", "Đồng nghĩa", "Trái nghĩa", "Họ từ")):
            mode = "vocab"
            row = None
            continue
        if mode == "group":
            group["lines"].append(ln)
        elif mode == "card":
            (cur["head"] if ln.size >= 9 else cur["expl"]).append(ln)
        elif mode == "vocab" and vocab_target:
            c = colno(ln.x)
            if ln.text.startswith("Mẹo TOEIC"):
                if row:
                    row["tip"] = [ln.text_without(lambda s: False)]
                    row["tip_mode"] = True
                continue
            if ln.x < 50 and ln.bold and ln.size > 9.3:
                row = {"cells": {i: [] for i in range(6)}, "tip": None, "tip_mode": False}
                vocab_target["vocab"].append(row)
                row["cells"][0].append(ln)
                continue
            if row:
                if row["tip_mode"] and c == 0:
                    row["tip"].append(ln.text)
                else:
                    row["cells"][c].append(ln)
    return key, cards, groups


def option_parts(head, label):
    """Splits the card's big-font lines into prompt EN/VI and options [label, en, vi]."""
    anchors = []
    for ln in head:
        m = re.match(r"^\(([A-D])\)", ln.text)
        if m:
            anchors.append({"label": m.group(1), "x": ln.x, "y": (ln.page, ln.y), "en": [], "vi": [], "green": ln.color == GREEN})
    pen, pvi = [], []
    first_y = min((a["y"] for a in anchors), default=(99, 9999))
    for ln in head:
        if (ln.page, ln.y) < first_y:
            (pvi if ln.size < 9.4 else pen).append(ln.text)
            continue
        m = re.match(r"^\(([A-D])\)\s*", ln.text)
        if m:
            a = next(a for a in anchors if a["label"] == m.group(1) and a["y"] == (ln.page, ln.y))
            # inline "(A) word (n) nghĩa": EN spans are the bigger/bolder ones before the meaning
            en, vi = [], []
            for s in ln.spans:
                txt = s["text"]
                if s["size"] < 9.4 or (s["color"] not in (0x0F172A, GREEN) ):
                    vi.append(txt)
                elif vi:
                    vi.append(txt)
                else:
                    en.append(txt)
            en_t = re.sub(r"^\([A-D]\)\s*", "", clean("".join(en)))
            a["en"].append(en_t)
            if clean("".join(vi)):
                a["vi"].append(clean("".join(vi)))
            continue
        cands = [a for a in anchors if a["y"] < (ln.page, ln.y) and abs(a["x"] - ln.x) < 60]
        if not cands:
            continue
        a = max(cands, key=lambda a: a["y"])
        (a["vi"] if ln.size < 9.4 else a["en"]).append(ln.text)
    return " ".join(pen), " ".join(pvi), anchors


def split_inline_meaning(en):
    """P5/P6 '(A) interest (n, v) sự quan tâm' -> ('interest', '(n, v) sự quan tâm') when the meaning shares the span."""
    m = re.match(r"^(.*?)\s+(\((?:n|v|adj|adv|prep|conj|pron|det|phr\.?v?|n, v|v, n|adj, adv)[^)]*\).*)$", en)
    if m and re.search(r"[À-ỹđĐ]", m.group(2)):
        return m.group(1), m.group(2)
    m = re.match(r"^([A-Za-z][A-Za-z' \-]*?)\s+([A-ZĐ]?[a-zà-ỹđ]*[à-ỹđ][^\n]*)$", en)
    if m and re.search(r"[à-ỹđ]", m.group(2)) and not re.search(r"[à-ỹđ]", m.group(1)):
        return m.group(1), m.group(2)
    return en, ""


def expl_text(lines):
    """Explanation column -> markup lines: '### title' steps, '#### heading', '**Label:** text' paragraphs."""
    out, step = [], 0
    prev = None
    for ln in sorted(lines, key=lambda l: (l.page, l.y, l.x)):
        if ln.color == WHITE and re.fullmatch(r"\d", ln.text):
            continue  # step number badge
        txt = ln.text_without(lambda s: s["color"] == WHITE and re.fullmatch(r"\s*\d+\s*", s["text"]))
        if not txt:
            continue
        new_para = prev is None or ln.page != prev.page or ln.y - prev.y1 > 6 or ln.bold
        if ln.bold and ln.color == BLUE_H:
            step += 1
            out.append(f"### {step}. {txt}")
            prev = None
            continue
        if ln.bold and ":" not in txt and len(txt) < 30 and not txt.startswith("("):
            out.append(f"#### {txt}")
            prev = None
            continue
        if new_para:
            spans = [s for s in ln.spans if s["text"].strip()]
            lab = ""
            if spans and bold_span(spans[0]):
                b = "".join(s["text"] for s in spans if bold_span(s))
                m = re.match(r"^([^:]{1,40}):\s*(.*)$", txt)
                if m and txt.startswith(clean(b)[: len(m.group(1))]):
                    lab, txt = m.group(1), m.group(2)
            out.append(f"**{lab}:** {txt}" if lab else txt)
        else:
            out[-1] += " " + txt
        prev = ln
    return out


def cell_items(lines):
    items = []
    prev = None
    for ln in lines:
        if ln.bold and ln.size < 8.5:
            if prev is not None and prev.bold and prev.size < 8.5 and ln.y - prev.y1 < 3:
                items[-1][0] += " " + ln.text
            else:
                items.append([ln.text, ""])
        elif items:
            items[-1][1] = (items[-1][1] + " " + ln.text).strip()
        prev = ln
    return items


def vocab_markup(row):
    c = row["cells"]
    head = c[0]
    word = head[0].text
    meta = [ln.text for ln in head[1:]]
    pos = next((m for m in meta if "·" in m or re.fullmatch(r"[a-z. ]+", m)), "")
    ipa = " ".join(m for m in meta if "/" in m)
    mean_lines = c[1]
    meaning = mean_lines[0].text if mean_lines else ""
    ex_en = " ".join(ln.text for ln in mean_lines[1:] if ln.color != 0x334155)
    ex_vi = " ".join(ln.text for ln in mean_lines[1:] if ln.color == 0x334155)
    out = [f"- {word} | {pos} | {ipa} | {meaning}"]
    if ex_en:
        out.append(f"  Ví dụ: {ex_en}" + (f" | {ex_vi}" if ex_vi else ""))
    for i, lab in ((2, "Cụm từ"), (3, "Đồng nghĩa"), (4, "Trái nghĩa"), (5, "Họ từ")):
        its = cell_items(c[i])
        if its:
            out.append(f"  {lab}: " + "; ".join(f"{a} = {b}" if b else a for a, b in its))
    if row["tip"]:
        tip = re.sub(r"^Mẹo TOEIC:\s*", "", " ".join(row["tip"]))
        out.append(f"  Mẹo TOEIC: {tip}")
    return out


def bilingual(group, two_col):
    """Group passage/dialogue -> list of (en, vi) chunks, and the English transcript."""
    drop = lambda s: s["color"] == WHITE or s["size"] < 7.6
    lines = [ln for ln in group["lines"] if ln.text_without(drop)]
    pairs = []
    if two_col:
        en = [ln for ln in lines if ln.x < 300]
        vi = [ln for ln in lines if ln.x >= 300]
        turns = []
        for ln in en:
            if turns and ln.page == turns[-1]["last"].page and ln.y - turns[-1]["last"].y1 < 8:
                turns[-1]["en"].append(ln.text_without(drop)); turns[-1]["last"] = ln
            else:
                turns.append({"y": (ln.page, ln.y), "en": [ln.text_without(drop)], "vi": [], "last": ln})
        for ln in vi:
            cands = [t for t in turns if t["y"] <= (ln.page, ln.y + 4)]
            if cands:
                cands[-1]["vi"].append(ln.text)
        pairs = [(clean(" ".join(t["en"])), clean(" ".join(t["vi"]))) for t in turns]
    else:
        for ln in lines:
            is_vi = ln.color in (0x1E3A8A, 0x1E5A8A)
            t = ln.text_without(drop)
            if not pairs or (is_vi and pairs[-1][2] == "en" and False):
                pass
            if is_vi:
                if pairs and pairs[-1][2] in ("en", "vi"):
                    if pairs[-1][2] == "en":
                        pairs[-1][1] = t; pairs[-1][2] = "vi"
                    else:
                        pairs[-1][1] += " " + t
                else:
                    pairs.append(["", t, "vi"])
            else:
                if pairs and pairs[-1][2] == "en":
                    pairs[-1][0] += " " + t
                else:
                    pairs.append([t, "", "en"])
        pairs = [(clean(a), clean(b)) for a, b, _ in pairs]
    pairs = [(re.sub(r"\s+([.,;:?!])", r"\1", a), b) for a, b in pairs]
    return pairs


# ---------------------------------------------------------------- assemble
FORMATS = [("e-mail", "EMAIL"), ("email", "EMAIL"), ("advertisement", "ADVERTISEMENT"), ("memo", "MEMO"), ("notice", "NOTICE"), ("article", "ARTICLE"),
           ("chat", "CHAT"), ("text-message", "CHAT"), ("text message", "CHAT"), ("invoice", "INVOICE"), ("schedule", "SCHEDULE"), ("form", "FORM"), ("letter", "LETTER")]


def fmt_of(title, part):
    if part == "PART3":
        return "CONVERSATION"
    if part == "PART4":
        return "TALK"
    t = title.lower()
    for k, v in FORMATS:
        if k in t.split("refer to the following", 1)[-1]:
            return v
    return "OTHER"


def save_image(doc, xref, dest):
    info = doc.extract_image(xref)
    ext = info["ext"] if info["ext"] in ("jpeg", "jpg", "png") else "png"
    if ext not in ("jpeg", "jpg", "png"):
        ext = "png"
    name = dest.with_suffix("." + ("jpg" if ext == "jpeg" else ext))
    if info["ext"] in ("jpeg", "jpg", "png"):
        name.write_bytes(info["image"])
    else:
        fitz.Pixmap(doc, xref).save(name)
    return name.name


def build(tn):
    T = f"{tn:02d}"
    slug = f"toeic-ets-2027-{T}"
    out = OUT / slug
    media = out / "media"
    if out.exists():
        shutil.rmtree(out)
    media.mkdir(parents=True)
    L = SRC / "Listening đề thi + sách giải"
    R = SRC / "Reading đề thi + sách giải"
    audio_dir = SRC / "Listening pdf nghe điền từ + nghe chép + audio cut" / "1. Audio từng câu" / "1. Audio từng câu" / f"t{tn}"

    questions, passages = [], {}
    for side, (first, last) in (("Listening", (1, 100)), ("Reading", (101, 200))):
        base = L if side == "Listening" else R
        bdoc, blines, bq, boxes, headers, images = parse_book(base / "De thi" / f"TOEIC 2027 - Test {T} - {side} - De thi.pdf", first, last)
        key, cards, kgroups = parse_key(base / "Dap an" / f"TOEIC 2027 - Test {T} - {side} - Dap an.pdf", first, last)

        # --- passages / groups
        gkey = {}
        if side == "Listening":
            for g in kgroups:
                a, b = g["range"]
                k = f"L{a}"
                part = PART_OF(a)
                pairs = bilingual(g, two_col=True)
                af = audio_dir / f"{a}-{b}.mp3"
                if not af.exists():
                    warn(f"{slug}: missing audio {af.name}")
                else:
                    shutil.copy(af, media / f"a_{a}.mp3")
                passages[k] = {"part": part, "format": fmt_of(g["title"], part), "title": f"Questions {a}-{b}", "images": [],
                               "audio": f"a_{a}.mp3" if af.exists() else None, "transcript": "\n".join(e for e, _ in pairs if e)}
                for n in range(a, b + 1):
                    gkey[n] = (k, pairs)
            # P3/P4 graphics: image above the first question of a group, same column
            p1imgs = []
            for pn, r, xref in images:
                below = [q for q in bq.values() if q["page"] == pn and q["y"] > r.y1 - 2 and abs((q["x"] < 297) - (r.x0 < 297)) == 0]
                if bq.get(32) and (pn, r.y0) < (bq[32]["page"], bq[32]["y"]) and pn > 1:
                    p1imgs.append((pn, r.y0, r.x0, xref))
                    continue
                if pn <= 1:
                    continue
                if not below:
                    warn(f"{slug}: graphic on page {pn+1} not placed")
                    continue
                q = min(below, key=lambda q: q["y"])
                k = gkey.get(q["n"], (None,))[0]
                if k:
                    passages[k]["images"].append(save_image(bdoc, xref, media / f"g_{q['n']}_{len(passages[k]['images'])}"))
            p1imgs.sort()
            if len(p1imgs) != 6:
                warn(f"{slug}: {len(p1imgs)} Part 1 photos")
            p1names = {i + 1: save_image(bdoc, x[3], media / f"p1_{i+1}") for i, x in enumerate(p1imgs[:6])}
        else:
            hdr_sorted = sorted(headers, key=lambda h: (h.page, h.y))
            for g in kgroups:
                a, b = g["range"]
                k = f"R{a}"
                part = PART_OF(a)
                h = next((h for h in hdr_sorted if h.text.startswith(f"Questions {a}")), None)
                if not h:
                    warn(f"{slug}: no header for {a}-{b} in book")
                    continue
                nxt = next((x for x in hdr_sorted if (x.page, x.y) > (h.page, h.y)), None)
                mine = [bx for bx in boxes if (bx[0], bx[1].y0) > (h.page, h.y) and (nxt is None or (bx[0], bx[1].y0) < (nxt.page, nxt.y))]
                mine = sorted(mine, key=lambda bx: (bx[0], bx[1].y0))
                if a < 176:  # single-passage group: boxes on one page are parts of one document, crop them as one
                    merged = {}
                    for pn, r in mine:
                        merged[pn] = merged[pn] | r if pn in merged else fitz.Rect(r)
                    mine = sorted(merged.items())
                imgs = []
                for i, (pn, r) in enumerate(mine):
                    name = f"r_{a}_{i}.png"
                    bdoc[pn].get_pixmap(dpi=170, clip=fitz.Rect(r.x0 - 4, r.y0 - 4, r.x1 + 4, r.y1 + 4)).save(media / name)
                    imgs.append(name)
                if not imgs:
                    warn(f"{slug}: no passage box for {a}-{b}")
                title = re.sub(r"\s+", " ", g["title"]).strip()
                passages[k] = {"part": part, "format": fmt_of(title, part), "title": title, "images": imgs}
                pairs = bilingual(g, two_col=False)
                for n in range(a, b + 1):
                    gkey[n] = (k, pairs)

        # --- questions
        for n in range(first, last + 1):
            part = PART_OF(n)
            card = cards.get(n)
            if not card:
                warn(f"{slug} #{n}: no answer card")
                continue
            pen, pvi, opts = option_parts(card["head"], n)
            nopt = 3 if part == "PART2" else 4
            if len(opts) != nopt:
                warn(f"{slug} #{n}: card has {len(opts)} options")
            greens = [o["label"] for o in opts if o["green"]]
            correct = key.get(n)
            if greens and greens != [correct]:
                warn(f"{slug} #{n}: green {greens} vs key {correct}")
            # canonical prompt/options from the test book for P3-P7, from the card for P1/P2
            book = bq.get(n)
            if part in ("PART1", "PART2"):
                options = [" ".join(o["en"]) for o in opts]
                prompt = ""
            else:
                if not book or len(book["options"]) != nopt:
                    warn(f"{slug} #{n}: book has {len(book['options']) if book else 0} options")
                    options = [split_inline_meaning(" ".join(o["en"]))[0] for o in opts]
                else:
                    options = [clean(o[1]) for o in book["options"]]
                prompt = prompt_text(book) if book and book["prompt"] else (pen if part in ("PART3", "PART4", "PART7") else "")
                if part == "PART6":
                    prompt = f"Chọn đáp án phù hợp nhất cho chỗ trống số {n} trong đoạn văn."
                if part == "PART5" and "-------" not in prompt:
                    warn(f"{slug} #{n}: P5 prompt without blank: {prompt[:60]}")
            options = [re.sub(r"\s+([.,;:?!])", r"\1", o) for o in options]

            # explanation markup
            ex = [f"Đáp án đúng: {correct}", ""]
            if pen and part not in ("PART1",):
                qen = pen if part != "PART5" else pen
                ex += ["## Câu hỏi", qen] + ([f"> {pvi}"] if pvi else []) + [""]
            ex.append("## Lựa chọn")
            for o in opts:
                en = " ".join(o["en"])
                vi = " ".join(o["vi"])
                if not vi and part in ("PART5", "PART6"):
                    en, vi = split_inline_meaning(en)
                ex.append(f"({o['label']}) {en}")
                if vi:
                    ex.append(f"> {vi}")
            body = expl_text(card["expl"])
            if body:
                ex += ["", "## Giải thích"] + body
            # group vocab tables sit after the group's last card: show them on every question of the group
            g = card["group"]
            rows = [r for m in range(g["range"][0], g["range"][1] + 1) if m in cards for r in cards[m]["vocab"]] if g else card["vocab"]
            if rows:
                ex += ["", "## Từ vựng"]
                for row in rows:
                    ex += vocab_markup(row)
            if n in gkey and gkey[n][1]:
                ex += ["", "## Bài nghe" if side == "Listening" else "## Bài đọc"]
                for e, v in gkey[n][1]:
                    ex.append(e)
                    if v:
                        ex.append(f"> {v}")
            q = {"n": n, "part": part, "prompt": prompt, "options": options, "correct": correct, "explanation": "\n".join(ex).strip()}
            if part == "PART1":
                q["image"] = p1names.get(n)
                q["transcript"] = "\n".join(f"({l}) {o}" for l, o in zip("ABCD", options))
            if part == "PART2":
                q["transcript"] = (pen + "\n" if pen else "") + "\n".join(f"({l}) {o}" for l, o in zip("ABC", options))
            if part in ("PART1", "PART2"):
                af = audio_dir / f"{n}.mp3"
                if af.exists():
                    shutil.copy(af, media / f"a_{n}.mp3")
                    q["audio"] = f"a_{n}.mp3"
                else:
                    warn(f"{slug}: missing audio {n}.mp3")
            if n in gkey:
                q["passage"] = gkey[n][0]
            questions.append(q)

    bundle = {"slug": slug, "title": f"Toeic Mastery Tếst 27 - Test {T}", "description": "", "questions": questions, "passages": passages}
    (out / "test.json").write_text(json.dumps(bundle, ensure_ascii=False, indent=1), encoding="utf8")
    print(f"{slug}: {len(questions)} questions, {len(passages)} passages, {len(list(media.iterdir()))} media files")


for tn in ONLY:
    build(tn)
print(f"\n{len(ISSUES)} issues")

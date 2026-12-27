import json, sys, re
from pathlib import Path
from collections import Counter
bad = 0
for d in sorted(Path(sys.argv[1]).iterdir()):
    b = json.loads((d / "test.json").read_text(encoding="utf8"))
    media = {f.name for f in (d / "media").iterdir()}
    c = Counter()
    for q in b["questions"]:
        e = q["explanation"]; p = q["part"]
        for f in ("image", "audio"):
            if q.get(f) and q[f] not in media: print(d.name, q["n"], "missing media", q[f]); bad += 1
        if p == "PART1" and not q.get("image"): print(d.name, q["n"], "no photo"); bad += 1
        if p in ("PART1", "PART2") and not q.get("audio"): print(d.name, q["n"], "no audio"); bad += 1
        if any(len(o) > 160 or not o.strip() for o in q["options"]): print(d.name, q["n"], "odd option", q["options"]); bad += 1
        if not e.startswith(f"Đáp án đúng: {q['correct']}"): print(d.name, q["n"], "bad head"); bad += 1
        if "## Giải thích" not in e: c["no_expl_" + p] += 1
        if "## Từ vựng" not in e: c["no_vocab_" + p] += 1
        if p not in ("PART1", "PART6") and "## Câu hỏi" not in e: c["no_q_" + p] += 1
        if re.search(r"^- [^|]+\|\s*\|\s*\|\s*$", e, re.M): c["empty_vocab_row"] += 1
        if e.count("\n(") < (3 if p == "PART2" else 4) - 1: c["few_opts_in_expl"] += 1
        if p in ("PART5",) and "-------" not in q["prompt"]: c["p5_noblank"] += 1
        if p in ("PART3","PART4","PART7") and len(q["prompt"]) < 10: c["short_prompt"] += 1
    for k, v in b["passages"].items():
        for f in v["images"] + ([v["audio"]] if v.get("audio") else []):
            if f not in media: print(d.name, k, "missing", f); bad += 1
        if v["part"] in ("PART3", "PART4") and (not v.get("audio") or len(v.get("transcript") or "") < 100): print(d.name, k, "audio/transcript"); bad += 1
        if v["part"] in ("PART6", "PART7") and not v["images"]: print(d.name, k, "no images"); bad += 1
    gfx = sum(len(v["images"]) for v in b["passages"].values() if v["part"] in ("PART3", "PART4"))
    print(d.name, "graphics", gfx, dict(c))
print("hard errors:", bad)

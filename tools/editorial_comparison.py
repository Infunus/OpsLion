"""Build controlled fixtures on the same native engine and prepare anonymous reading sheets."""

import argparse
from hashlib import sha256
from html import escape
from pathlib import Path
import random
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "skills/xiumi-native-layout/scripts"))
sys.path.insert(0, str(ROOT / "material-library"))
import library as legacy
from opslion_native import Document, Library, from_packet
from opslion_native.model import read, walk
from opslion_native.packet import verify_slots
from opslion_native.preview import render
from opslion_native.project import write
from opslion_native.text import visible


def build(case, mode, lib):
    parts = case["parts"]
    blocks = [{"id": str(i), "kind": "text", "text": s, "runs": [{"text": s}]} for i, s in enumerate(parts)]
    source = {"blocks": blocks}
    if mode == "A":
        form = {"title": case["title"], "blocks": [{"material": "T362", "fields": {"t1": s}} for s in parts]}
        doc = from_packet(legacy.compose(lib.path, lib.rows, form, lib.path, preserve_wire=False))
        doc.source = source
        for index, n in enumerate(doc.find(kind="text")):
            doc.text(n, source=str(index), role="heading" if index in (0, 3) else "body")
        return doc
    doc = Document(article={"title": case["title"]}, page_style=lib.page_style("T362"), source=source)
    # B uses a declarative list of groups; C may place independent native parts inside other parents.
    groups = [[0, 1, 2], [3, 4, 5]]
    if mode == "C" and case["arrangement"] == "shared":
        groups = [list(range(6))]
    for group in groups:
        framed = mode == "B" or case["arrangement"] != "plain"
        if framed:
            shell = lib.instantiate(doc, "T362")
            doc.append(shell)
            host = shell.at(["col1"])
            original = host.at(["items", 0])
        for i in group:
            if framed:
                row = doc.clone(original)
                doc.append(row, host)
            else:
                row = lib.instantiate(doc, "C06", 13)
                doc.append(row)
            cell = row.find(kind="text").one()
            doc.text(cell, source=str(i), role="heading" if i in (0, 3) else "body")
            if i in (0, 3):
                doc.style(cell, "style", fontWeight="bold")
            if mode == "C":
                doc.style(cell, "paragraph", **{"text-align": "left", "text-indent": "0"})
                doc.style(row, "comp.style", marginTop="12px" if i in (0, 3) else "2px", marginBottom="3px")
        if framed:
            doc.remove(original)
    return doc


def write_review(out, cases, ledger):
    sections = []
    for case_no, case in enumerate(cases, 1):
        figures = []
        for variant in ("甲", "乙", "丙"):
            target = out / f"{case_no:02}-{variant}" / "full-375.png"
            if not target.is_file():
                raise ValueError("缺少对照图 " + str(target))
            figures.append(
                f'<figure><figcaption>{variant}</figcaption><img width="375" loading="lazy" '
                f'src="{target.parent.name}/{target.name}" alt="{escape(case["title"], quote=True)} · {variant}"></figure>'
            )
        sections.append(
            f'<section data-case="{case_no}"><h2>{escape(case["title"])}</h2><p>{escape(case["task"])}</p>'
            '<div class="options">' + "".join(figures) + "</div>"
            '<label>从画面找到的答案与位置<textarea name="reading"></textarea></label>'
            "<label>事实、错码、遮挡或不可编辑问题（注明甲乙丙，可留空）"
            '<textarea name="objectiveProblems"></textarea></label>'
            '<label>哪份更容易完成读者任务 <select name="preference"><option value="">未比较</option>'
            "<option>甲</option><option>乙</option><option>丙</option><option>并列或各有优劣</option></select></label>"
            '<label>比较了哪两份或哪三份，具体差别在哪里<textarea name="reason"></textarea></label>'
            '<label>需要改哪份、哪一处，实际改了什么<textarea name="changes"></textarea></label>'
            '<label>实际返工用时（分钟） <input type="number" name="revisionMinutes" min="0" step="any"></label></section>'
        )
    edition = sha256(
        "|".join(f"{r['case']}:{r['variant']}:{r['revision']}" for r in ledger).encode()
    ).hexdigest()
    template = Path(__file__).with_name("editorial_review.html").read_text("utf-8")
    write(
        out / "匿名读图.html",
        template.replace("<!--CASES-->", "\n".join(sections)).replace("__EDITION__", edition).encode(),
    )
    return edition


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--library")
    parser.add_argument("--review-only", action="store_true", help="使用已有画面和运行记录重新生成匿名评阅页")
    parser.add_argument("--out", required=True)
    parser.add_argument("--cases", default=ROOT / "tests/editorial_cases.json")
    parser.add_argument("--seed", default=321, type=int)
    args = parser.parse_args()
    out = Path(args.out)
    cases = read(args.cases)
    if args.review_only:
        record_file = out / "实验记录.json"
        record = read(record_file)
        record["edition"] = write_review(out, cases, record["results"])
        write(record_file, record)
        return
    if not args.library:
        parser.error("生成对照稿需要 --library")
    lib = Library(args.library)
    rng = random.Random(args.seed)
    out.mkdir(parents=True, exist_ok=True)
    ledger = []
    for case_no, case in enumerate(cases, 1):
        modes = ["A", "B", "C"]
        rng.shuffle(modes)
        for variant, mode in zip(("甲", "乙", "丙"), modes):
            started = time.monotonic()
            doc = build(case, mode, lib)
            snap = doc.freeze()
            check = snap.check()
            if not check["ok"]:
                raise ValueError(check["errors"])
            packet = snap.export()
            verify_slots(packet["nativeLayout"]["blueprint"])
            actual = [
                visible(c.get("text", "")) for _, c in walk(snap.native()["roots"]) if c.get("type") == "text"
            ]
            if actual != case["parts"]:
                raise ValueError("样本正文或顺序发生变化")
            target = out / f"{case_no:02}-{variant}"
            target.mkdir(exist_ok=True)
            render(snap, target, [375])
            write(target / "article.xiumi.json", packet)
            ledger.append(
                {
                    "case": case_no,
                    "genre": case["genre"],
                    "variant": variant,
                    "condition": mode,
                    "revision": snap.revision,
                    "buildAndRenderSeconds": round(time.monotonic() - started, 3),
                    "modules": len(doc.roots),
                    "sourceOccurrences": len(actual),
                    "objectiveErrors": check["errors"],
                    "humanRevisionMinutes": None,
                    "modelTokens": None,
                }
            )
    edition = write_review(out, cases, ledger)
    write(
        out / "实验记录.json",
        {
            "method": "受控工程样例，同一批中文材料与工具；计时为本机组稿、编译和单宽预览。人工反馈和模型预算留作独立测量。",
            "cases": len(cases),
            "edition": edition,
            "results": ledger,
        },
    )
    print(len(ledger), "variants")


if __name__ == "__main__":
    main()

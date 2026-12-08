"""Recompile every indexed material and replay a legacy form with semantic comparisons."""

import argparse
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "skills/xiumi-native-layout/scripts"))
sys.path.insert(0, str(ROOT / "material-library"))
import library as old
from opslion_native import Library, from_packet
from opslion_native.model import read, walk
from opslion_native.packet import effective, verify_slots
from opslion_native.project import write


def normalized(roots):
    for _, node in walk(roots):
        node.pop("_$uuid", None)
    return roots


def compare(a, b):
    original = a["nativeLayout"]
    after = b["nativeLayout"]
    assert a.get("article", {}) == b.get("article", {})
    assert original["blueprint"]["pageStyle"] == after["blueprint"]["pageStyle"]
    lhs = effective(original, original["sequence"])
    rhs = effective(after, after["sequence"])
    if normalized(lhs) != normalized(rhs):
        raise ValueError("有效原生树出现差异")
    verify_slots(after["blueprint"])
    return len(rhs)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--library", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--form")
    p.add_argument("--baseline")
    args = p.parse_args()
    lib = Library(args.library)
    items = []
    for key, row in lib.rows.items():
        src = read(lib.path / row["file"])
        verify_slots(src["nativeLayout"]["blueprint"])
        doc = from_packet(src, origin=key)
        from opslion_native.packet import compile_snapshot

        rebuilt = compile_snapshot(doc.freeze(), title=src.get("title"))
        count = compare(src, rebuilt)
        items.append({"id": key, "instances": count, "role": row["role"]})
    report = {"items": len(items), "instances": sum(r["instances"] for r in items), "materials": items}
    if args.form and args.baseline:
        form = Path(args.form)
        packet = old.compose(lib.path, lib.rows, read(form), form.parent, preserve_wire=False)
        report["legacyReplay"] = {
            "instances": compare(read(args.baseline), packet),
            "title": packet["title"],
            "slots": len(packet["nativeLayout"]["blueprint"]["slots"]),
            "equal": "有效原生树、图像、页面样式、元信息和顺序",
        }
    write(args.out, report)
    print(report["items"], report["instances"], report.get("legacyReplay", ""))


if __name__ == "__main__":
    main()

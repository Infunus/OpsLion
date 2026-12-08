"""Exercise real recurring templates through the template CLI and compare their exact v4 layouts."""

import argparse
from copy import deepcopy
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "skills/xiumi-native-layout/scripts"
sys.path.insert(0, str(SCRIPTS))
from native_packet import draft_plan
from opslion_native.model import read
from opslion_native.project import write


def fingerprint(layout):
    data = json.dumps(layout, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
    return hashlib.sha256(data).hexdigest()


def plans(packet):
    start = draft_plan(packet)
    yield "roundtrip", start
    second = deepcopy(start)
    bp = packet["nativeLayout"]["blueprint"]
    targets = {}
    for i, item in enumerate(second["sequence"]):
        for slot in bp["slots"]:
            if slot["module"] != item["source"] or slot["kind"] in targets:
                continue
            targets[slot["kind"]] = (i, slot["id"])
    if "text" in targets:
        i, slot = targets["text"]
        second["sequence"][i]["edits"][slot] = "本期报名安排"
    if "image" in targets:
        i, slot = targets["image"]
        second["sequence"][i]["edits"][slot] = "https://example.org/opslion-template-replacement.png"
    yield "replace", second
    repeated = deepcopy(second)
    i, slot = targets.get("text", targets.get("image"))
    duplicate = deepcopy(repeated["sequence"][i])
    duplicate["id"] = "opslion-template-copy"
    if "text" in targets:
        duplicate["edits"][slot] = "下一场安排"
    repeated["sequence"].insert(0, duplicate)
    if len(repeated["sequence"]) > 2:
        repeated["sequence"][1], repeated["sequence"][2] = repeated["sequence"][2], repeated["sequence"][1]
    yield "reuse", repeated


def exercise(library, work, reference_script=None, expected=None):
    if reference_script:
        spec = (reference_script.parents[1] / "SKILL.md").read_text("utf-8-sig")
        version = re.search(r'^  version: "([^"]+)"$', spec, re.M)[1]
        reference = "xiumi-native-layout " + version
    else:
        reference = read(expected)["reference"]
    trials = []
    env = {**os.environ, "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"}
    env.pop("PYTHONPATH", None)

    def build(script, template, plan):
        dest = work / "built.xiumi.json"
        args = [
            sys.executable,
            "-B",
            str(script),
            "build",
            "--template",
            str(template),
            "--plan",
            str(plan),
            "--out",
            str(dest),
        ]
        result = subprocess.run(args, cwd=work, env=env, capture_output=True, encoding="utf-8")
        if result.returncode:
            raise ValueError(f"{template.stem}: {result.stderr or result.stdout}")
        return read(dest)

    for row in read(library / "index.json"):
        if not row.get("column") or "-" in row["id"]:
            continue
        template = library / row["file"]
        packet = read(template)
        results = {}
        for kind, plan in plans(packet):
            plan_file = work / "workplan.json"
            write(plan_file, plan)
            built = build(SCRIPTS / "native_packet.py", template, plan_file)
            layout = built["nativeLayout"]
            if kind == "roundtrip" and built != packet:
                raise ValueError(f"{row['id']} 未编辑的原稿发生变化")
            if (
                layout["blueprint"] != packet["nativeLayout"]["blueprint"]
                or layout["sequence"] != plan["sequence"]
            ):
                raise ValueError(f"{row['id']} {kind} 蓝图、字段或实例不一致")
            if reference_script:
                old = build(reference_script, template, plan_file)
                if old["nativeLayout"] != layout:
                    raise ValueError(f"{row['id']} {kind} 与 {reference} 的原生排版不符")
            results[kind] = fingerprint(layout)
        trials.append(
            {
                "material": row["id"],
                "column": row["column"],
                "instances": len(packet["nativeLayout"]["sequence"]),
                "nativeLayoutHashes": results,
            }
        )
    if not trials:
        raise ValueError("没有找到栏目整稿模板")
    if expected and trials != read(expected)["templates"]:
        raise ValueError("一个或多个模板的原生蓝图、样式、字段或实例与已发布基线不符")
    return {
        "reference": reference,
        "templates": trials,
        "items": len(trials),
        "cases": 3 * len(trials),
        "instances": sum(r["instances"] for r in trials),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--library", required=True, type=Path)
    compare = parser.add_mutually_exclusive_group(required=True)
    compare.add_argument("--reference-script", type=Path, help="历史发布 Skill 中的 native_packet.py")
    compare.add_argument("--expected", type=Path, help="由历史版实测生成的基线 JSON")
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    with TemporaryDirectory(prefix="opslion-template-") as scratch:
        report = exercise(
            args.library.resolve(),
            Path(scratch),
            args.reference_script.resolve() if args.reference_script else None,
            args.expected,
        )
    if args.out:
        write(args.out, report)
    print(
        f"{report['items']} templates, {report['instances']} original instances, {report['cases']} layout comparisons passed"
    )

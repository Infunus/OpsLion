"""Check that a complete OpsLion release can be moved and the example workspaces reproduced."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile


def read(path):
    return json.loads(path.read_text("utf-8"))


def verify(archive, scratch):
    root = scratch / "release"
    with ZipFile(archive) as bundle:
        damaged = bundle.testzip()
        if damaged:
            raise ValueError("压缩包文件损坏 " + damaged)
        bundle.extractall(root)
    env = dict(
        os.environ,
        PYTHONPATH=str(root / "skills/xiumi-native-layout/scripts"),
        PYTHONUTF8="1",
        PYTHONDONTWRITEBYTECODE="1",
    )

    def python(*args):
        return subprocess.run(
            [sys.executable, "-B", *map(str, args)],
            cwd=root,
            env=env,
            capture_output=True,
            encoding="utf-8",
            check=True,
        ).stdout

    examples = []
    for path in sorted((root / "案例").glob("*/project.json")):
        work = path.parent
        config = read(path)
        rel = Path(config["library"])
        if rel.is_absolute() or (work / rel).resolve() != root / "material-library":
            raise ValueError("案例的素材库需要指向随包目录 " + work.name)
        revision = config["revision"]
        tree = work / "revisions" / revision / "document.native.json"
        native = read(tree)
        python("-m", "opslion_native", "check", "--project", path, "--final")
        out = scratch / (work.name + ".xiumi.json")
        python("-m", "opslion_native", "export", "--project", path, "--out", out)
        if out.read_bytes() != (work / "article.xiumi.json").read_bytes():
            raise ValueError("正式导出与随包文件不一致 " + work.name)
        for _ in range(2):
            rebuilt = json.loads(python("-m", "opslion_native", "run", "--project", path))["revision"]
            if read(work / "revisions" / rebuilt / "document.native.json") != native:
                raise ValueError("从组稿脚本重建后内容或结构变化 " + work.name)
            check = json.loads(python("-m", "opslion_native", "check", "--project", path))
            if not check["ok"]:
                raise ValueError(str(check["errors"]))
        packet = read(out)
        examples.append(
            {
                "example": work.name,
                "revision": revision,
                "roots": len(native["roots"]),
                "slots": len(packet["nativeLayout"]["blueprint"]["slots"]),
                "shippedExportByteEqual": True,
                "twoRebuildsEqualToFrozenNative": True,
                "articleSha256": hashlib.sha256(out.read_bytes()).hexdigest(),
            }
        )
    if not examples:
        raise ValueError("压缩包内没有可复验的工作区")
    replay = scratch / "replay.json"
    legacy = root / "案例/旧版对照"
    python(
        "tools/check_materials.py",
        "--library",
        "material-library",
        "--form",
        legacy / "组稿单.json",
        "--baseline",
        legacy / "八院系联合计概辅导.xiumi.json",
        "--out",
        replay,
    )
    record = read(replay)
    if record != read(root / "验收/素材回放.json"):
        raise ValueError("素材回放结果与随包证据不一致")
    template_report = scratch / "templates.json"
    python(
        "tools/check_templates.py",
        "--library",
        "material-library",
        "--expected",
        root / "验收/已有模板基线.json",
        "--out",
        template_report,
    )
    templates = read(template_report)
    return {
        "verified": True,
        "templateReplay": {
            "templates": templates["items"],
            "originalInstances": templates["instances"],
            "scenarios": templates["cases"],
        },
        "checks": examples,
        "libraryReplay": {
            "items": record["items"],
            "instances": record["instances"],
            "historicalPlanRoots": record["legacyReplay"]["instances"],
        },
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    with TemporaryDirectory(prefix="opslion-transfer-") as tmp:
        try:
            report = verify(args.archive, Path(tmp))
        except subprocess.CalledProcessError as exc:
            sys.exit(exc.stderr or exc.stdout)
    result = json.dumps(report, ensure_ascii=False, indent=2)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(result + "\n", encoding="utf-8")
    print(result)

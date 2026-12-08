"""Package the native skill, extension and material library and the verified transferable workspace."""

import argparse
import hashlib
from pathlib import Path
import os
import shutil
import subprocess
from tempfile import NamedTemporaryFile
from zipfile import ZipFile, ZIP_DEFLATED
import json
import re

ROOT = Path(__file__).resolve().parents[1]
SKILL = ROOT / "skills/xiumi-native-layout"
IGNORED = ("__pycache__", "*.pyc", "*.pyo", ".pytest_cache", ".workspace.lock")
ignore = shutil.ignore_patterns(*IGNORED)


def skill_version(folder):
    header = (folder / "SKILL.md").read_text("utf-8").split("---", 2)[1]
    return re.search(r'^  version: "([\d.]+)"$', header, re.M)[1]


def copy_file(source, dest):
    if Path(source).resolve() != Path(dest).resolve():
        shutil.copy2(source, dest)


def copy_tree(source, dest):
    if Path(source).resolve() != Path(dest).resolve():
        shutil.copytree(source, dest, dirs_exist_ok=True, ignore=ignore)


def copy_column_skill(source, target):
    """Ship the fixed-column workflow exactly as published, excluding local newsroom files."""
    if not source.is_dir() or source.resolve() == target.resolve():
        return
    if (ROOT / ".git").exists():
        listed = subprocess.check_output(
            ["git", "-C", str(ROOT), "ls-files", "-z", "--", source.relative_to(ROOT).as_posix()]
        )
        files = [ROOT / name for name in listed.decode("utf-8").split("\0") if name]
        for f in files:
            dest = target / f.relative_to(source)
            dest.parent.mkdir(parents=True, exist_ok=True)
            copy_file(f, dest)
    else:
        shutil.copytree(
            source,
            target,
            dirs_exist_ok=True,
            ignore=shutil.ignore_patterns(*IGNORED, "creator-profile.json", "weekly-content.json"),
        )


def zip_tree(source, target, prefix="", filtered=False):
    target = Path(target)
    target.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=target.parent, delete=False) as f:
        stage = Path(f.name)
    try:
        with ZipFile(stage, "w", ZIP_DEFLATED, compresslevel=6) as z:
            for file in sorted(source.rglob("*")):
                rel = file.relative_to(source)
                if (
                    not file.is_file()
                    or "__pycache__" in rel.parts
                    or file.name in (".workspace.lock", ".DS_Store")
                    or file.suffix in (".pyc", ".pyo")
                ):
                    continue
                if filtered and "revisions" in rel.parts:
                    i = rel.parts.index("revisions")
                    project = source.joinpath(*rel.parts[:i], "project.json")
                    config = json.loads(project.read_text("utf8"))
                    if rel.parts[i + 1] not in (config["revision"], config["baseline"]):
                        continue
                z.write(file, prefix + rel.as_posix())
        with ZipFile(stage) as z:
            if z.testzip():
                raise ValueError("ZIP 内容校验失败")
        os.replace(stage, target)
    finally:
        stage.unlink(missing_ok=True)
    return {
        "file": target.name,
        "bytes": target.stat().st_size,
        "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--library", required=True, type=Path)
    p.add_argument("--distribution", required=True, type=Path)
    p.add_argument("--output", required=True, type=Path)
    opts = p.parse_args()
    lib = opts.library.resolve()
    dist = opts.distribution.resolve()
    out = opts.output.resolve()
    if out == dist or dist in out.parents:
        raise ValueError("将发布 ZIP 输出到工作区以外的目录，避免包含自身")
    if not (lib / "index.json").is_file() or not (dist / "案例").is_dir():
        raise ValueError("需要已采集的素材库和完成验证的示例工作区")
    for name in ("library.py", "AI.md"):
        copy_file(ROOT / "material-library" / name, lib / name)
    copy_file(SKILL / "requirements.txt", lib / "requirements.txt")
    copy_tree(SKILL / "scripts/opslion_native", lib / "opslion_native")
    for name in ("materials.py", "xiumi_dom.py", "native_packet.py"):
        copy_file(SKILL / "scripts" / name, lib / name)
    if lib != dist / "material-library":
        copy_tree(lib, dist / "material-library")
    copy_tree(SKILL, dist / "skills/xiumi-native-layout")
    copy_column_skill(ROOT / "skills/opslion-hello-week", dist / "skills/opslion-hello-week")
    svg = ROOT / "skills/opslion-native-svg"
    if svg.is_dir():
        copy_tree(svg, dist / "skills/opslion-native-svg")
    copy_tree(ROOT / "plugin", dist / "plugin")
    copy_tree(ROOT / "tests", dist / "tests")
    dest = dist / "tools"
    dest.mkdir(exist_ok=True)
    for name in (
        "sync_runtime.py",
        "verify_studio.mjs",
        "calibrate_preview.py",
        "check_materials.py",
        "check_templates.py",
        "editorial_comparison.py",
        "editorial_review.html",
        "verify_native_release.py",
        "build_native_release.py",
    ):
        if (ROOT / "tools" / name).resolve() != (dest / name).resolve():
            copy_file(ROOT / "tools" / name, dest / name)
    for f in (ROOT / "material-library").iterdir():
        if (
            f.is_file()
            and f.suffix in (".md", ".py", ".mjs", ".json")
            and f.name not in ("library.py", "AI.md", "index.json")
        ):
            if f.resolve() != (dist / "material-library" / f.name).resolve():
                copy_file(f, dist / "material-library" / f.name)
    copy_file(ROOT / "LICENSE", dist / "LICENSE")
    copy_file(ROOT / "AGENTS.md", dist / "AGENTS.md")
    guide = ROOT / "docs/native-workflow.md"
    if guide.is_file():
        copy_file(guide, dist / "从这里开始.md")
    checks = dist / "验收"
    checks.mkdir(exist_ok=True)
    version = skill_version(SKILL)
    packs = [
        zip_tree(ROOT / "plugin", out / "plugin.zip"),
        zip_tree(lib, out / "OpsLion素材库.zip"),
        zip_tree(SKILL, ROOT / f"skills/Xiumi_Native_Layout_Skill_v{version}.zip", "xiumi-native-layout/"),
    ]
    if svg.is_dir():
        packs.append(
            zip_tree(
                svg,
                ROOT / f"skills/OpsLion_Native_SVG_Skill_v{skill_version(svg)}.zip",
                "opslion-native-svg/",
            )
        )
    print(json.dumps(packs, ensure_ascii=False, indent=2))
    print(
        json.dumps(
            zip_tree(dist, out / f"OpsLion_vNext_{version}_完整流程.zip", filtered=True), ensure_ascii=False
        )
    )


if __name__ == "__main__":
    main()

"""Command-line entry for an editable, reproducible Xiumi project."""

import argparse
from hashlib import sha256
import json
import sys

from .model import Document, read
from .packet import Library
from .preview import locate, render, view_files
from .project import Project, ingest_files, source_values, write


def final_report(project, snapshot, final):
    report = snapshot.check()
    if not final:
        return report
    if source_values(project.source()) != source_values(snapshot.meta()["source"]):
        report["errors"].append({"code": "source-version", "message": "原稿已变化，请重新建立来源并审阅当版"})
    review = project.root / "review.json"
    manifest = project.root / "preview/manifest.json"
    if project.config.get("reviewRequired", True):

        def error(msg):
            report["errors"].append({"code": "review", "message": msg})

        data = read(manifest) if manifest.is_file() else {}
        if data.get("revision") != snapshot.revision or not data.get("views"):
            error("工作区缺少当前版本的预览")
        else:
            try:
                hashes = data["files"]
                if not view_files(data["views"]) <= hashes.keys() or any(
                    not (manifest.parent / name).is_file()
                    or sha256((manifest.parent / name).read_bytes()).hexdigest() != hashval
                    for name, hashval in hashes.items()
                ):
                    error("预览文件与冻结证据不符，请重新生成")
            except (TypeError, KeyError, AttributeError):
                error("预览清单缺少画面、节点或资源记录")
        if not review.is_file():
            error("工作区缺少根据画面填写的 review.json")
        else:
            r = read(review)
            if r.get("revision") != snapshot.revision or not str(r.get("reading") or "").strip():
                error("审稿版本失效或缺少读图结果")
            for item in r.get("findings", []):
                status = item.get("status")
                if status not in ("resolved", "retained"):
                    error("审稿意见仍待核对 " + item.get("id", ""))
                if status == "retained" and not str(item.get("decision") or "").strip():
                    error("保留意见需要依据")
                evidence = item.get("evidence")
                if isinstance(evidence, dict):
                    if evidence.get("revision") != snapshot.revision:
                        error("审稿画面与当前版本不符")
                    evidence = evidence.get("image")
                if status == "resolved" and (
                    item.get("verifiedRevision") != snapshot.revision or not evidence
                ):
                    error("已解决的意见需附当前版本的复核画面 " + item.get("id", ""))
                if evidence:
                    file = (project.root / evidence).resolve()
                    if not file.is_relative_to(project.root) or not file.is_file():
                        error("工作区找不到审稿证据 " + str(evidence))
    report["ok"] = not report["errors"]
    return report


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="op", required=True)
    a = sub.add_parser("ingest")
    a.add_argument("--materials", nargs="+", required=True)
    a.add_argument("--out", required=True)
    a = sub.add_parser("init")
    a.add_argument("--work", required=True)
    a.add_argument("--library")
    a.add_argument("--brand", default="auto", help="新稿默认大信科；续改基线默认沿用原有图文信息")
    a.add_argument("--baseline")
    layout = a.add_mutually_exclusive_group()
    layout.add_argument(
        "--preserve-structure",
        dest="preserve_structure",
        action="store_true",
        help="锁定基线模板的结构与样式（提供 --baseline 时默认）",
    )
    layout.add_argument(
        "--reflow", dest="preserve_structure", action="store_false", help="按用户要求重组已提供的基线"
    )
    svg = a.add_mutually_exclusive_group()
    svg.add_argument("--allow-svg", dest="allow_svg", action="store_true", help="用户明确要求制作或修改 SVG")
    svg.add_argument(
        "--no-svg", dest="allow_svg", action="store_false", help="成稿完全排除 SVG，含模板自带的 SVG"
    )
    a.set_defaults(preserve_structure=None, allow_svg=None)
    a = sub.add_parser("inspect")
    a.add_argument("--library", required=True)
    a.add_argument("--material", required=True)
    a.add_argument("--occurrence", type=int, default=1)
    a.add_argument("--tree", action="store_true")
    a.add_argument("--styles", action="store_true")
    a = sub.add_parser("locate")
    for key in ("x", "y", "width"):
        a.add_argument("--" + key, type=int, required=True)
    a.add_argument("--preview", required=True)
    for op in ("run", "patch", "preview", "check", "export"):
        a = sub.add_parser(op)
        a.add_argument("--project", required=True)
        if op in ("run", "patch"):
            a.add_argument("script", nargs="?" if op == "run" else None)
        if op == "patch":
            a.add_argument("--base", required=True)
            a.add_argument("--node", action="append", default=[])
        if op in ("preview", "check"):
            a.add_argument("--draft", action="store_true")
        if op == "preview":
            a.add_argument("--widths", default="320,375,414")
        if op == "check":
            a.add_argument("--final", action="store_true")
        if op in ("preview", "check", "export"):
            a.add_argument("--out", required=op == "export")
    args = p.parse_args(argv)
    if args.op == "ingest":
        data = ingest_files(args.materials, args.out)
        result = {"blocks": len(data["blocks"]), "assets": len(data["assets"]), "issues": data["issues"]}
    elif args.op == "init":
        result = {
            "project": str(
                Project.init(
                    args.work,
                    library=args.library,
                    brand=args.brand,
                    baseline=args.baseline,
                    preserve_structure=args.preserve_structure,
                    allow_svg=args.allow_svg,
                ).file
            )
        }
    elif args.op == "inspect":
        lib = Library(args.library)
        doc = Document()
        root = lib.instantiate(doc, args.material, args.occurrence)
        doc.append(root)
        result = {"material": args.material, "reference": lib.rows[args.material].get("preview"), "nodes": []}
        for n in root.find():
            row = n.describe()
            if not args.styles:
                for k in ("style", "pose", "constraint"):
                    row.pop(k)
            result["nodes"].append(row)

        def compact(v):
            if isinstance(v, str) and "data:image/" in v:
                return "[内嵌资源]"
            if isinstance(v, list):
                return [compact(x) for x in v]
            if isinstance(v, dict):
                return {k: compact(x) for k, x in v.items()}
            return v

        result = compact(result)
    elif args.op == "locate":
        result = locate(args.preview, args.width, args.x, args.y)
    else:
        project = Project(args.project)
        if args.op in ("run", "patch"):
            s = project.run(args.script, getattr(args, "base", None), getattr(args, "node", []))
            result = {"revision": s.revision}
        else:
            s = project.snapshot()
            if args.op == "preview":
                result = render(
                    s,
                    args.out or project.root / "preview",
                    [int(x) for x in args.widths.split(",")],
                    media_dir=project.root / project.config["library"] / "media"
                    if project.config.get("library")
                    else None,
                )
                result = {"revision": s.revision, "widths": [v["articleWidth"] for v in result["views"]]}
            elif args.op == "check":
                if args.draft and args.final:
                    p.error("请选择 draft 或 final")
                result = final_report(project, s, args.final)
                if args.out:
                    write(args.out, result)
                if args.final and not result["ok"]:
                    print(json.dumps(result, ensure_ascii=False))
                    return 1
            else:
                report = final_report(project, s, True)
                if not report["ok"]:
                    raise ValueError(json.dumps(report["errors"][:10], ensure_ascii=False))
                write(args.out, s.export())
                result = {"revision": s.revision, "file": str(args.out)}
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        sys.exit(main())
    except (ValueError, OSError, KeyError, ImportError) as e:
        sys.exit(str(e))

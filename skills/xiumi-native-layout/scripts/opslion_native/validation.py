"""Check the frozen native values against source occurrences and confirmed relationships."""

from collections import Counter, defaultdict
import base64
from hashlib import sha256
import re
from urllib.parse import urlparse

from .model import at, field, walk
from .text import Fragment, MARKS, rich, slice_runs, visible


def chars(markup):
    return [
        (c, {k: v for k, v in marks.items() if k in (*MARKS, "href")})
        for text, marks in Fragment(markup).formatted
        if not marks.get("hidden")
        for c in text
    ]


def check(snapshot):
    native, meta = snapshot.native(), snapshot.meta()
    roots = native["roots"]
    nodes, source = meta["nodes"], meta["source"]
    blocks = {b["id"]: b for b in source.get("blocks", [])}
    assets = {a["id"]: a for a in source.get("assets", [])}
    coverage = defaultdict(list)
    errors, notes = [], []

    def issue(code, message, k=None, level=None):
        (notes if level == "review" else errors).append(
            {
                "code": code,
                "message": message,
                "node": k,
                "path": nodes.get(k, {}).get("path"),
                "origin": nodes.get(k, {}).get("origin"),
            }
        )

    if not roots:
        issue("empty", "正文尚为空")
    for p, o in walk([roots, native["pageStyle"]]):
        for k, v in o.items():
            if isinstance(v, str) and (
                re.match(r"^\s*(?:javascript|vbscript):", v, re.I)
                or k == "text"
                and re.search(r"<\s*/?\s*(?:script|iframe|object|embed|form)\b|\bon[a-z]+\s*=", v, re.I)
            ):
                issue("active", f"原生字段含导入端不支持的可执行内容 {p + (k,)}")
    paths = {tuple(z["path"]): k for k, z in nodes.items()}
    for k, z in nodes.items():
        obj = at(roots, z["path"])
        typ = obj.get("type")
        b = z.get("binding")
        if z.get("pending"):
            issue("binding-stale", z["pending"], k)
        if typ == "image":
            src = obj.get(field(obj), "")
            if src.startswith("data:"):
                try:
                    header, body = src.split(",", 1)
                    if not re.fullmatch(
                        r"data:image/(?:png|jpeg|gif|webp|avif);base64", header, re.I
                    ) or not base64.b64decode("".join(body.split()), validate=True):
                        raise ValueError()
                except ValueError:
                    issue("image", "无效的内嵌图片", k)
            elif src:
                u = urlparse("https:" + src if src.startswith("//") else src)
                if (
                    u.scheme not in ("http", "https")
                    or not u.hostname
                    or u.username
                    or u.password
                    or re.match(
                        r"^(localhost$|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.0\.0\.0$)",
                        u.hostname or "",
                    )
                    or (u.hostname or "").endswith((".localhost", ".local"))
                ):
                    issue("image", "图片需要公开 HTTP(S) 地址或有效的内嵌原图", k)
        if b:
            sid = b.get("source")
            block = blocks.get(sid)
            if not block:
                issue("source", "找不到来源出现位置", k)
                continue
            if block.get("owner") and z.get("owner") != block["owner"]:
                issue("owner", "对象与确认的原稿归属不符", k)
            if b["kind"] == "text":
                start, end = b["start"], b["end"]
                coverage[sid].append((start, end, k))
                requested = slice_runs(block, start, end)
                numbering = block.get("numbering", {})
                if start == 0 and numbering.get("format") in ("bullet", "decimal"):
                    tag = "ul" if numbering["format"] == "bullet" else "ol"
                    markup = obj.get("text", "")
                    if not re.search(r"<" + tag + r"(?:\s|>)", markup, re.I) or not re.search(
                        r"<li(?:\s|>)", markup, re.I
                    ):
                        issue("list", "原稿列表语义丢失", k)
                if block.get("table") and not meta.get("resolutions", {}).get(block["table"]):
                    path = z["path"]
                    if "tds" not in path:
                        issue("table", "源表格文字缺少真实原生单元格", k)
                    else:
                        j = path.index("tds")
                        row = at(roots, path[:j])
                        col = 1 + sum(c.get("colSpan", 1) for c in row["tds"][: path[j + 1]])
                        if path[j - 1] + 1 != block["row"] or col != block["column"]:
                            issue("table", "表格文字与原稿行列不符", k)
                changes = [
                    c
                    for c in meta["changes"]
                    if c.get("operation") == "text"
                    and c.get("node") == k
                    and c.get("source") == sid
                    and (c.get("start"), c.get("end")) == (start, end)
                ]
                actual = chars(obj.get("text", ""))
                expected = chars(rich(requested))
                if changes:
                    last = changes[-1]
                    if last["before"] != "".join(r["text"] for r in requested) or not last.get("reason"):
                        issue("change", "改字记录无法与原稿核对", k)
                    expected = chars(rich(b["expectedRuns"]))
                    if "".join(c for c, _ in expected) != last["after"]:
                        issue("change", "修改后的文字与记录不符", k)
                # Role-level bold can be an intentional heading style. Check body emphasis exactly.
                if actual != expected:
                    issue("text", "最终可见文字、链接或局部强调与原稿或改字记录不符", k)
                for n in range(1, len(z["path"]) + 1):
                    a = at(roots, z["path"][:n])
                    if isinstance(a, dict):
                        layer = a.get("_comp", a)
                        if not isinstance(layer, dict):
                            continue
                        style = layer.get("style") or {}
                        if (
                            style.get("display") == "none"
                            or style.get("visibility") == "hidden"
                            or layer.get("$$tnEditingAttr", {}).get("hidden")
                        ):
                            issue("hidden", "已绑定正文在隐藏组件内", k)
                            break
                        if (
                            style.get("fontWeight") in ("bold", "bolder", "700", 700)
                            and z.get("role") not in ("heading", "label")
                            and any(not marks.get("bold") for _, marks in expected)
                        ):
                            issue("emphasis", "外层组件加粗覆盖了正文的源重点", k)
                            break
            elif b["kind"] == "image":
                coverage[sid].append((0, 1, k))
                aid = block.get("displayAssetId", block.get("assetId"))
                if b["asset"] != aid or aid not in assets or obj.get(field(obj)) != assets[aid]["src"]:
                    issue("asset", "最终图片与该对象在原稿中的图片不一致", k)
        elif (
            blocks
            and typ == "text"
            and visible(obj.get("text", "")).strip()
            and z.get("role") not in ("decoration", "brand", "editorial-label")
        ):
            issue("unbound", "可见文字缺少来源或功能标签说明", k)
        if z.get("role") in ("heading", "label") and visible(obj.get("text", "")).rstrip().endswith(
            ("：", ":")
        ):
            issue("heading-punctuation", "独立标题末尾有冒号，请结合后文判断", k, "review")
    for sid, b in blocks.items():
        if sid in meta["exclusions"]:
            exclusion = meta["exclusions"][sid]
            if not isinstance(exclusion, dict) or not exclusion.get("reason"):
                issue("exclusion", "原稿去向需要理由 " + sid)
            elif exclusion.get("field"):
                v = native["article"].get(exclusion["field"], "")
                if b.get("text", "") not in v:
                    issue("metadata-source", "图文元信息未含指定来源 " + sid)
            continue
        length = 1 if b["kind"] == "image" else len(b.get("text", ""))
        spans = sorted(coverage[sid])
        end = 0
        for left, right, k in spans:
            if left > end:
                issue("missing", f"{sid} 缺少字符区间 {end}–{left}", k)
            if left < end and not nodes[k].get("repeatReason"):
                issue("duplicate", f"{sid} 意外重复", k)
            end = max(end, right)
        if end < length:
            issue("missing", f"{sid} 缺少原稿范围 {end}–{length}")
    for i in source.get("issues", []):
        if i.get("blocking") and not meta.get("resolutions", {}).get(i["id"]):
            issue("source-issue", i["id"] + " " + i["message"])
    for r in meta["relations"]:
        if r["from"] not in nodes or r["to"] not in nodes:
            issue("relation", "阅读关系指向已删除的节点")
    brand = meta["brand"]
    art = native["article"]
    for key, value in art.items():
        if value is None and key == "author":
            continue
        if (
            key not in ("title", "summary", "author", "sourceUrl")
            or not isinstance(value, str)
            or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", value)
        ):
            issue("metadata", "图文信息字段或值无效 " + str(key))
        elif key == "sourceUrl" and value:
            u = urlparse(value)
            if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password:
                issue("metadata", "原文链接无效")
    if brand.get("author") and art.get("author") != brand["author"]:
        issue("author", "缺少本品牌要求的显式作者")
    sep = brand.get("titleSeparator")
    if sep and not re.fullmatch(
        r"[^" + re.escape(sep) + r"]+\s*" + re.escape(sep) + r"\s*\S.*", art.get("title", "")
    ):
        issue("title", "图文标题缺少栏目或正确分隔符")
    if brand.get("summaryNoFullStop") and (
        not art.get("summary", "").strip() or art["summary"].rstrip().endswith(("。", "."))
    ):
        issue("summary", "摘要需有内容并省略末尾句号")
    footer = brand.get("footer", {})
    if footer:
        valid = []
        for k, z in nodes.items():
            if z["path"][0] != len(roots) - 1:
                continue
            obj = at(roots, z["path"])
            if obj.get("type") != "image":
                continue
            src = obj.get(field(obj), "")
            if src in footer.get("urls", []):
                valid.append(k)
            elif src.startswith("data:image") and "," in src:
                try:
                    h = sha256(base64.b64decode(src.split(",", 1)[1], validate=True)).hexdigest()
                except ValueError:
                    continue
                if h in footer.get("sha256", []):
                    valid.append(k)
        if not valid:
            issue("footer", "末块未找到品牌配置指定的尾图")
    from .resources import unapproved_svg

    if unapproved_svg(native, meta.get("constraints", {})):
        issue("svg", "发现新增或修改的 SVG；默认使用静态部件，只有用户明确需要 SVG 时才启用")
    repeats = Counter(
        (z["origin"].get("material"), tuple(z["origin"].get("path", [])))
        for z in nodes.values()
        if len(z["path"]) == 1
    )
    for (mat, p), count in repeats.items():
        if count > 1:
            issue("shell", f"{mat} {p} 的外层出现 {count} 次，可在连续画面比较其用途", level="review")
    for r in meta["relations"]:
        a, b = nodes.get(r["from"], {}), nodes.get(r["to"], {})
        if a and b and a["path"][0] != b["path"][0]:
            issue("seam", "相关内容跨越顶层边界，请在接缝图核对归属", r["from"], "review")
    return {
        "revision": snapshot.revision,
        "ok": not errors,
        "errors": errors,
        "review": notes,
        "sourceOccurrences": len(blocks),
        "boundOccurrences": len([k for k, v in coverage.items() if v]),
        "nodes": len(paths),
    }

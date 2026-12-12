"""Search the OpsLion collection and fill its original, editable Xiumi components."""
import argparse
import base64
import copy
import json
import os
import re
import sys
from collections import defaultdict
from html import escape
from html.parser import HTMLParser
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit


if not (Path(__file__).parent / "opslion_native").is_dir():
    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "skills/xiumi-native-layout/scripts"))
from opslion_native.packet import compat, effective
from opslion_native.resources import uses_svg
from opslion_native.text import scan_many


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def slot_id(slot):
    path = slot["path"]
    if slot["kind"] == "image":
        return "i:" + json.dumps(path + [slot["field"]], ensure_ascii=False, separators=(",", ":"))
    return "t:" + json.dumps(path, ensure_ascii=False, separators=(",", ":")) + ":" + str(slot["run"])


def empty_packet(title):
    return {"schema": "xiumi-bridge/v4", "mode": "native-layout", "title": title,
            "nativeLayout": {"schema": "opslion-native-layout-plan/v1", "sequence": [],
                             "blueprint": {"schema": "opslion-native-blueprint/v1",
                                           "source": {"paperId": "0"}, "pageStyle": {}, "modules": [], "slots": []}}}


def append_item(target, source, entry, path):
    """Copy one component or subtree, preserving the selected instance's edits."""
    old = source["blueprint"]
    new = target["nativeLayout"]
    index = len(new["blueprint"]["modules"])
    value = old["modules"]
    for key in path:
        value = value[key]
    if not isinstance(value, dict) or "_comp" not in value:
        raise ValueError("所选位置不是原生组件")
    new["blueprint"]["modules"].append(copy.deepcopy(value))
    edits = {}
    copied = []
    for slot in old["slots"]:
        if slot["path"][:len(path)] != path:
            continue
        out = dict(slot, module=index, path=[index] + slot["path"][len(path):])
        out["id"] = slot_id(out)
        new["blueprint"]["slots"].append(out)
        copied.append(out)
        if slot["id"] in entry["edits"]:
            edits[out["id"]] = entry["edits"][slot["id"]]
    new["sequence"].append({"id": "block-" + str(index+1), "source": index, "edits": edits})
    return copied


def only_keys(obj, allowed, label):
    if not isinstance(obj, dict):
        raise ValueError(f"{label} 应为对象")
    extra = obj.keys() - set(allowed)
    if extra:
        raise ValueError(f"{label} 含不支持的字段 {', '.join(sorted(extra))}")


def numbered_fields(slots):
    counts = {"text": 0, "image": 0}
    fields = {}
    for slot in slots:
        kind = slot["kind"]
        counts[kind] += 1
        fields[kind[0] + str(counts[kind])] = slot
    return fields


def checked_text(value):
    if not isinstance(value, str) or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", value):
        raise ValueError("请填写有效的文字")
    return value.replace("\r\n", "\n").replace("\r", "\n")


def text_fragment(value):
    if isinstance(value, str):
        return escape(checked_text(value), quote=False).replace("\n", "<br>")
    only_keys(value, {"runs"}, "富文本")
    runs = value.get("runs")
    if not isinstance(runs, list) or not runs:
        raise ValueError("runs 应为非空的文字片段列表")
    pieces = []
    for run in runs:
        only_keys(run, {"text", "bold"}, "文字片段")
        piece = escape(checked_text(run.get("text")), quote=False).replace("\n", "<br>")
        bold = run.get("bold", False)
        if not isinstance(bold, bool):
            raise ValueError("bold 应为布尔值")
        pieces.append(f"<strong>{piece}</strong>" if bold and piece else piece)
    return "".join(pieces)


class TextPositions(HTMLParser):
    """Locate browser text runs without reserializing the source tags or their styles."""

    def __init__(self, markup):
        super().__init__(convert_charrefs=True)
        self.lines = [0] + [m.end() for m in re.finditer("\n", markup)]
        self.nodes = []
        self.pending = []
        self.start = 0
        self.first_break = None
        self.host_start = None
        self.feed(markup)
        self.close()
        self.finish(len(markup))

    def source_offset(self):
        line, column = self.getpos()
        return self.lines[line - 1] + column

    def finish(self, end):
        if self.pending:
            self.nodes.append((self.start, end, "".join(self.pending)))
            self.pending.clear()

    def handle_data(self, data):
        if not self.pending:
            self.start = self.source_offset()
        self.pending.append(data)

    def handle_starttag(self, tag, attrs):
        start = self.source_offset()
        self.finish(start)
        end = start + len(self.get_starttag_text())
        if tag == "br" and self.first_break is None:
            self.first_break = (start, end)
        if tag in {"p", "span", "section", "div"} and self.host_start is None:
            self.host_start = end

    handle_startendtag = handle_starttag

    def boundary(self, _):
        self.finish(self.source_offset())

    handle_endtag = handle_comment = handle_decl = handle_pi = unknown_decl = boundary


def fill_rich_cell(blueprint, path, fields, values):
    cell = blueprint["modules"]
    for key in path:
        cell = cell[key]
    markup = cell["text"]
    positions = TextPositions(markup)
    changes = []
    for slot in fields:
        if slot["id"] not in values:
            continue
        fragment = text_fragment(values[slot["id"]])
        if slot.get("empty") and not positions.nodes:
            start = positions.host_start if positions.host_start is not None else len(markup)
            start, end = positions.first_break or (start, start)
        else:
            run = slot["run"]
            if run >= len(positions.nodes) or positions.nodes[run][2] != slot["original"]:
                raise ValueError(f"素材中的文字位置与原文不符 {slot['id']}")
            start, end, _ = positions.nodes[run]
        changes.append((start, end, fragment))
    for start, end, fragment in sorted(changes, reverse=True):
        markup = markup[:start] + fragment + markup[end:]
    cell["text"] = markup
    # Adding inline emphasis or a line break changes the text-node numbering.
    nodes = scan_many([markup])[markup]
    slots = []
    for run, original in enumerate(nodes or [""]):
        if nodes and not original.strip():
            continue
        slot = {"kind": "text", "module": path[0], "path": list(path), "run": run, "original": original}
        if not nodes:
            slot["empty"] = True
        slot["id"] = slot_id(slot)
        slots.append(slot)
    return slots


def image_value(value, folder):
    only_keys(value, {"file", "url"}, "图片")
    if len(value) != 1 or not all(isinstance(v, str) and v.strip() for v in value.values()):
        raise ValueError("图片应填写 file 或 url 一项")
    if "url" in value:
        address = value["url"]
        url = urlsplit("https:" + address if address.startswith("//") else address)
        if (url.scheme not in ("http", "https") or not url.hostname or url.username or url.password
                or url.hostname in {"localhost", "0.0.0.0"} or url.hostname.endswith((".local", ".localhost"))
                or ":" in url.hostname or re.match(r"^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)", url.hostname)):
            raise ValueError("图片 url 应为公开 HTTP(S) 地址")
        return url.geturl()
    path = folder / value["file"]
    raw = path.read_bytes()
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        kind = "png"
    elif raw.startswith(b"\xff\xd8\xff"):
        kind = "jpeg"
    elif raw.startswith((b"GIF87a", b"GIF89a")):
        kind = "gif"
    elif raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        kind = "webp"
    elif raw[4:8] == b"ftyp" and (b"avif" in raw[8:64] or b"avis" in raw[8:64]):
        kind = "avif"
    else:
        raise ValueError(f"无法识别图片格式 {path.name}，支持 PNG、JPEG、GIF、WebP、AVIF")
    return f"data:image/{kind};base64," + base64.b64encode(raw).decode("ascii")


def material_source(library, catalog, key, cache):
    if not isinstance(key, str) or key not in catalog:
        raise ValueError(f"未知素材 ID {key}")
    if key not in cache:
        cache[key] = load(library / catalog[key]["file"])["nativeLayout"]
    return cache[key]


def select_module(source, number):
    seq = source["sequence"]
    if number is None and len(seq) == 1:
        return seq[0]
    if type(number) is not int or not 1 <= number <= len(seq):
        raise ValueError(f"请从 inspect 的阅读顺序中指定 module（1 至 {len(seq)}）")
    return seq[number - 1]


def inspect_material(row, source, number=None):
    modules = []
    if number is not None:
        select_module(source, number)
    for idx, entry in enumerate(source["sequence"], 1):
        if number is not None and number != idx:
            continue
        bp = source["blueprint"]
        fields = numbered_fields(s for s in bp["slots"] if s["module"] == entry["source"])
        values = {}
        for name, slot in fields.items():
            value = entry["edits"].get(slot["id"], slot["original"])
            if slot["kind"] == "image" and value.startswith("data:"):
                value = value.partition(";")[0] + "（内嵌图片）"
            values[name] = value
        modules.append({"module": idx, "usesSvg": uses_svg(effective(source, [entry])[0]),
                        "fields": values})
    return {"material": row["id"], "role": row["role"], "preview": row.get("preview"), "modules": modules}


def fill_module(result, source, entry, inputs, folder):
    layout = result["nativeLayout"]
    blueprint = layout["blueprint"]
    slots = append_item(result, source, entry, [entry["source"]])
    fields = numbered_fields(slots)
    only_keys(inputs, fields, "fields")
    edits = layout["sequence"][-1]["edits"]
    missing = [key for key, slot in fields.items() if key not in inputs and edits.get(slot["id"], slot["original"])]
    if missing:
        raise ValueError(f"未填写 {', '.join(missing)}。有意沿用原样的字段请填 null")
    by_cell = defaultdict(list)
    rich_cells = set()
    for key, slot in fields.items():
        value = inputs.get(key)
        if slot["kind"] == "text":
            path = tuple(slot["path"])
            by_cell[path].append(slot)
            if isinstance(value, dict):
                rich_cells.add(path)
            elif value is not None:
                value = checked_text(value)
        elif value is not None:
            value = image_value(value, folder)
        if value is not None:
            edits[slot["id"]] = value
    if rich_cells:
        blueprint["slots"] = [s for s in blueprint["slots"] if tuple(s["path"]) not in rich_cells]
        for path, siblings in by_cell.items():
            if path in rich_cells:
                values = {s["id"]: edits.pop(s["id"]) for s in siblings if s["id"] in edits}
                blueprint["slots"].extend(fill_rich_cell(blueprint, path, siblings, values))


def compose(library, catalog, form, folder, *, preserve_wire=True, allow_svg=False):
    # The importable compatibility API preserves legacy edit addresses. Both projections use the SDK.

    only_keys(form, {"title", "base", "article", "allowSvg", "blocks"}, "组稿单")
    title = checked_text(form.get("title")).strip()
    if not title:
        raise ValueError("请填写本期标题 title")
    blocks = form.get("blocks")
    if not isinstance(blocks, list) or not 1 <= len(blocks) <= (500 if preserve_wire else 1000):
        raise ValueError("原生模块数量超出当前导入端限制")
    form_svg = form.get("allowSvg", True)
    if not isinstance(form_svg, bool) or not isinstance(allow_svg, bool):
        raise ValueError("allowSvg 应为布尔值")
    allow_svg = allow_svg and form_svg
    result = empty_packet(title)
    article = form.get("article", {})
    only_keys(article, {"summary", "author", "sourceUrl"}, "article")
    result["article"] = {"title": title, **{key: checked_text(value) for key, value in article.items()}}
    if article.get("sourceUrl"):
        url = urlsplit(article["sourceUrl"])
        if url.scheme not in {"http", "https"} or not url.hostname or url.username or url.password:
            raise ValueError("article.sourceUrl 应为 HTTP(S) 地址")
    blueprint = result["nativeLayout"]["blueprint"]
    cache = {}
    base = form.get("base")
    if "base" in form:
        blueprint["pageStyle"] = copy.deepcopy(material_source(library, catalog, base, cache)["blueprint"]["pageStyle"])
    for i, block in enumerate(blocks, 1):
        try:
            only_keys(block, {"material", "module", "fields"}, "组件")
            material = block.get("material", base)
            source = material_source(library, catalog, material, cache)
            entry = select_module(source, block.get("module"))
            if i == 1 and base is None:
                blueprint["pageStyle"] = copy.deepcopy(source["blueprint"]["pageStyle"])
            fill_module(result, source, entry, block.get("fields", {}), folder)
            active = result["nativeLayout"]
            if not allow_svg and uses_svg(effective(active, active["sequence"][-1:])[0]):
                raise ValueError("含 SVG，请选择同用途的静态素材")
        except (ValueError, OSError) as error:
            label = block.get("material", base) if isinstance(block, dict) else ""
            raise ValueError(f"第 {i} 块 {label}：{error}") from error
    if not allow_svg and uses_svg(blueprint["pageStyle"]):
        raise ValueError("所选样稿的页面样式含 SVG")
    if len(blueprint["slots"]) > 15000:
        raise ValueError("组稿单超过秀米 15000 个可编辑位置的上限")
    return compat(result, preserve_wire=preserve_wire)


def save_new(path, packet):
    # Validate and serialize before publishing. Concurrent runs cannot overwrite one another.
    path.parent.mkdir(parents=True, exist_ok=True)
    handle = NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, prefix=".opslion-", delete=False)
    temporary = Path(handle.name)
    try:
        with handle:
            json.dump(packet, handle, ensure_ascii=False, separators=(",", ":"))
        if os.name == "nt":
            os.rename(temporary, path)
        else:
            os.link(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--library", type=Path, default=Path(__file__).resolve().parent)
    sub = parser.add_subparsers(dest="command", required=True)
    query = sub.add_parser("search")
    query.add_argument("terms", nargs="*")
    query.add_argument("--limit", type=int, default=12)
    combine = sub.add_parser("assemble")
    combine.add_argument("ids", nargs="+")
    combine.add_argument("-o", "--output", type=Path, required=True)
    combine.add_argument("--title", default="素材组合")
    combine.add_argument("--allow-svg", action="store_true", help="用户要求 SVG 或所给模板含 SVG 时使用图形素材")
    inspect = sub.add_parser("inspect", help="按阅读顺序查看素材的文字和图片字段")
    inspect.add_argument("material")
    inspect.add_argument("--module", type=int)
    compose_cmd = sub.add_parser("compose", help="从素材库取原组件，按组稿单填入本期内容")
    compose_cmd.add_argument("plan", type=Path)
    compose_cmd.add_argument("--allow-svg", action="store_true", help="按本次 SVG 需求或所给模板启用，组稿单仍可要求静态")
    compose_cmd.add_argument("-o", "--output", type=Path, required=True)
    args = parser.parse_args()
    catalog = load(args.library / "index.json")
    if args.command == "search":
        matches = []
        for row in catalog:
            words = " ".join([row["id"],row["role"],row["group"],row["column"],*row["style"],*row["color"]]).casefold()
            if all(word.casefold() in words for word in args.terms):
                matches.append(row)
        print(json.dumps(matches[:max(0,args.limit)], ensure_ascii=False, indent=2))
        return
    by_id = {row["id"]: row for row in catalog}
    if args.command in {"inspect", "compose"}:
        try:
            if args.command == "inspect":
                source = material_source(args.library, by_id, args.material, {})
                info = inspect_material(by_id[args.material], source, args.module)
                print(json.dumps(info, ensure_ascii=False, indent=2))
            else:
                result = compose(args.library, by_id, load(args.plan), args.plan.resolve().parent, preserve_wire=False, allow_svg=args.allow_svg)
                save_new(args.output, result)
                print(f"{args.output}（{len(result['nativeLayout']['sequence'])} 个原生组件）")
        except FileExistsError:
            parser.error("输出文件已存在，请选用新的成稿文件名")
        except (ValueError, OSError) as error:
            parser.error(str(error))
        return
    result = empty_packet(args.title)
    for item in args.ids:
        if item not in by_id:
            parser.error("未知素材 ID " + item)
        source = load(args.library / by_id[item]["file"])["nativeLayout"]
        if not result["nativeLayout"]["sequence"]:
            result["nativeLayout"]["blueprint"]["pageStyle"] = copy.deepcopy(source["blueprint"]["pageStyle"])
        for entry in source["sequence"]:
            append_item(result, source, entry, [entry["source"]])
    layout = result["nativeLayout"]
    b = layout["blueprint"]
    if not args.allow_svg and uses_svg([b["pageStyle"], effective(layout, layout["sequence"])]):
        parser.error("所选素材含 SVG，默认组稿使用静态部件")
    if len(b["modules"]) > 500 or len(b["slots"]) > 15000:
        parser.error("所选组件超出秀米原生包上限")
    if args.output.exists():
        parser.error("输出文件已存在，请选用新的成稿文件名")
    save(args.output, result)


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main()

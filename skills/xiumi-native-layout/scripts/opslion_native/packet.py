"""Effective instances in, complete v4 projection out."""

from collections import Counter, defaultdict
from copy import deepcopy
import json
from pathlib import Path
import re
from uuid import uuid4

from .resources import svg_inventory, uses_svg

from .model import Document, at, digest, field, read, walk
from .text import materialize_many, scan_many

LIMITS = read(Path(__file__).with_name("limits.json"))
TURN = re.compile(r"^(xiumish://turn\.opera/cubes/[\w.-]+/pages/uuid/)([\w.-]+)", re.I)
ACTION = re.compile(r"^xiumish://action\.opera/cubes/[\w.-]+/animation/play$", re.I)


def slot_id(slot):
    path = slot["path"] + ([slot["field"]] if slot["kind"] == "image" else [])
    key = json.dumps(path, ensure_ascii=False, separators=(",", ":"))
    return "i:" + key if slot["kind"] == "image" else "t:" + key + ":" + str(slot["run"])


def slots_for(roots):
    rows = [(list(p), o) for p, o in walk(roots) if o.get("type") in ("image", "text")]
    parsed = scan_many([o["text"] for _, o in rows if o["type"] == "text" and isinstance(o.get("text"), str)])
    slots = []
    for path, o in rows:
        base = {"kind": o["type"], "path": path, "module": path[0]}
        if o["type"] == "text" and o.get("text") in parsed:
            runs = parsed[o["text"]]
            if not runs:
                slots.append({**base, "run": 0, "original": "", "empty": True})
            for index, value in enumerate(runs):
                if value.strip(
                    " \t\r\n\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"
                ):
                    slots.append({**base, "run": index, "original": value})
        elif o["type"] == "image":
            key = field(o)
            if isinstance(o.get(key), str) and o[key].strip():
                slots.append({**base, "field": key, "original": o[key]})
    for s in slots:
        s["id"] = slot_id(s)
    return slots


def verify_slots(bp):
    known = {s["id"]: s for s in slots_for(bp["modules"])}
    seen = set()
    for s in bp["slots"]:
        stored = known.get(s.get("id"))
        if (
            s.get("id") in seen
            or not stored
            or any(s.get(k) != v for k, v in stored.items())
            or bool(s.get("empty")) != bool(stored.get("empty"))
        ):
            raise ValueError("文字或图片槽位与指定 path/run 的原值不符 " + str(s.get("id")))
        seen.add(s["id"])


def effective(plan, entries):
    bp = plan["blueprint"]
    slots = {s["id"]: s for s in bp["slots"]}
    roots, requests, cells = [], [], []
    for entry in entries:
        number = entry["source"]
        if type(number) != int or not 0 <= number < len(bp["modules"]):
            raise ValueError("来源模块编号错误")
        item = deepcopy(bp["modules"][number])
        by_cell = defaultdict(list)
        for sid, value in entry["edits"].items():
            slot = slots.get(sid)
            if not slot or slot["module"] != number or not isinstance(value, str):
                raise ValueError("跨实例或失效的编辑位置 " + sid)
            path = slot["path"][1:]
            cell = at(item, path)
            if slot["kind"] == "image":
                if cell.get(slot["field"]) != slot["original"]:
                    raise ValueError("图片原值与来源不符 " + sid)
                cell[slot["field"]] = value
            else:
                by_cell[tuple(path)].append({"slot": slot, "value": value})
        for path, ops in by_cell.items():
            cell = at(item, path)
            requests.append([cell["text"], ops])
            cells.append(cell)
        roots.append(item)
    for cell, html in zip(cells, materialize_many(requests)):
        cell["text"] = html
    return roots


class Library:
    def __init__(self, path):
        self.path = Path(path)
        self.rows = {r["id"]: r for r in read(self.path / "index.json")}
        self._cache = {}

    def plan(self, key):
        if key not in self._cache:
            row = self.rows[key]
            packet = read(self.path / row["file"])
            self._cache[key] = packet["nativeLayout"], digest(packet)
        return self._cache[key]

    def instantiate(self, doc, key, occurrence=1):
        plan, version = self.plan(key)
        if type(occurrence) != int or not 1 <= occurrence <= len(plan["sequence"]):
            raise ValueError("素材实例序号越界")
        entry = plan["sequence"][occurrence - 1]
        return doc.adopt(
            effective(plan, [entry])[0],
            origin={
                "material": key,
                "version": version,
                "occurrence": occurrence,
                "scope": uuid4().hex,
                "path": [entry["source"]],
            },
        )

    def page_style(self, key):
        return deepcopy(self.plan(key)[0]["blueprint"]["pageStyle"])


def from_packet(packet, *, origin="capture"):
    layout = packet["nativeLayout"]
    doc = Document(article=packet.get("article"), page_style=layout["blueprint"]["pageStyle"])
    for i, (entry, node) in enumerate(zip(layout["sequence"], effective(layout, layout["sequence"]))):
        ref = doc.adopt(
            node,
            origin={"material": origin, "occurrence": i + 1, "scope": uuid4().hex, "path": [entry["source"]]},
        )
        doc.append(ref)
    inherited = svg_inventory([doc.page_style, doc.roots])
    if inherited:
        doc.constraints["templateSvg"] = dict(inherited)
    return doc


def check_template_svg(original, output, sources, allow_svg=None):
    """A reused template instance may carry its own graphics; changed graphics require opt-in."""
    if allow_svg is True or not uses_svg(output):
        return
    expected_page = svg_inventory(original["blueprint"]["pageStyle"]) if allow_svg is None else {}
    if svg_inventory(output["blueprint"]["pageStyle"]) - Counter(expected_page):
        raise ValueError("页面样式含新增 SVG；使用模板原样式或按用户要求启用 SVG")
    templates = {}
    for source, final in zip(sources, effective(output, output["sequence"])):
        used = svg_inventory(final)
        if not used:
            continue
        if allow_svg is False:
            raise ValueError("本稿要求完全无 SVG，所选模块含 SVG")
        if source not in templates:
            known = svg_inventory(original["blueprint"]["modules"][source])
            appearances = [e for e in original["sequence"] if e["source"] == source and e["edits"]]
            for node in effective(original, appearances):
                known |= svg_inventory(node)
            templates[source] = known
        if used - templates[source]:
            raise ValueError("模板部件含新增或修改的 SVG；只有用户明确需要 SVG 时才启用")


def project_ids(roots, nodes):
    """Resolve concrete targets before serializing IDs. Preserve non-reference strings."""
    by_path = {tuple(row["path"]): (k, row) for k, row in nodes.items()}
    candidates = defaultdict(list)
    targets = {}
    for path, node in walk(roots):
        comp = node.get("_comp")
        if isinstance(comp, dict) and isinstance(comp.get("_$uuid"), str):
            key, row = by_path[path]
            old = comp["_$uuid"]
            prefix = "page" if old.startswith("page-") else "comp"
            new = prefix + "-" + key[:16]
            candidates[old].append((path, row["origin"].get("scope"), new))
            targets[key] = new
            comp["_$uuid"] = new
    overrides = {}
    for row in nodes.values():
        for link in row.get("references", []):
            if link["target"] not in targets:
                raise ValueError("原生引用的目标已删除 " + link["target"])
            overrides[tuple(row["path"] + link["path"])] = targets[link["target"]]
    for path, obj in walk(roots):

        def resolve(old, subpath):
            explicit = overrides.get(path + subpath)
            if explicit:
                return explicit
            ancestor = next(
                (by_path[path[:i]][1] for i in range(len(path), 0, -1) if path[:i] in by_path), {}
            )
            scope = ancestor.get("origin", {}).get("scope")
            options = candidates.get(old, [])
            for subset in (
                [x for x in options if x[1] == scope and scope],
                [x for x in options if x[0][0] == path[0]],
                options,
            ):
                if len(subset) == 1:
                    return subset[0][2]
            raise ValueError(f"原生引用缺失或有歧义 {old} at {path + subpath}")

        if isinstance(obj.get("refCompId"), str) and obj["refCompId"]:
            obj["refCompId"] = resolve(obj["refCompId"], ("refCompId",))
        links = obj.get("link")
        if links:

            def rewrite(link):
                rich = isinstance(link, dict)
                href = link.get("href") if rich else link
                if not isinstance(href, str):
                    return link
                if rich and ACTION.match(href) and link.get("targets"):
                    link["targets"] = {resolve(k, ("link",)): v for k, v in link["targets"].items()}
                new = TURN.sub(lambda m: m[1] + resolve(m[2], ("link",)), href)
                if rich:
                    link["href"] = new
                    return link
                return new

            obj["link"] = [rewrite(l) for l in links] if isinstance(links, list) else rewrite(links)


def compile_snapshot(snapshot, title=None, source=None):
    data = snapshot.native()
    roots = data["roots"]
    project_ids(roots, snapshot.meta()["nodes"])
    if not roots or len(roots) > LIMITS["sequence"]:
        raise ValueError("导入端需要 1–1000 个实例")
    modules, order = [], []
    if len(roots) <= LIMITS["modules"]:
        modules, order = roots, range(len(roots))
    else:
        # Identity-bearing components are intentionally distinct. Share only identical native trees.
        seen = {}

        def has_references(o):
            return any(n.get("refCompId") or n.get("link") or n.get("_$raHTML") for _, n in walk(o))

        referenced = any(has_references(root) for root in roots)
        for root in roots:
            comparable = deepcopy(root)
            if not referenced:
                for _, node in walk(comparable):
                    node.pop("_$uuid", None)
            key = digest(comparable)
            if key not in seen:
                seen[key] = len(modules)
                modules.append(root)
            order.append(seen[key])
        if len(modules) > LIMITS["modules"]:
            raise ValueError("独立模块超过当前导入端的 500 项限制")
    slots = slots_for(modules)
    if len(slots) > LIMITS["slots"]:
        raise ValueError("编辑位置超过当前导入端限制")
    result = {
        "schema": "xiumi-bridge/v4",
        "mode": "native-layout",
        "title": title or data["article"].get("title", "秀米图文"),
        "nativeLayout": {
            "schema": "opslion-native-layout-plan/v1",
            "blueprint": {
                "schema": "opslion-native-blueprint/v1",
                "source": source or {"paperId": "0"},
                "pageStyle": data["pageStyle"],
                "modules": modules,
                "slots": slots,
            },
            "sequence": [
                {"id": "block-" + str(i + 1), "source": n, "edits": {}} for i, n in enumerate(order)
            ],
        },
    }
    if data["article"]:
        result["article"] = data["article"]
    return result


def export(snapshot):
    report = snapshot.check()
    if report["errors"]:
        raise ValueError("正式导出未通过 " + json.dumps(report["errors"][:5], ensure_ascii=False))
    return compile_snapshot(snapshot)


def compat(packet, *, preserve_wire=False):
    """Legacy wire API retains variant indices and pending edits for callers that address them."""
    layout = packet["nativeLayout"]
    verify_slots(layout["blueprint"])
    if preserve_wire:
        return packet
    snapshot = from_packet(packet).freeze()
    return compile_snapshot(snapshot, title=packet.get("title"), source=layout["blueprint"]["source"])

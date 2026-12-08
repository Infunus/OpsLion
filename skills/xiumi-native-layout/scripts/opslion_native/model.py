"""Editable native JSON and stable, document-local references."""

from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass
from hashlib import sha256
import json
import math
from pathlib import Path
import re
import uuid

from .text import Fragment, IMAGE_FIELDS, fill_template_text, paragraph_style, rich, slice_runs, visible


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def digest(value):
    return sha256(encode(value)).hexdigest()


def read(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def at(obj, path):
    for k in path:
        obj = obj[k]
    return obj


def walk(value, path=()):
    if isinstance(value, dict):
        yield path, value
        for k, v in value.items():
            if k != "$$hashKey":
                yield from walk(v, path + (k,))
    elif isinstance(value, list):
        for i, v in enumerate(value):
            yield from walk(v, path + (i,))


def semantic(node):
    return "_comp" in node or isinstance(node.get("type"), str)


def node_kind(node):
    return "component" if "_comp" in node else node.get("type")


def field(node):
    return next((k for k in IMAGE_FIELDS if isinstance(node.get(k), str) and node[k].strip()), "src")


def shape(roots, detached=()):
    seen = set()

    def visit(obj, path):
        if isinstance(obj, (dict, list)):
            if id(obj) in seen:
                raise ValueError(f"{path} 重复挂载或成环")
            if len(path) > 61 or len(seen) > 100000:
                raise ValueError(f"{path} 组件超出导入端结构限制")
            seen.add(id(obj))
            if isinstance(obj, dict):
                if obj.get("type") in ("group", "container") and (
                    not isinstance(obj.get("items"), list)
                    or any(not isinstance(x, dict) or not x.get("_comp") for x in obj["items"])
                ):
                    raise ValueError(f"{path} group.items 需要原生组件数组")
                pairs = obj.items()
            else:
                pairs = enumerate(obj)
            for key, v in pairs:
                if (
                    key in ("__proto__", "constructor", "prototype")
                    or isinstance(obj, dict)
                    and not isinstance(key, str)
                ):
                    raise ValueError(f"{path} 原生属性名称无效 {key}")
                visit(v, path + (key,))
        elif (
            not isinstance(obj, (type(None), bool, int, float, str))
            or isinstance(obj, float)
            and not math.isfinite(obj)
        ):
            raise ValueError(f"{path} 需要有限 JSON 值")

    if any(not isinstance(n, dict) or not n.get("_comp") for n in roots):
        raise ValueError("每个顶层实例必须有 _comp")
    visit(roots, ())
    for i, node in enumerate(detached):
        visit(node, ("detached", i))


class Matches(list):
    def one(self):
        if len(self) != 1:
            raise ValueError(f"查询得到 {len(self)} 项，请按来源、路径或容器缩小范围")
        return self[0]

    require_one = one


@dataclass(frozen=True)
class NodeRef:
    doc: object
    id: str

    def native_copy(self):
        return deepcopy(self.doc._node(self))

    def at(self, path):
        return self.doc.ref(at(self.doc._node(self), path))

    at_native_path = at

    def find(self, **filters):
        return self.doc.find(self, **filters)

    def describe(self):
        return self.doc.describe(self)


@dataclass(frozen=True)
class Snapshot:
    """Immutable serialized inputs, safe across subsequent mutations of Document."""

    native_bytes: bytes
    meta_bytes: bytes

    @property
    def revision(self):
        return sha256(self.native_bytes + b"\0" + self.meta_bytes).hexdigest()

    def native(self):
        return json.loads(self.native_bytes)

    def meta(self):
        return json.loads(self.meta_bytes)

    def check(self):
        from .validation import check

        return check(self)

    def export(self):
        from .packet import export

        return export(self)


class Document:
    def __init__(self, *, article=None, page_style=None, source=None, brand=None):
        self.roots = []
        self.article = deepcopy(article or {})
        self.page_style = deepcopy(page_style or {})
        self.source = deepcopy(source or {})
        self.brand = deepcopy(brand or {})
        self.constraints = {"allowSvg": False}
        self.preserve_template_style = False
        self.relations = []
        self.changes = []
        self.exclusions = {}
        self.resolutions = {}
        self._nodes = {}
        self._reverse = {}
        self.info = {}
        self._detached = set()
        self._base = None

    def _register(self, obj, origin, node_id=None):
        if id(obj) not in self._reverse:
            key = node_id or uuid.uuid4().hex
            if key in self._nodes:
                raise ValueError("重复节点身份 " + key)
            self._nodes[key] = obj
            self._reverse[id(obj)] = key
            self.info[key] = {"origin": deepcopy(origin)}
        return self.ref(obj)

    def _tree(self, node, origin):
        for path, obj in walk(node):
            if semantic(obj):
                self._register(obj, {**origin, "path": [*origin.get("path", []), *path]})
        return self.ref(node)

    def _node(self, ref):
        if not isinstance(ref, NodeRef) or ref.doc is not self or ref.id not in self._nodes:
            raise ValueError(f"节点已删除或来自另一工作区 {getattr(ref, 'id', ref)}")
        return self._nodes[ref.id]

    def ref(self, obj):
        if id(obj) not in self._reverse:
            raise ValueError("此位置不是已登记的原生组件或 cell")
        return NodeRef(self, self._reverse[id(obj)])

    def at(self, path):
        return self.ref(at(self.roots, path))

    at_native_path = at

    def find(self, root=None, *, kind=None, text_contains=None, role=None):
        base = self._node(root) if root else self.roots
        result = Matches()
        for _, obj in walk(base):
            if not semantic(obj):
                continue
            ref = self.ref(obj)
            if kind is not None and node_kind(obj) != kind:
                continue
            if text_contains is not None and (
                obj.get("type") != "text" or text_contains not in visible(obj.get("text", ""))
            ):
                continue
            if role is not None and self.info[ref.id].get("role") != role:
                continue
            result.append(ref)
        return result

    def paths(self):
        return {self._reverse[id(o)]: list(p) for p, o in walk(self.roots) if semantic(o)}

    def describe(self, ref):
        obj = self._node(ref)
        meta = self.info[ref.id]
        comp = obj.get("_comp", {})
        layer = comp if isinstance(comp, dict) and comp else obj
        children = [self.ref(o).id for o in obj.get("items", []) if isinstance(o, dict) and semantic(o)]
        deps = []
        for subpath, entry in walk(obj):
            if entry.get("refCompId"):
                deps.append({"path": list(subpath), "refCompId": entry["refCompId"]})
            if entry.get("link"):
                deps.append({"path": [*subpath, "link"], "kind": "原生链接"})
        pose = layer.get("pose") or {}
        if pose.get("position") in ("absolute", "fixed") or (layer.get("constraint") or {}).get("fixedSize"):
            deps.append({"kind": "定位依赖父容器尺寸"})
        return {
            "id": ref.id,
            "path": self.paths().get(ref.id),
            "kind": node_kind(obj),
            "origin": meta["origin"],
            "dependencies": deps,
            "insertAt": "items" if obj.get("type") in ("group", "container", "table") else None,
            "preview": "生成后用节点 ID 查询 nodes-宽度.json",
            "tplId": layer.get("tplId"),
            "text": visible(obj.get("text", "")),
            "role": meta.get("role"),
            "children": children,
            "style": layer.get("style", {}),
            "pose": layer.get("pose", {}),
            "constraint": layer.get("constraint", {}),
            "asset": digest(obj[field(obj)]) if obj.get("type") == "image" and field(obj) in obj else None,
        }

    def adopt(self, native, *, origin):
        if not isinstance(origin, dict) or not origin:
            raise ValueError("新部件需要来源")
        node = deepcopy(native)
        if not isinstance(node, dict) or not semantic(node):
            raise ValueError("需要真实原生部件或 cell")
        ref = self._tree(node, origin)
        self._detached.add(ref.id)
        return ref

    def clone(self, ref):
        original = self._node(ref)
        result = self.adopt(original, origin=self.info[ref.id]["origin"])
        copied = self._node(result)
        mapping = {}
        scope = uuid.uuid4().hex
        for path, node in walk(original):
            if semantic(node):
                old = self.ref(node).id
                new = self.ref(at(copied, path)).id
                mapping[old] = new
                self.info[new] = deepcopy(self.info[old])
                self.info[new]["clonedFrom"] = old
                self.info[new]["origin"]["scope"] = scope
        for new in mapping.values():
            for link in self.info[new].get("references", []):
                link["target"] = mapping.get(link["target"], link["target"])
        return result

    def _children(self, parent):
        if parent is None:
            return self.roots
        obj = self._node(parent)
        if obj.get("type") not in ("group", "container", "table") or not isinstance(obj.get("items"), list):
            raise ValueError(f"{parent.id} 需要指向 type=group 的内容区；可在原生事务中编辑其他结构")
        return obj["items"]

    def insert(self, parent, index, ref):
        node = self._node(ref)
        if ref.id not in self._detached:
            raise ValueError("节点已挂载，请用 move 或 clone")
        if "_comp" not in node:
            raise ValueError("插入目标需要完整 _comp 部件")
        if parent and any(o is self._node(parent) for _, o in walk(node)):
            raise ValueError("移动将形成环")
        dest = self._children(parent)
        if not 0 <= index <= len(dest):
            raise ValueError("插入索引越界")
        dest.insert(index, node)
        self._detached.remove(ref.id)
        return ref

    def append(self, ref, parent=None):
        return self.insert(parent, len(self._children(parent)), ref)

    def _location(self, ref):
        node = self._node(ref)
        for roots in [self.roots, *[self._nodes[k] for k in self._detached]]:
            for path, item in walk(roots):
                if item is node and path and isinstance(path[-1], int):
                    return at(roots, path[:-1]), path[-1]
        raise ValueError(f"{ref.id} 需要已挂载在组件数组中的部件")

    def move(self, ref, parent=None, index=None):
        src, old = self._location(ref)
        dst = self._children(parent)
        if parent and any(o is self._node(parent) for _, o in walk(self._node(ref))):
            raise ValueError("移动将形成环")
        limit = len(dst) - int(src is dst)
        if index is None:
            index = limit
        if not 0 <= index <= limit:
            raise ValueError("目标索引越界")
        dst.insert(index, src.pop(old))
        return ref

    def _discard(self, ref):
        for _, o in walk(self._node(ref)):
            k = self._reverse.pop(id(o), None)
            if k:
                self._nodes.pop(k)
                self.info.pop(k)
                self._detached.discard(k)

    def remove(self, ref):
        if ref.id not in self._detached:
            src, index = self._location(ref)
            src.pop(index)
        self._discard(ref)

    def replace(self, old, new):
        src, index = self._location(old)
        replacement = self._node(new)
        if new.id not in self._detached or "_comp" not in replacement:
            raise ValueError("替换需要独立的 _comp 实例")
        if any(o is self._node(old) for _, o in walk(replacement)):
            raise ValueError("替换将形成环")
        src[index] = replacement
        self._detached.remove(new.id)
        self._discard(old)
        return new

    def set_children(self, parent, children):
        dest = self._children(parent)
        refs = list(children)
        if len(set(refs)) != len(refs):
            raise ValueError("子项重复")
        for r in refs:
            node = self._node(r)
            if "_comp" not in node:
                raise ValueError("内容区仅接受原生组件")
            if r.id not in self._detached and not any(node is x for x in dest):
                raise ValueError("其他父节点的部件请先 move 或 clone")
            if parent and any(o is self._node(parent) for _, o in walk(node)):
                raise ValueError("成环")
        old = [self.ref(x) for x in dest]
        dest[:] = [self._node(r) for r in refs]
        for r in refs:
            self._detached.discard(r.id)
        for r in old:
            if r not in refs:
                self._discard(r)

    def wrap(self, ref, wrapper, group):
        if not any(o is self._node(group) for _, o in walk(self._node(wrapper))):
            raise ValueError("内容区不属于外框")
        if any(o is self._node(ref) for _, o in walk(self._node(wrapper))):
            raise ValueError("包裹将形成环")
        dest = self._children(group)
        src, index = self._location(ref)
        if wrapper.id not in self._detached or "_comp" not in self._node(wrapper):
            raise ValueError("外框需要独立的原生组件")
        src[index] = self._node(wrapper)
        self._detached.remove(wrapper.id)
        dest.append(self._node(ref))
        return wrapper

    def unwrap(self, wrapper, group):
        if not any(o is self._node(group) for _, o in walk(self._node(wrapper))):
            raise ValueError("内容区不属于外框")
        children = self._children(group)
        lifted = list(children)
        src, index = self._location(wrapper)
        children.clear()
        src[index : index + 1] = lifted
        self._discard(wrapper)
        return [self.ref(x) for x in lifted]

    @contextmanager
    def edit_native(self, ref, reason):
        self._node(ref)
        if not reason.strip():
            raise ValueError("原生事务需要记录原因")
        state = deepcopy((self.roots, self._nodes, self.info, self._detached, self.changes, self.relations))
        original_ids = set(self._nodes)
        location = self.paths().get(ref.id)
        origin = self.info[ref.id]["origin"]
        tx = NativeEdit(self, ref)
        try:
            yield tx
            shape(self.roots, [self._nodes[k] for k in self._detached])
            live = set()
            for base in [self.roots, *[self._nodes[k] for k in self._detached]]:
                for path, node in walk(base):
                    if not semantic(node):
                        continue
                    key = self._reverse.get(id(node))
                    if key is None:
                        raise ValueError(f"{path} 新原生对象需要 tx.adopt 或 tx.clone")
                    if key in live:
                        raise ValueError(f"{key} 重复挂载")
                    live.add(key)
            for key in set(self._nodes) - live:
                self._reverse.pop(id(self._nodes.pop(key)))
                self.info.pop(key)
            affected = []
            for key in original_ids & live:
                old, new = state[1][key], self._nodes[key]
                if "_comp" not in new and old != new:
                    affected.append(key)

                    def signature(cell):
                        if cell.get("type") == "text":
                            return [(c, m) for t, m in Fragment(cell.get("text", "")).formatted for c in t]
                        return [cell.get(k) for k in IMAGE_FIELDS]

                    if self.info[key].get("binding") and signature(old) != signature(new):
                        self.info[key]["pending"] = "原始事务改变了已绑定内容，请重新绑定并核对"
            self.changes.append(
                {"operation": "native", "node": ref.id, "reason": reason, "affected": affected}
            )
            # A dictionary retained by the script must not change a committed revision later.
            self.roots, self._nodes = deepcopy((self.roots, self._nodes))
            self._reverse = {id(o): k for k, o in self._nodes.items()}
        except BaseException as error:
            self.roots, self._nodes, self.info, self._detached, self.changes, self.relations = state
            self._reverse = {id(o): k for k, o in self._nodes.items()}
            if isinstance(error, (ValueError, KeyError, TypeError)):
                raise ValueError(
                    f"{reason} 未提交，节点 {ref.id} at {location}，来源 {origin}: {error}"
                ) from error
            raise
        finally:
            tx.active = False

    def style(self, ref, layer, **values):
        node = self._node(ref)
        if layer == "paragraph":
            if node.get("type") != "text":
                raise ValueError("段落样式需要文字 cell")
            node["text"] = paragraph_style(node["text"], values)
            return
        if layer.startswith("comp."):
            node = node["_comp"]
            layer = layer[5:]
        if layer not in ("style", "pose", "constraint"):
            raise ValueError("未知样式层级 " + layer)
        if not isinstance(node, dict):
            raise ValueError("此组件没有对应样式层")
        encode(values)
        if layer == "style":
            for key, value in values.items():
                if (
                    not isinstance(key, str)
                    or not key
                    or isinstance(value, (list, dict))
                    or isinstance(value, bool)
                ):
                    raise ValueError(f"{ref.id} 无效的样式值 {key}")
                if key == "opacity" and value is not None and not 0 <= float(value) <= 1:
                    raise ValueError("opacity 范围为 0 至 1")
        node.setdefault(layer, {}).update(deepcopy(values))

    def tag(self, ref, *, role=None, owner=None):
        self._node(ref)
        if role:
            self.info[ref.id]["role"] = role
        if owner:
            self.info[ref.id]["owner"] = owner

    def relate(self, source, target, relation):
        self._node(source)
        self._node(target)
        self.relations.append({"from": source.id, "to": target.id, "relation": relation})

    def reference(self, ref, path, target):
        """Bind a real scalar refCompId field to a concrete workspace component."""
        if not path or path[-1] != "refCompId":
            raise ValueError("需要原生 refCompId 字段")
        if not isinstance(self._node(target).get("_comp"), dict):
            raise ValueError("引用目标必须是原生组件")
        at(self._node(ref), path)
        self.info[ref.id].setdefault("references", []).append({"path": list(path), "target": target.id})

    def text(
        self,
        ref,
        *,
        source=None,
        start=0,
        end=None,
        runs=None,
        change=None,
        reason=None,
        role=None,
        owner=None,
    ):
        cell = self._node(ref)
        if cell.get("type") != "text":
            raise ValueError("文字操作需要 type=text")
        block = None
        if source:
            block = next(b for b in self.source["blocks"] if b["id"] == source)
            runs = slice_runs(block, start, end)
        if runs is None:
            raise ValueError("需要源文字或 runs")
        original = "".join(r["text"] for r in runs)
        if change is not None:
            if not reason:
                raise ValueError("改字需要记录原因")
            if isinstance(change, str):
                if original.startswith(change):
                    runs = slice_runs({"id": "change", "runs": runs}, 0, len(change))
                else:
                    runs = [{"text": change}]
            else:
                runs = change
            self.changes.append(
                {
                    "operation": "text",
                    "node": ref.id,
                    "source": source,
                    "start": start,
                    "end": start + len(original),
                    "before": original,
                    "after": "".join(r["text"] for r in runs),
                    "reason": reason,
                }
            )
        prefix = re.search(r"<p(?:\s[^>]*?)?>", cell.get("text", ""), re.I)
        if self.preserve_template_style and not any(v for run in runs for k, v in run.items() if k != "text"):
            cell["text"] = fill_template_text(cell.get("text", ""), "".join(run["text"] for run in runs))
        else:
            cell["text"] = (prefix[0] if prefix else "<p>") + rich(runs) + "</p>"
        if not self.preserve_template_style and source and role not in ("heading", "label"):
            inherited = cell.get("style", {})
            for key in ("fontWeight", "fontStyle", "textDecoration", "textDecorationLine"):
                inherited.pop(key, None)
            # Keep paragraph geometry while removing sample emphasis from the native paragraph itself.
            if re.search(r"font-weight|font-style|text-decoration", cell["text"].split(">", 1)[0], re.I):
                cell["text"] = paragraph_style(
                    cell["text"], {"font-weight": "normal", "font-style": "normal", "text-decoration": "none"}
                )
        numbering = block.get("numbering") if block else None
        if numbering and start == 0 and numbering.get("format") in ("decimal", "bullet"):
            tag = "ol" if numbering["format"] == "decimal" else "ul"
            attrs = ' start="' + str(int(numbering["number"])) + '"' if tag == "ol" else ""
            cell["text"] = "<" + tag + attrs + "><li>" + cell["text"] + "</li></" + tag + ">"
        if source:
            self.info[ref.id]["binding"] = {
                "kind": "text",
                "source": source,
                "start": start,
                "end": start + len(original),
                "expectedRuns": deepcopy(runs),
            }
        self.info[ref.id].pop("pending", None)
        self.tag(ref, role=role, owner=owner)

    def image(self, ref, source, *, owner=None, asset=None):
        cell = self._node(ref)
        if cell.get("type") != "image":
            raise ValueError("图片操作需要 type=image")
        block = next(b for b in self.source["blocks"] if b["id"] == source)
        aid = asset or block.get("displayAssetId", block["assetId"])
        body = next(a for a in self.source["assets"] if a["id"] == aid)
        cell[field(cell)] = body["src"]
        self.info[ref.id]["binding"] = {"kind": "image", "source": source, "asset": aid}
        self.info[ref.id].pop("pending", None)
        self.tag(ref, owner=owner)

    def freeze(self):
        shape(self.roots)
        paths = self.paths()
        meta = {
            "nodes": {k: {**self.info[k], "path": path} for k, path in paths.items()},
            "source": self.source,
            "brand": self.brand,
            "constraints": self.constraints,
            "relations": self.relations,
            "changes": self.changes,
            "exclusions": self.exclusions,
            "resolutions": self.resolutions,
        }
        return Snapshot(
            encode({"roots": self.roots, "pageStyle": self.page_style, "article": self.article}), encode(meta)
        )

    @classmethod
    def thaw(cls, snapshot):
        native, meta = snapshot.native(), snapshot.meta()
        doc = cls(
            article=native["article"],
            page_style=native["pageStyle"],
            source=meta["source"],
            brand=meta["brand"],
        )
        doc.roots = native["roots"]
        shape(doc.roots)
        for k, data in meta["nodes"].items():
            obj = at(doc.roots, data["path"])
            if not semantic(obj):
                raise ValueError("元信息路径与原生树不符 " + k)
            doc._register(obj, data["origin"], k)
            doc.info[k] = {n: v for n, v in data.items() if n != "path"}
        doc.constraints, doc.relations, doc.changes = meta["constraints"], meta["relations"], meta["changes"]
        doc.exclusions, doc.resolutions = meta["exclusions"], meta.get("resolutions", {})
        if len(doc.paths()) != len(meta["nodes"]):
            raise ValueError("节点映射不完整")
        doc._base = snapshot.revision
        return doc


class NativeEdit:
    def __init__(self, doc, root):
        self.doc, self.root, self.active = doc, root, True

    def _open(self):
        if not self.active:
            raise ValueError("原生事务已关闭")

    def native(self, ref=None):
        self._open()
        ref = ref or self.root
        node = self.doc._node(ref)
        if not any(o is node for _, o in walk(self.doc._node(self.root))):
            raise ValueError("引用不在事务子树中")
        return node

    def adopt(self, native, *, origin):
        self._open()
        ref = self.doc.adopt(native, origin=origin)
        self.doc._detached.remove(ref.id)
        return self.doc._node(ref)

    def clone(self, ref):
        self._open()
        copied = self.doc.clone(ref)
        self.doc._detached.remove(copied.id)
        return self.doc._node(copied)

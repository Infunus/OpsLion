"""Publish immutable revisions and move a single manifest pointer under a writer lock."""

from contextlib import contextmanager
from copy import deepcopy
import base64
import hashlib
import os
from pathlib import Path
import runpy
from tempfile import NamedTemporaryFile, TemporaryDirectory

from .model import Document, Snapshot, at, encode, read, walk
from .packet import Library, from_packet
from .text import template_format
from .resources import uses_svg, unapproved_svg

BRANDS = Path(__file__).with_name("brands")


def brand_profile(name):
    if name in (None, "none"):
        return {}
    return read(BRANDS / "daxinke.json" if name == "daxinke" else name)


def write(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as f:
        tmp = Path(f.name)
        try:
            f.write(value if isinstance(value, bytes) else encode(value))
            f.flush()
            os.fsync(f.fileno())
        except BaseException:
            f.close()
            tmp.unlink(missing_ok=True)
            raise
    try:
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


@contextmanager
def writer(path):
    # OS releases this advisory lock if the process exits, including after a crash.
    with open(path, "a+b") as lock:
        lock.seek(0, 2)
        if not lock.tell():
            lock.write(b"0")
            lock.flush()
        lock.seek(0)
        if os.name == "nt":
            import msvcrt

            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl

            fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            yield
        finally:
            lock.seek(0)
            if os.name == "nt":
                msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(lock, fcntl.LOCK_UN)


def ingest_files(paths, out):
    from materials import ingest

    files = []
    for item in paths:
        p = Path(item)
        files.extend(sorted(x for x in p.rglob("*") if x.is_file()) if p.is_dir() else [p])
    data = ingest(files)
    for block in data["blocks"]:
        if not block.get("crop") or not block.get("assetId"):
            continue
        from PIL import Image
        from io import BytesIO

        a = next(a for a in data["assets"] if a["id"] == block["assetId"])
        raw = base64.b64decode(a["src"].split(",", 1)[1])
        with Image.open(BytesIO(raw)) as im:
            crop = block["crop"]
            w, h = im.size
            region = (
                round(w * crop["l"] / 100000),
                round(h * crop["t"] / 100000),
                round(w * (1 - crop["r"] / 100000)),
                round(h * (1 - crop["b"] / 100000)),
            )
            out_image = im.crop(region)
            output = BytesIO()
            out_image.save(output, format="PNG")
        raw = output.getvalue()
        h = hashlib.sha256(raw).hexdigest()
        derived = next((x for x in data["assets"] if x["sha256"] == h), None)
        if not derived:
            derived = {
                "id": "crop-" + h[:12],
                "sha256": h,
                "mime": "image/png",
                "bytes": len(raw),
                "size": list(out_image.size),
                "src": "data:image/png;base64," + base64.b64encode(raw).decode(),
                "sources": [{"origin": block["id"], "crop": crop, "asset": a["id"]}],
            }
            data["assets"].append(derived)
        block["displayAssetId"] = derived["id"]
    # Store bytes once; each source block continues to identify a distinct occurrence.
    root = Path(out)
    for asset in data["assets"]:
        raw = base64.b64decode(asset.pop("src").split(",", 1)[1])
        suffix = asset["mime"].split("/")[-1].replace("jpeg", "jpg")
        asset["file"] = "assets/" + asset["sha256"] + "." + suffix
        write(root / asset["file"], raw)
    for entry in data["files"]:
        # Standalone input images have assets but no occurrence in the Word body.
        if entry["type"] in (".png", ".jpeg", ".jpg", ".webp", ".gif", ".avif"):
            a = next(
                (a for a in data["assets"] if any(s["origin"] == entry["id"] for s in a["sources"])), None
            )
            if a:
                data["blocks"].append(
                    {"id": "FIMG-" + entry["id"], "kind": "image", "assetId": a["id"], "file": entry["id"]}
                )
    write(root / "source.json", data)
    return data


def source_values(source):
    """Editorial annotations may change; the frozen source text, marks and asset bytes may not."""
    return {
        **source,
        "blocks": [
            {key: value for key, value in b.items() if key not in ("owner", "role", "alias")}
            for b in source.get("blocks", [])
        ],
    }


class Project:
    def __init__(self, path):
        p = Path(path).resolve()
        self.file = p / "project.json" if p.is_dir() else p
        self.root = self.file.parent
        self.config = read(self.file)

    @classmethod
    def init(
        cls, root, *, library=None, brand="auto", baseline=None, preserve_structure=None, allow_svg=None
    ):
        if allow_svg is not None and type(allow_svg) is not bool:
            raise ValueError("allow_svg 需为布尔值")
        root = Path(root).resolve()
        root.mkdir(parents=True, exist_ok=True)
        file = root / "project.json"
        with writer(root / ".workspace.lock"):
            if file.exists():
                raise ValueError("工作区已存在 " + str(file))
            if preserve_structure and not baseline:
                raise ValueError("严格模板需要抓取包基线")
            if baseline:
                base = from_packet(read(baseline)).freeze()
                cls._store(root, base)
            if brand == "auto":
                brand = "none" if baseline else "daxinke"
            config = {
                "schema": "opslion-project/v1",
                "generator": "3.1.0",
                "library": os.path.relpath(Path(library).resolve(), root) if library else None,
                "brand": brand_profile(brand),
                "source": "source.json",
                "script": "layout.py",
                "baseline": base.revision if baseline else None,
                "revision": None,
                "preserveStructure": bool(baseline) if preserve_structure is None else preserve_structure,
                "allowSvg": allow_svg,
            }
            write(file, config)
        return cls(file)

    def source(self):
        file = self.root / self.config["source"]
        if not file.exists():
            return {}
        data = read(file)
        for a in data.get("assets", []):
            if "src" in a:
                continue
            raw = (file.parent / a["file"]).read_bytes()
            if hashlib.sha256(raw).hexdigest() != a["sha256"]:
                raise ValueError("源图片与登记的摘要不符 " + a["id"])
            a["src"] = "data:" + a["mime"] + ";base64," + base64.b64encode(raw).decode()
        return data

    @staticmethod
    def _store(root, snapshot):
        parent = root / "revisions"
        parent.mkdir(exist_ok=True)
        dest = parent / snapshot.revision
        if not dest.exists():
            with TemporaryDirectory(dir=parent) as stage:
                p = Path(stage) / "snapshot"
                p.mkdir()
                (p / "document.native.json").write_bytes(snapshot.native_bytes)
                (p / "document.meta.json").write_bytes(snapshot.meta_bytes)
                p.rename(dest)

    def snapshot(self, revision=None):
        rev = revision or self.config["revision"]
        if not isinstance(rev, str) or len(rev) != 64 or any(c not in "0123456789abcdef" for c in rev):
            raise ValueError("工作区尚无有效 revision")
        p = self.root / "revisions" / rev
        result = Snapshot((p / "document.native.json").read_bytes(), (p / "document.meta.json").read_bytes())
        if result.revision != rev:
            raise ValueError("native 与 meta 不是同一冻结版本")
        return result

    def publish(self, snapshot, expected):
        with writer(self.root / ".workspace.lock"):
            latest = read(self.file)
            if latest["revision"] != expected:
                raise ValueError("工作区基线已更改，请重开后再保存")
            self._store(self.root, snapshot)
            latest["revision"] = snapshot.revision
            write(self.file, latest)
            self.config = latest

    def run(self, script=None, patch=None, allowed_nodes=()):
        expected = self.config["revision"]
        if patch and patch != expected:
            raise ValueError("patch 的 base revision 已失效")
        rev = patch or self.config["baseline"]
        doc = Document.thaw(self.snapshot(rev)) if rev else Document()
        if not patch:
            doc.source = self.source()
            doc.brand = deepcopy(self.config["brand"])
            if doc.brand.get("author"):
                doc.article.setdefault("author", doc.brand["author"])
        library = Library(self.root / self.config["library"]) if self.config["library"] else None
        svg_mode = self.config.get("allowSvg")
        svg_enabled = svg_mode is True
        if svg_mode is None and self.config.get("baseline"):
            baseline = self.snapshot(self.config["baseline"]).native()
            svg_enabled = uses_svg([baseline["roots"], baseline["pageStyle"]])
        doc.constraints["allowSvg"] = svg_enabled
        doc.constraints.pop("templateSvg", None)  # Older snapshots stored inherited graphic fingerprints.
        doc.preserve_template_style = bool(self.config.get("preserveStructure"))
        script = Path(script).resolve() if script else self.root / self.config["script"]
        source_before = encode(source_values(doc.source))
        program = runpy.run_path(str(script))
        program["patch" if patch else "build"](doc, library, self)
        if encode(source_values(doc.source)) != source_before:
            raise ValueError("原稿事实或资源被组稿代码改写，请通过来源范围与改字记录处理")
        if doc.constraints.get("allowSvg") is not svg_enabled or doc.constraints.get("templateSvg"):
            raise ValueError("组稿脚本改变了工作区的 SVG 设置")
        result = doc.freeze()
        if unapproved_svg(result.native(), doc.constraints):
            raise ValueError("当前工作区使用静态排版，成稿含 SVG")
        if self.config.get("preserveStructure"):

            def structure(snap):
                tree = snap.native()
                for _, obj in walk(tree["roots"]):
                    if svg_enabled:
                        for key in ("svgAnim", "carouselAnimatedArgs"):
                            if key in obj:
                                obj[key] = None
                        frame = obj.get("inCarouselLayout")
                        if isinstance(frame, dict) and "animatedArgs" in frame:
                            frame["animatedArgs"] = None
                    if obj.get("type") == "text":
                        obj["text"] = template_format(obj.get("text", ""))
                    if obj.get("type") == "image":
                        for key in ("src", "url", "uri", "imageUrl", "imageURL"):
                            obj.pop(key, None)
                return [tree["roots"], tree["pageStyle"]]

            if structure(result) != structure(self.snapshot(self.config["baseline"])):
                raise ValueError("严格模板范围之外的结构或样式发生改变")
        if allowed_nodes:
            if not patch:
                raise ValueError("局部范围需要 patch 基线")
            original = self.snapshot(patch)

            def outside(snapshot):
                data = snapshot.native()
                ids = snapshot.meta()["nodes"]
                for key in allowed_nodes:
                    if key not in ids:
                        raise ValueError("局部节点已失效 " + key)
                    path = ids[key]["path"]
                    at(data["roots"], path[:-1])[path[-1]] = {"allowed": key}
                return data

            if outside(result) != outside(original):
                raise ValueError("指定节点以外的内容发生改变")
        self.publish(result, expected)
        return result

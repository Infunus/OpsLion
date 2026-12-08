import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from opslion_native import Document, Project
from opslion_native.model import read
from opslion_native.packet import compile_snapshot, effective, slots_for, verify_slots
from opslion_native.project import write
from opslion_native.text import scan_many
from opslion_native.__main__ import final_report


def txt(text="相同", uid="n"):
    return {
        "_comp": {"tplId": "paper-cp:header/1-txt-normal", "_$uuid": uid},
        "txt1": {"type": "text", "text": "<p><b>" + text + "</b></p>"},
    }


def group(children):
    return {"_comp": {"tplId": "paper-cp:layout/row1-r1c1"}, "col1": {"type": "group", "items": children}}


def source():
    return {
        "blocks": [
            {
                "id": "p",
                "kind": "text",
                "text": "一二三",
                "runs": [
                    {"text": "一"},
                    {"text": "二", "bold": True, "href": "https://example.org/item"},
                    {"text": "三", "italic": True, "underline": True, "strike": True},
                ],
            }
        ]
    }


def add(doc, raw):
    return doc.append(doc.adopt(raw, origin={"material": "fixture", "scope": "instance"}))


class Workspace(unittest.TestCase):
    def test_identity_and_tree_operations(self):
        d = Document()
        card = add(d, group([txt("相同", "a"), txt("相同", "b")]))
        area = card.at(["col1"])
        with self.assertRaisesRegex(ValueError, "2 项"):
            card.find(kind="text", text_contains="相同").one()
        first, second = [area.at(["items", i]) for i in range(2)]
        duplicate = d.clone(first)
        d.insert(area, 0, duplicate)
        d.move(first, None)
        self.assertEqual(first.id, d.at([1]).id)
        self.assertEqual(second.id, d.at([0, "col1", "items", 1]).id)
        with self.assertRaises(ValueError):
            d.append(second)
        wrapper = d.adopt(group([]), origin={"material": "wrapper"})
        d.wrap(first, wrapper, wrapper.at(["col1"]))
        self.assertEqual(d.unwrap(wrapper, wrapper.at(["col1"])), [first])
        d.set_children(area, [second])
        with self.assertRaisesRegex(ValueError, "已删除"):
            duplicate.native_copy()
        replacement = d.clone(first)
        d.replace(second, replacement)
        with self.assertRaises(ValueError):
            second.native_copy()
        reopened = Document.thaw(d.freeze())
        self.assertEqual(reopened.at([0, "col1", "items", 0]).id, replacement.id)

    def test_source_ranges_and_stale_binding(self):
        d = Document(source=source())
        root = add(d, txt())
        ref = root.find(kind="text").one()
        d.text(ref, source="p")
        d.style(ref, "paragraph", **{"text-align": "left"})
        self.assertTrue(d.freeze().check()["ok"])
        markup = ref.native_copy()["text"]
        self.assertIn("<strong>二</strong>", markup)
        self.assertNotIn("<b>", markup)
        with d.edit_native(root, "改字校验") as tx:
            tx.native(ref)["text"] = markup.replace("一", "错")
        codes = {e["code"] for e in d.freeze().check()["errors"]}
        self.assertTrue({"binding-stale", "text"} <= codes)
        d.text(ref, source="p", start=0, end=2)
        self.assertIn("missing", [r["code"] for r in d.freeze().check()["errors"]])
        other = add(d, txt()).at(["txt1"])
        d.text(other, source="p", start=2, end=3)
        self.assertTrue(d.freeze().check()["ok"])
        d.text(other, source="p", start=2, end=3, change="叁", reason="示例改字")
        self.assertTrue(d.freeze().check()["ok"])

    def test_raw_rollback_adopt_and_invariant(self):
        d = Document()
        root = add(d, group([txt()]))
        child = root.at(["col1", "items", 0])
        revision = d.freeze().revision
        for mut in ("cycle", "shared", "unregistered"):
            with self.assertRaises(ValueError):
                with d.edit_native(root, "错误注入") as tx:
                    raw = tx.native()
                    raw["col1"]["items"].append(
                        raw if mut == "cycle" else tx.native(child) if mut == "shared" else txt()
                    )
            self.assertEqual(d.freeze().revision, revision)
            self.assertEqual(child.native_copy(), txt())
        with d.edit_native(root, "加入不同来源的新部件") as tx:
            tx.native()["col1"]["items"].append(
                tx.adopt({**txt(), "opaque": {"future": 12}}, origin={"material": "unknown"})
            )
        self.assertEqual(root.at(["col1", "items", 1]).native_copy()["opaque"], {"future": 12})
        with d.edit_native(root, "检查提交后的隔离") as tx:
            retained = tx.native()
        retained["col1"]["items"].clear()
        self.assertEqual(len(root.native_copy()["col1"]["items"]), 2)

    def test_revision_atomicity_and_conflict(self):
        with tempfile.TemporaryDirectory() as w:
            pr = Project.init(w, brand="none")
            f = Path(w) / "layout.py"
            f.write_text(
                "def build(doc,lib,project):\n doc.append(doc.adopt("
                + repr(txt())
                + ",origin={'material':'m'}))\n",
                "utf8",
            )
            s = pr.run()
            one = Project(w)
            two = Project(w)
            built = pr.run()
            self.assertEqual(len(built.native()["roots"]), 1)
            with self.assertRaisesRegex(ValueError, "基线"):
                two.publish(s, one.config["revision"])
            self.assertFalse(final_report(pr, built, True)["ok"])
            self.assertTrue(built.check()["ok"])
            other = Path(w) / "revisions" / built.revision / "document.meta.json"
            other.write_bytes(s.meta_bytes)
            with self.assertRaisesRegex(ValueError, "冻结版本"):
                pr.snapshot()

    def test_review_requires_current_screens_and_resolved_observations(self):
        from opslion_native.preview import render

        with tempfile.TemporaryDirectory() as w:
            root = Path(w)
            project = Project.init(root, brand="none")
            doc = Document()
            add(doc, txt())
            snapshot = doc.freeze()
            revision = snapshot.revision
            render(snapshot, root / "preview", [320])
            report = {"revision": revision, "reading": "标题在入口上方", "findings": []}
            review = root / "review.json"
            write(review, report)
            self.assertTrue(final_report(project, snapshot, True)["ok"])
            item = {"id": "r1", "status": "review"}
            report["findings"].append(item)
            write(review, report)
            self.assertFalse(final_report(project, snapshot, True)["ok"])
            item.update(status="resolved", verifiedRevision=revision)
            write(review, report)
            self.assertFalse(final_report(project, snapshot, True)["ok"])
            item["evidence"] = {"image": "preview/full-320.png", "revision": revision}
            write(review, report)
            self.assertTrue(final_report(project, snapshot, True)["ok"])
            manifest = root / "preview/manifest.json"
            data = read(manifest)
            del data["files"]["full-320.png"]
            write(manifest, data)
            self.assertFalse(final_report(project, snapshot, True)["ok"])

    def test_effective_instances_and_exact_dom(self):
        html = '<p>  <span>甲&amp;乙</span> <strong>甲</strong><br><a href="https://example.org/">乙</a></p>'
        roots = [txt()]
        roots[0]["txt1"]["text"] = html
        slots = slots_for(roots)
        self.assertEqual([(s["run"], s["original"]) for s in slots], [(1, "甲&乙"), (3, "甲"), (4, "乙")])
        bp = {"modules": roots, "slots": slots}
        seq = [
            {"id": str(i), "source": 0, "edits": {slots[0]["id"]: v}}
            for i, v in enumerate(("甲\n乙", "不同"))
        ]
        rows = effective({"blueprint": bp}, seq)
        self.assertIn("<br>", rows[0]["txt1"]["text"])
        self.assertIn("不同", rows[1]["txt1"]["text"])
        self.assertEqual(roots[0]["txt1"]["text"], html)
        slots[0]["original"] = "甲"
        with self.assertRaisesRegex(ValueError, "原值"):
            verify_slots(bp)
        self.assertEqual(scan_many(["<p><br></p>"])["<p><br></p>"], [])

    def test_qr_appearance_owner_and_brand(self):
        a = "https://example.org/a.png"
        b = "https://example.org/b.png"
        d = Document(
            source={
                "blocks": [{"kind": "image", "id": "s", "assetId": "one", "owner": "student"}],
                "assets": [{"id": "one", "src": a}, {"id": "two", "src": b}],
            },
            brand={
                "author": "学院",
                "titleSeparator": "丨",
                "summaryNoFullStop": True,
                "footer": {"urls": [a]},
            },
        )
        ref = add(d, {"_comp": {"tplId": "img"}, "img1": {"type": "image", "src": a}}).at(["img1"])
        d.article.update(title="服务丨报名", author="学院", summary="报名进行中")
        d.image(ref, "s", owner="student")
        self.assertTrue(d.freeze().check()["ok"])
        d.image(ref, "s", asset="two", owner="teacher")
        d.article["summary"] += "。"
        self.assertTrue(
            {"asset", "owner", "footer", "summary"} <= {e["code"] for e in d.freeze().check()["errors"]}
        )

    def test_cross_refs_clones_and_ambiguity(self):
        d = Document()
        base = add(d, group([txt("甲", "first"), txt("乙", "next")]))
        part = base.at(["col1", "items", 0])
        with d.edit_native(part, "原生动画引用") as tx:
            tx.native()["_comp"].update(refCompId="next", literal="next")
        other = d.clone(base)
        d.append(other)
        cross = add(d, txt("交叉", "other"))
        with d.edit_native(cross, "跨模块指向") as tx:
            tx.native()["_comp"]["refCompId"] = "next"
        d.reference(cross, ["_comp", "refCompId"], other.at(["col1", "items", 1]))
        bp = compile_snapshot(d.freeze())["nativeLayout"]["blueprint"]
        for r in bp["modules"][:2]:
            a, b = r["col1"]["items"]
            self.assertEqual(a["_comp"]["refCompId"], b["_comp"]["_$uuid"])
            self.assertEqual(a["_comp"]["literal"], "next")
        self.assertEqual(
            bp["modules"][2]["_comp"]["refCompId"], bp["modules"][1]["col1"]["items"][1]["_comp"]["_$uuid"]
        )

    def test_draft_preview_and_unknown_ancestor(self):
        from importlib.util import find_spec

        if find_spec("playwright") is None:
            self.skipTest("Chromium preview dependencies")
        from opslion_native.preview import render, locate

        d = Document(source=source())
        root = add(
            d, {"_comp": {"tplId": "unfamiliar"}, "mystery": {"type": "unknown", "items": [txt("能见")]}}
        )
        snap = d.freeze()
        self.assertFalse(snap.check()["ok"])
        with tempfile.TemporaryDirectory() as w:
            render(snap, w, [320], 400)
            cov = read(Path(w) / "coverage-320.json")["coverage"]
            ref = root.find(kind="text").one()
            self.assertEqual(cov[ref.id]["status"], "unsupported")
            self.assertTrue(locate(w, 320, 3, 3))
            d.text(ref, source="p")
            new = d.freeze()
            self.assertNotEqual(snap.revision, new.revision)
            render(new, w, [375], 400)
            self.assertEqual(read(Path(w) / "nodes-375.json")["revision"], new.revision)
            with self.assertRaisesRegex(ValueError, "版本"):
                locate(w, 320, 1, 1)

    def test_strict_template_and_local_patch_bounds(self):
        with tempfile.TemporaryDirectory() as folder:
            folder = Path(folder)
            doc = Document()
            add(doc, txt("首段", "a"))
            add(doc, txt("末段", "b"))
            base = folder / "baseline.json"
            write(base, doc.freeze().export())
            pr = Project.init(folder / "work", baseline=base, brand="none", preserve_structure=True)
            (pr.root / "layout.py").write_text("def build(doc,lib,project): pass", "utf8")
            snap = pr.run()
            first = Document.thaw(snap).at([0, "txt1"]).id
            patch = pr.root / "patch.py"
            patch.write_text(
                "def patch(doc,lib,project): doc.text(doc.at([1,'txt1']),runs=[{'text':'越界'}])", "utf8"
            )
            with self.assertRaisesRegex(ValueError, "以外"):
                pr.run(patch, snap.revision, [first])
            self.assertEqual(pr.snapshot().revision, snap.revision)
            patch.write_text("def patch(doc,lib,project): doc.remove(doc.at([0]))", "utf8")
            with self.assertRaisesRegex(ValueError, "严格模板"):
                pr.run(patch, snap.revision)
            patch.write_text(
                "def patch(doc,lib,project): doc.text(doc.at([0,'txt1']),runs=[{'text':'允许'}])", "utf8"
            )
            updated = pr.run(patch, snap.revision, [first])
            self.assertNotEqual(updated.revision, snap.revision)

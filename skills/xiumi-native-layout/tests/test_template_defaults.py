import sys
import unittest
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from native_packet import build, catalog, draft_plan
from opslion_native import Document, Project, from_packet
from opslion_native.packet import slots_for
from opslion_native.project import write
from opslion_native.resources import uses_svg
from test_native_packet import fixture


class TemplateDefaults(unittest.TestCase):
    def test_graphic_detection_ignores_rendered_prose_and_raster_images(self):
        self.assertFalse(uses_svg({"type": "text", "text": "logo.svg"}))
        self.assertFalse(uses_svg({"type": "text", "text": "<p>请阅读 &lt;svg&gt; 和 logo.svg</p>"}))
        self.assertFalse(uses_svg({"type": "image", "src": "https://example.org/moving.gif"}))
        self.assertFalse(
            uses_svg(
                {
                    "type": "text",
                    "text": '<p><a href="source.svg">下载图例</a></p>',
                    "link": {"href": "source.svg"},
                }
            )
        )
        for data in (
            "data:image/svg+xml;base64,AA==",
            "url('../parts/trim.svg?v=1')",
            '<p><img src="icon.svg#mark"></p>',
            '<svg viewBox="0 0 4 4" />',
            {"type": "svg-layout"},
            {"svgAnim": [{"action": "click"}]},
        ):
            self.assertTrue(uses_svg(data), str(data))

    def test_new_document_is_static_and_capture_can_keep_existing_svg(self):
        prior = fixture()
        prior["nativeLayout"]["blueprint"]["pageStyle"]["backgroundImage"] = "url('edge.svg')"
        svg = {"type": "svg-layout", "opaque": {"version": 4}}
        prior["nativeLayout"]["blueprint"]["modules"][0]["decoration"] = svg
        doc = from_packet(prior)
        self.assertTrue(doc.freeze().check()["ok"])
        with doc.edit_native(doc.at([0]), "测试改变已有装饰") as tx:
            tx.native()["decoration"]["opaque"]["version"] = 5
        self.assertTrue(doc.freeze().export()["nativeLayout"]["sequence"])
        fresh = Document()
        fresh.append(
            fresh.adopt({"_comp": {"tplId": "fixture"}, "decoration": svg}, origin={"material": "test"})
        )
        with self.assertRaisesRegex(ValueError, "SVG"):
            fresh.freeze().export()

    def test_existing_template_svg_and_header_survive_revision_and_module_reuse(self):
        p = fixture()
        p.update(createdAt="2026-01-01", article={"author": "其他院系", "summary": "往期摘要。"})
        layout = p["nativeLayout"]
        bp = layout["blueprint"]
        bp["pageStyle"]["backgroundImage"] = "url('/decoration.svg')"
        image_slot = bp["slots"][1]["id"]
        prior_url = "https://img.example.org/approved.svg"
        layout["sequence"][1]["edits"][image_slot] = prior_url
        self.assertEqual(build(p, draft_plan(p)), p)
        plan = draft_plan(p)
        plan["sequence"].append({**deepcopy(plan["sequence"][1]), "id": "重复一次原模块"})
        plan["sequence"][0]["edits"][bp["slots"][0]["id"]] = "新栏目"
        output = build(p, plan)
        self.assertEqual(output["article"], p["article"])
        self.assertEqual(output["nativeLayout"]["blueprint"], bp)
        self.assertEqual(output["nativeLayout"]["sequence"], plan["sequence"])
        with self.assertRaisesRegex(ValueError, "SVG"):
            build(p, plan, allow_svg=False)
        plan["sequence"][-1]["edits"][image_slot] = "https://img.example.org/new.svg"
        self.assertEqual(build(p, plan)["nativeLayout"]["sequence"], plan["sequence"])
        self.assertEqual(build(p, plan, allow_svg=True)["nativeLayout"]["sequence"], plan["sequence"])

    def test_filling_regular_slots_inside_captured_svg_keeps_template_effect(self):
        p = fixture()
        bp = p["nativeLayout"]["blueprint"]
        original = bp["modules"][0]["col1"]["items"][0]
        graphic = {"type": "svg-layout", "svgAnim": [{"duration": 2}], "items": [original, bp["modules"][1]]}
        bp["modules"] = [{"_comp": {"tplId": "captured-overlay"}, "frame": graphic}]
        bp["slots"] = slots_for(bp["modules"])
        p["nativeLayout"]["sequence"] = [{"id": "overlay", "source": 0, "edits": {}}]
        plan = draft_plan(p)
        slots = {slot["kind"]: slot["id"] for slot in bp["slots"]}
        plan["sequence"][0]["edits"] = {
            slots["text"]: "新标题",
            slots["image"]: "https://example.org/new.png",
        }
        self.assertEqual(build(p, plan)["nativeLayout"]["blueprint"], bp)
        plan["sequence"][0]["edits"][slots["image"]] = "https://example.org/new.svg"
        self.assertEqual(build(p, plan)["nativeLayout"]["sequence"], plan["sequence"])

    def test_unused_svg_in_blueprint_does_not_enable_the_workplan(self):
        p = fixture()
        layout = p["nativeLayout"]
        bp = layout["blueprint"]
        bp["modules"].append({"_comp": {"tplId": "unused"}, "type": "svg-layout"})
        self.assertFalse(catalog(p)["usesSvg"])
        plan = draft_plan(p)
        image = next(slot for slot in bp["slots"] if slot["kind"] == "image")
        plan["sequence"][1]["edits"][image["id"]] = "https://example.org/new.svg"
        with self.assertRaisesRegex(ValueError, "SVG"):
            build(p, plan)
        self.assertEqual(build(p, plan, allow_svg=True)["nativeLayout"]["sequence"], plan["sequence"])
        layout["sequence"][1]["edits"][image["id"]] = "https://example.org/existing.svg"
        self.assertTrue(catalog(p)["usesSvg"])
        self.assertEqual(build(p, plan)["nativeLayout"]["sequence"], plan["sequence"])

    def test_project_template_enables_animation_edits_and_respects_static_override(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            p = fixture()
            p["nativeLayout"]["blueprint"]["modules"][0]["effect"] = {"svgAnim": [{"dur": 1}]}
            template = root / "template.json"
            write(template, p)
            script = root / "layout.py"
            script.write_text(
                "def build(d,lib,p):\n with d.edit_native(d.at([0]), '调整时长') as tx:"
                "\n  tx.native()['effect']['svgAnim'][0]['dur']=2",
                encoding="utf8",
            )
            project = Project.init(root / "auto", baseline=template)
            self.assertEqual(project.run(script).native()["roots"][0]["effect"]["svgAnim"][0]["dur"], 2)
            static = Project.init(root / "static", baseline=template, allow_svg=False)
            with self.assertRaisesRegex(ValueError, "SVG"):
                static.run(script)

    def test_no_svg_checks_active_instances_while_retaining_unused_catalog(self):
        p = fixture()
        bp = p["nativeLayout"]["blueprint"]
        bp["modules"][1]["img1"]["src"] = "https://img.example.org/decoration.svg"
        bp["slots"] = slots_for(bp["modules"])
        plan = draft_plan(p)
        plan["sequence"] = plan["sequence"][:1]
        self.assertEqual(build(p, plan, allow_svg=False)["nativeLayout"]["blueprint"], bp)
        plan = draft_plan(p)
        plan["sequence"][1]["edits"][bp["slots"][1]["id"]] = "https://img.example.org/new.png"
        self.assertEqual(build(p, plan, allow_svg=False)["nativeLayout"]["sequence"], plan["sequence"])

    def test_baseline_defaults_to_style_preservation_and_reflow_is_explicit(self):
        with TemporaryDirectory() as scratch:
            path = Path(scratch)
            p = fixture()
            cell = p["nativeLayout"]["blueprint"]["modules"][0]["col1"]["items"][0]["txt1"]
            cell["text"] = (
                '<p style="text-align:center"><span style="color:teal"><strong>栏目</strong></span></p>'
            )
            template = path / "template.json"
            p["article"] = {"title": "原有标题", "summary": "档案原摘要。", "author": "其他院系"}
            write(template, p)
            pr = Project.init(path / "保留", baseline=template)
            self.assertEqual(pr.config["brand"], {})
            self.assertTrue(pr.config["preserveStructure"])
            script = pr.root / "layout.py"
            script.write_text(
                "def build(doc,lib,p): doc.text(doc.at([0,'col1','items',0,'txt1']),runs=[{'text':'新标题'}])",
                encoding="utf-8",
            )
            rebuilt = pr.run().native()
            self.assertEqual(rebuilt["article"], p["article"])
            self.assertEqual(
                rebuilt["roots"][0]["col1"]["items"][0]["txt1"]["text"],
                cell["text"].replace("栏目", "新标题"),
            )
            script.write_text(
                "def build(doc,lib,p):\n with doc.edit_native(doc.at([0,'col1','items',0,'txt1']),'测试') as tx: tx.native()['text']='<p>新标题</p>'",
                encoding="utf-8",
            )
            with self.assertRaisesRegex(ValueError, "严格模板"):
                pr.run()
            free = Project.init(path / "重排", baseline=template, brand="none", preserve_structure=False)
            self.assertTrue(free.run(script).check()["ok"])

    def test_project_svg_requires_project_opt_in_and_checks_page_background(self):
        with TemporaryDirectory() as scratch:
            root = Path(scratch)
            script = root / "layout.py"
            script.write_text(
                "def build(d,lib,p):\n d.append(d.adopt({'_comp':{'tplId':'test'}},origin={'material':'t'}))\n d.page_style['backgroundImage']='url(icon.svg)'",
                encoding="utf-8",
            )
            default = Project.init(root / "静态", brand="none")
            with self.assertRaisesRegex(ValueError, "SVG"):
                default.run(script)
            allowed = Project.init(root / "显式启用", brand="none", allow_svg=True)
            self.assertTrue(allowed.run(script).check()["ok"])
            script.write_text("def build(d,lib,p): d.constraints['allowSvg']=True", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "SVG"):
                default.run(script)


if __name__ == "__main__":
    unittest.main()

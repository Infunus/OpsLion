import base64
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "material-library"))
import library


class MaterialCompositionTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.folder = Path(directory.name)
        self.row = {"id": "C", "file": "sample.json", "role": "报名"}
        self.catalog = {"C": self.row}
        self.source = library.empty_packet("样稿")
        layout = self.source["nativeLayout"]
        bp = layout["blueprint"]
        self.markup = '<p class="card"><span style="color:green">甲&amp;乙</span> <b>报名</b></p>'
        self.badge = "https://example.org/decoration.png"
        bp["pageStyle"] = {"backgroundColor": "#fff"}
        bp["modules"] = [
            {"_comp": "interactive", "content": {"type": "svg-layout"}},
            {"_comp": "card", "style": {"borderColor": "#abc"},
             "caption": {"type": "text", "text": self.markup},
             "blank": {"type": "text", "text": '<p class="small"><br></p>'},
             "photo": {"type": "image", "src": self.badge}},
        ]
        fields = [
            {"kind": "text", "path": [1, "caption"], "run": 0, "original": "甲&乙"},
            {"kind": "text", "path": [1, "caption"], "run": 2, "original": "报名"},
            {"kind": "text", "path": [1, "blank"], "run": 0, "original": "", "empty": True},
            {"kind": "image", "path": [1, "photo"], "field": "src", "original": self.badge},
        ]
        for slot in fields:
            slot.update(id=library.slot_id(slot), module=1)
        bp["slots"] = fields
        layout["sequence"] = [
            {"id": "first", "source": 1, "edits": {fields[0]["id"]: "本栏名称"}},
            {"id": "second", "source": 0, "edits": {}},
            {"id": "third", "source": 1, "edits": {fields[0]["id"]: "另一栏目"}},
        ]
        library.save(self.folder / self.row["file"], self.source)
        self.original_png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=")
        (self.folder / "报名图.png").write_bytes(self.original_png)

    def build(self, blocks, **options):
        form = {"title": "试排", "base": "C", "blocks": blocks, **options}
        return library.compose(self.folder, self.catalog, form, self.folder)

    def test_inspect_and_repeat_by_reading_order(self):
        layout = self.source["nativeLayout"]
        info = library.inspect_material(self.row, layout)
        self.assertEqual([m["usesSvg"] for m in info["modules"]], [False, True, False])
        first = info["modules"][0]["fields"]
        self.assertEqual(first, {"t1": "本栏名称", "t2": "报名", "t3": "", "i1": self.badge})
        self.assertEqual(info["modules"][2]["fields"]["t1"], "另一栏目")
        a = {"t1": None, "t2": "甲\n乙", "i1": {"file": "报名图.png"}}
        b = {"t1": None, "t2": "<span>原文</span>", "i1": None}
        packet = self.build([{"module": 1, "fields": a}, {"module": 3, "fields": b}], allowSvg=False)
        result = packet["nativeLayout"]
        self.assertEqual(result["blueprint"]["pageStyle"], layout["blueprint"]["pageStyle"])
        self.assertEqual(result["blueprint"]["modules"], [layout["blueprint"]["modules"][1]] * 2)
        self.assertIsNot(result["blueprint"]["modules"][0], result["blueprint"]["modules"][1])
        edits = result["sequence"][0]["edits"]
        self.assertEqual(edits['t:[0,"caption"]:0'], "本栏名称")
        self.assertEqual(edits['t:[0,"caption"]:2'], "甲\n乙")
        self.assertEqual(base64.b64decode(edits['i:[0,"photo","src"]'].split(",")[1]), self.original_png)
        self.assertEqual(result["sequence"][1]["edits"],
                         {'t:[1,"caption"]:0': "另一栏目", 't:[1,"caption"]:2': "<span>原文</span>"})
        self.assertEqual(library.load(self.folder / self.row["file"]), self.source)

    def test_rich_text_preserves_source_tags_and_reindexes_native_slots(self):
        fields = {"t1": None, "t2": {"runs": [{"text": "<新>\r\n"}, {"text": "重点", "bold": True}]},
                  "t3": {"runs": [{"text": "原空位", "bold": True}]}, "i1": None}
        result = self.build([{"module": 1, "fields": fields}])["nativeLayout"]
        card = result["blueprint"]["modules"][0]
        self.assertEqual(card["caption"]["text"],
                         '<p class="card"><span style="color:green">本栏名称</span> <b>&lt;新&gt;<br>'
                         '<strong>重点</strong></b></p>')
        self.assertEqual(card["blank"]["text"], '<p class="small"><strong>原空位</strong></p>')
        self.assertEqual(card["style"], {"borderColor": "#abc"})
        self.assertEqual(result["sequence"][0]["edits"], {})
        slots = result["blueprint"]["slots"]
        self.assertEqual([(s["run"], s["original"]) for s in slots if s["path"][-1] == "caption"],
                         [(0, "本栏名称"), (2, "<新>"), (3, "重点")])
        self.assertTrue(all(s["id"] == library.slot_id(s) for s in slots))

    def test_rejects_incomplete_edits_styles_invalid_sources_and_svg(self):
        keep = {"t1": None, "t2": None, "i1": None}
        cases = [
            ({"module": 1, "fields": {"t1": None}}, "t2, i1"),
            ({"module": 1, "style": {}, "fields": keep}, "style"),
            ({"module": 1, "fields": dict(keep, t9="多余")}, "t9"),
            ({"module": 1, "fields": dict(keep, t2={"html": "<b>修改</b>"})}, "html"),
            ({"module": 1, "fields": dict(keep, i1={"file": "缺失.png"})}, "缺失.png"),
            ({"module": 1, "fields": dict(keep, i1={"url": "https://example.org/a.svg"})}, "SVG"),
            ({"module": 2}, "SVG"),
            ({"module": 0}, "module"),
            ({"material": "../sample", "module": 1}, "未知素材 ID"),
        ]
        for block, message in cases:
            with self.subTest(block=block), self.assertRaisesRegex(ValueError, message):
                self.build([block], allowSvg=False)
        with self.assertRaisesRegex(ValueError, "module"):
            self.build([{"material": "C", "fields": keep}])
        with self.assertRaisesRegex(ValueError, "布局"):
            self.build([{"module": 1, "fields": keep}], 布局={})

    def test_svg_library_item_needs_opt_in_even_when_no_flag_is_given(self):
        block = {"module": 2}
        with self.assertRaisesRegex(ValueError, "SVG"):
            self.build([block])
        with self.assertRaisesRegex(ValueError, "SVG"):
            self.build([block], allowSvg=True)
        form = {"base":"C","title":"报名","allowSvg":True,"blocks":[block]}
        kept = library.compose(self.folder, {"C":self.row}, form, self.folder, allow_svg=True)["nativeLayout"]
        self.assertEqual(kept["sequence"][0]["source"], 0)
        inspected = library.inspect_material(self.row, self.source["nativeLayout"], 2)
        self.assertTrue(inspected["modules"][0]["usesSvg"])

    def test_save_new_keeps_existing_output(self):
        target = self.folder / "输出" / "成稿.xiumi.json"
        library.save_new(target, {"title": "初稿"})
        with self.assertRaises(FileExistsError):
            library.save_new(target, {"title": "覆盖"})
        self.assertEqual(json.loads(target.read_text(encoding="utf-8")), {"title": "初稿"})
        self.assertEqual(list(target.parent.iterdir()), [target])


if __name__ == "__main__":
    unittest.main()

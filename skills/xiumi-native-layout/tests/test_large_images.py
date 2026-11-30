"""Regression: byte-heavy image edits cannot be rejected by old character caps."""
import base64
import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from native_packet import validate, image_data_url


class LargeImageTests(unittest.TestCase):
    def test_base64_over_previous_12mb_threshold(self):
        # Decoding/format-signature test; the browser mock covers actual upload.
        content = b'\x89PNG\r\n\x1a\n' + b'A' * (13 * 1024 * 1024)
        src = 'data:image/png;base64,' + base64.b64encode(content).decode()
        self.assertGreater(len(src), 17_000_000)
        self.assertEqual(image_data_url(src), ('png', len(content)))

    def test_text_over_previous_50000_character_cap(self):
        cell={'_comp':{'tplId':'example'},'txt1':{'type':'text','text':'<p>原文</p>'}}
        sid='t:[0,"txt1"]:0'
        packet={'schema':'xiumi-bridge/v4','mode':'native-layout', 'nativeLayout':{
            'schema':'opslion-native-layout-plan/v1',
            'blueprint':{'schema':'opslion-native-blueprint/v1','source':{'paperId':'12345'},
                         'modules':[cell], 'pageStyle':{},
                         'slots':[{'id':sid,'kind':'text','module':0,'path':[0,'txt1'],'run':0,'original':'原文'}]},
            'sequence':[{'id':'a','source':0,'edits':{sid:'长'*60001}}]}}
        self.assertTrue(validate(packet)['ok'])

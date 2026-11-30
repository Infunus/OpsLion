import sys, unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
from native_packet import validate, build, PacketError, normalize_publication_title
from test_native_packet import fixture

class ArticleMetadataTests(unittest.TestCase):
    def plan(self, title='活动预告丨同心同行', article=None):
        data={'schema':'opslion-native-workplan/v1','title':title,
              'sequence':[{'id':'a','source':0,'edits':{}}]}
        if article is not None:data['article']=article
        return data

    def test_legacy_captured_packet_stays_valid(self):
        p=fixture();p['article']={'title':'旧稿标题','author':'旧作者','summary':'旧摘要','sourceUrl':'https://example.org/old'}
        self.assertTrue(validate(p)['ok'])

    def test_fixed_author_and_no_original_link(self):
        p=fixture();p['article']={'author':'旧作者','sourceUrl':'https://old.example.org'}
        q=build(p,self.plan(article={'title':'活动预告丨同心同行','summary':'同学们参与交流，共同记录活动精彩瞬间。','author':'其他作者'}))
        self.assertEqual(q['article']['author'],'大信科')
        self.assertEqual(q['article']['sourceUrl'],'')
        self.assertEqual(q['article']['summary'],'同学们参与交流，共同记录活动精彩瞬间。')

    def test_title_uses_specific_vertical_character(self):
        p=fixture()
        for separator in ('|','｜','丨','│','┃','∣','¦','︱'):
            with self.subTest(separator=separator):
                q=build(p,self.plan(article={'title':f'战报{separator}精彩对决'}))
                self.assertEqual(q['article']['title'],'战报丨精彩对决')
                self.assertEqual(q['title'],'战报丨精彩对决')

    def test_invalid_title_is_rejected_when_explicit(self):
        p=fixture()
        for title in ('活动预告','丨只有主标题','只有栏目丨','  '):
            with self.subTest(title=title):
                if title.strip():
                    with self.assertRaises(PacketError):build(p,self.plan(article={'title':title}))
        with self.assertRaises(PacketError):normalize_publication_title('没有分隔符')

    def test_default_article_with_title_fallback(self):
        p=fixture();p['article']={'author':'旧作者','sourceUrl':'https://old.example.org'}
        q=build(p,self.plan(title='活动预告｜同心同行'))
        self.assertEqual(q['article'],{'title':'活动预告丨同心同行','author':'大信科','sourceUrl':''})

    def test_specific_url_may_be_provided(self):
        p=fixture();q=build(p,self.plan(article={'title':'活动预告丨同心同行','sourceUrl':'https://example.org/original'}))
        self.assertEqual(q['article']['sourceUrl'],'https://example.org/original')

    def test_invalid_data_rejected(self):
        for data in ({'title':42},{'sourceUrl':'javascript:alert(1)'},{'bad':'ignored'},[]):
            with self.subTest(data=data):
                p=fixture();p['article']=data
                with self.assertRaises(PacketError):validate(p)

    def test_old_workplan_compatibility(self):
        p=fixture();q=build(p,self.plan(title='模板',article={}))
        self.assertEqual(q['article'],{'author':'大信科','sourceUrl':''})

if __name__=='__main__':unittest.main()

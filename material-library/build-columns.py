"""Build the private part of a collection from native capture files and selected component paths."""
import argparse
import colorsys
from collections import Counter
import html
import json
import re
import shutil
from pathlib import Path
from library import load, save, empty_packet, append_item


def palette(modules):
    counts=Counter()
    color=re.compile(r"#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+(?:\s*,\s*[.\d]+)?\s*\)")
    def visit(v):
        if isinstance(v,list):
            for obj in v:visit(obj)
        if isinstance(v,dict):
            for k,obj in v.items():
                if isinstance(obj,(dict,list)):visit(obj)
                elif isinstance(obj,str) and (k.lower().endswith("color") or "gradient(" in obj or k=="border"):
                    for token in color.findall(obj):
                        if token.startswith("#"):
                            code=token[1:]
                            if len(code)==3:code="".join(c*2 for c in code)
                            rgb=[int(code[i:i+2],16) for i in (0,2,4)]
                        else:
                            nums=re.findall(r"[\d.]+",token)
                            if len(nums)==4 and float(nums[3])<0.15:continue
                            rgb=list(map(int,nums[:3]))
                        hue,light,sat=colorsys.rgb_to_hls(*(min(255,c)/255 for c in rgb))
                        if sat<0.15 or light<0.1 or light>0.96:name="黑白灰"
                        else:name=next(n for edge,n in [(17,"红色"),(42,"橙色"),(69,"黄色"),(165,"绿色"),(195,"青色"),(253,"蓝色"),(297,"紫色"),(345,"粉色"),(361,"红色")] if hue*360<edge)
                        counts[name]+=1
    visit(modules)
    chromatic=[c for c,_ in counts.most_common() if c!="黑白灰"]
    return chromatic[:2] or list(counts)[:1]


def gallery(folder, rows):
    groups = list(dict.fromkeys(row["group"] for row in rows))
    sections = []
    esc = html.escape
    for group in groups:
        cards = []
        for row in (r for r in rows if r["group"] == group):
            info = " · ".join(filter(None,[row["column"],*row["style"],*row["color"]]))
            thumb = ('<img loading="lazy" alt="" src="'+esc(row["preview"])+'">') if row.get("preview") else ""
            cards.append(f'<article data-key="{esc(" ".join([row["id"],group,row["role"],info]).lower())}">{thumb}'
                         f'<h3><a href="{esc(row["file"])}" download>{esc(row["role"])}</a></h3>'
                         f'<p>{esc(info)}</p><small>{esc(row["id"])}</small></article>')
        sections.append(f'<section><h2>{esc(group)}</h2><div>{"".join(cards)}</div></section>')
    document = """<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>秀米素材库</title><style>*{box-sizing:border-box}body{margin:32px auto;max-width:1160px;padding:0 22px;background:#f6f5f1;color:#27302f;font:16px/1.55 system-ui,sans-serif}h1{font-size:30px}h2{margin-top:30px;font-size:21px}section>div{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(230px,100%),1fr));gap:12px}article{background:white;padding:15px;border:1px solid #d4d9d5;border-radius:8px}img{width:100%;height:140px;object-fit:contain;object-position:center;background:white}h3{margin:7px 0;font-size:16px}a{color:#134f48}p,small{margin:2px 0;color:#536262}input{font:inherit;width:min(100%,420px);padding:8px 12px}label{display:block} [hidden]{display:none!important}</style>
<h1>秀米素材库</h1><label for="q">查找用途、风格或栏目</label><input id="q" type="search" placeholder="例如：战报、编号、简约"><p id="n"></p>"""
    document += "".join(sections) + r"""<script>const q=document.querySelector('#q');function filter(){const words=q.value.trim().toLowerCase().split(/\s+/);let n=0;for(const a of document.querySelectorAll('article')){a.hidden=!words.every(w=>a.dataset.key.includes(w));if(!a.hidden)n++}for(const s of document.querySelectorAll('section'))s.hidden=!s.querySelector('article:not([hidden])');document.querySelector('#n').textContent=n+' 项'}q.oninput=filter;filter()</script></html>"""
    (folder/"index.html").write_text(document,encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder",type=Path)
    parser.add_argument("spec",type=Path)
    args=parser.parse_args()
    folder=args.folder
    (folder/"columns").mkdir(exist_ok=True)
    rows=load(folder/"public-index.json")
    for ref in load(args.spec):
        src=Path(ref["file"])
        packet=load(src)
        series=ref["column"]
        source=packet["nativeLayout"]
        file="columns/"+ref["id"]+".xiumi.json"
        shutil.copyfile(src,folder/file)
        styles=ref["style"]
        def add(id,group,role,file,plan):
            slots=plan["blueprint"]["slots"]
            rows.append(dict(id=id,column=series,group=group,role=role,style=styles,color=[],file=file,
                             modules=len(plan["sequence"]),text=sum(s["kind"]=="text" for s in slots),
                             images=sum(s["kind"]=="image" for s in slots)))
        add(ref["id"],"栏目整稿",ref["label"],file,source)
        for i,(role,path) in enumerate(ref["parts"],1):
            child=empty_packet(role)
            child["nativeLayout"]["blueprint"]["pageStyle"] = source["blueprint"]["pageStyle"]
            entry=next(e for e in source["sequence"] if e["source"]==path[0])
            append_item(child,source,entry,path)
            id=ref["id"]+"-"+str(i)
            file="items/"+id+".xiumi.json"
            save(folder/file,child)
            add(id,"栏目组件",role,file,child["nativeLayout"])
    assert len(rows)==len({r["id"] for r in rows})
    for row in rows:
        if not row["color"]:
            row["color"]=palette(load(folder/row["file"])["nativeLayout"]["blueprint"]["modules"])
    save(folder/"index.json",rows)
    gallery(folder,rows)
    shutil.copyfile(Path(__file__).with_name("library.py"),folder/"library.py")
    shutil.copyfile(Path(__file__).with_name("AI.md"),folder/"AI.md")
    sdk = Path(__file__).resolve().parents[1]/"skills/xiumi-native-layout/scripts"
    shutil.copytree(sdk/"opslion_native",folder/"opslion_native",dirs_exist_ok=True,ignore=shutil.ignore_patterns("__pycache__","*.pyc"))
    for name in ("materials.py","xiumi_dom.py","native_packet.py"):shutil.copyfile(sdk/name,folder/name)
    print(len(rows),"entries")


if __name__=="__main__":
    main()

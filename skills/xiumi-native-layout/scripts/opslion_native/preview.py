"""Responsive review page, actual geometry, continuous screenshots and seams."""

import base64
from hashlib import sha256
import mimetypes
import re
from html import escape
from io import BytesIO
import json
from pathlib import Path

from .model import encode
from .project import write
from .text import browser

CSS = """*{box-sizing:border-box}html,body{margin:0;background:white;color:#333}
main{width:100%;margin:auto;font:16px/1.6 -apple-system,BlinkMacSystemFont,'Microsoft YaHei',sans-serif;overflow-wrap:break-word}
[data-kind=text] p{margin:0} [data-kind=text] p+p{margin-top:var(--paragraph-gap,0px)}
[data-kind=image]{max-width:100%;vertical-align:middle} [data-kind=group],[data-kind=container]{display:flow-root}
.missing{display:block;padding:3px;color:#804b08;background:#fff3dc;border:1px dashed #aa7b41;font:12px sans-serif}
td{padding:0}"""
GEOMETRY = """() => {
 const root=document.getElementById('article'),box=root.getBoundingClientRect();
 const rect=r=>({x:r.x-box.x,y:r.y-box.y,width:r.width,height:r.height});
 const nodes={};
 for(const e of root.querySelectorAll('[data-opslion-node]')){
   const r=e.getBoundingClientRect(), lines=[];
   if(e.dataset.kind==='text'){
     const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);
     while(w.nextNode()){const range=document.createRange();range.selectNodeContents(w.currentNode);
       for(const z of range.getClientRects())if(z.width&&z.height)lines.push(rect(z));}
   }
   nodes[e.dataset.opslionNode]={rect:rect(r),lines,kind:e.dataset.kind,
     text:e.dataset.kind==='text'?e.innerText:undefined,font:getComputedStyle(e).fontFamily,
     ancestor:e.parentElement.closest('[data-opslion-node]')?.dataset.opslionNode};
 }
 const resources=[...root.querySelectorAll('img')].map(e=>({node:e.dataset.opslionNode,ok:e.complete&&e.naturalWidth>0,
  width:e.naturalWidth,height:e.naturalHeight,src:e.src.startsWith('data:')?'embedded':e.src}));
 return {nodes,resources,articleWidth:box.width,height:box.height,coverage:window.opslionReview.coverage,
 page:window.opslionReview.pageReport};
}"""


def render(snapshot, out, widths=(320, 375, 414), height=812, media_dir=None):
    from PIL import Image

    folder = Path(out)
    folder.mkdir(parents=True, exist_ok=True)
    doc = snapshot.native()
    meta = snapshot.meta()
    nodes = [
        {"id": k, **{p: v for p, v in n.items() if p in ("path", "role", "owner", "origin")}}
        for k, n in meta["nodes"].items()
    ]
    data = {**doc, "nodes": nodes, "revision": snapshot.revision}
    resolved = {}
    if media_dir and Path(media_dir).is_dir():
        cache = {p.stem: p for p in Path(media_dir).iterdir() if p.is_file()}

        def local(match):
            raw = match[0]
            url = "https:" + raw if raw.startswith("//") else raw
            hit = cache.get(sha256(url.encode()).hexdigest()[:24])
            if hit:
                if raw not in resolved:
                    mime = mimetypes.guess_type(hit.name)[0] or "application/octet-stream"
                    resolved[raw] = "data:" + mime + ";base64," + base64.b64encode(hit.read_bytes()).decode()
                return resolved[raw]
            return raw

        def substitute(v):
            if isinstance(v, dict):
                return {k: substitute(x) for k, x in v.items()}
            if isinstance(v, list):
                return [substitute(x) for x in v]
            if isinstance(v, str) and not v.startswith("data:"):
                return re.sub(r"""(?:https?:)?//[^\s"'()<>]+""", local, v)
            return v

        data["roots"] = substitute(doc["roots"])
        data["pageStyle"] = substitute(doc["pageStyle"])
    payload = encode(data).decode().replace("<", "\\u003c")
    script = Path(__file__).with_name("renderer.js").read_text(encoding="utf-8")
    html = (
        '<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
        "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; img-src https: http: data:; style-src 'unsafe-inline'; "
        "script-src 'nonce-native-review'; base-uri 'none'; form-action 'none'\">"
        "<title>"
        + escape(doc["article"].get("title", "秀米原生预览"))
        + "</title><style>"
        + CSS
        + '</style><main id="article"></main>'
        '<script nonce="native-review">' + script + "\nrenderNative(" + payload + ");</script></html>"
    )
    write(folder / "index.html", html.encode())
    engine, _ = browser()
    views = []
    for width in widths:
        if not 160 <= width <= 4096:
            raise ValueError("预览宽度超出范围")
        page = engine.new_page(viewport={"width": width, "height": height}, device_scale_factor=1)
        try:
            page.goto((folder / "index.html").resolve().as_uri(), wait_until="domcontentloaded")
            page.evaluate("""async () => {
               await Promise.race([Promise.all([...document.images].map(i=>i.decode().catch(()=>{}))),new Promise(r=>setTimeout(r,6000))]);
               await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
            }""")
            info = page.evaluate(GEOMETRY)
            extra = page.evaluate("""async () => {
                const jobs=new Map(), fonts=new Set();
                for(const el of document.getElementById('article').querySelectorAll('*')){
                  const style=getComputedStyle(el);
                  if(el.dataset.kind==='text')fonts.add(style.fontFamily);
                  for(const m of style.backgroundImage.matchAll(/url\\(["']?(.*?)["']?\\)/g)){
                    const src=m[1];if(!jobs.has(src))jobs.set(src,(async()=>{
                      const img=new Image();img.src=src;
                      const loaded=await Promise.race([img.decode().then(()=>true,()=>false),new Promise(r=>setTimeout(()=>r(false),3000))]);
                      return {kind:'background',node:el.closest('[data-opslion-node]')?.dataset.opslionNode,ok:loaded,src:src.startsWith('data:')?'embedded':src};
                    })());
                  }
                }
                return {resources:await Promise.all(jobs.values()), fonts:[...fonts].map(f=>({requested:f,
                  available:document.fonts.check('16px '+f),actualGlyphFallback:'需在目标设备核对'}))};
            }""")
            info["resources"].extend(extra["resources"])
            stem = str(width)
            full = "full-" + stem + ".png"
            image = (
                Image.open(BytesIO(page.locator("#article").screenshot(timeout=15000, animations="disabled")))
                if doc["roots"]
                else Image.new("RGB", (width, height), "white")
            )
            image.save(folder / full)
            small = image.copy()
            small.thumbnail((180, 2000))
            small.save(folder / ("overview-" + stem + ".png"))
            screens = []
            start = 0
            while start < image.height:
                name = f"screen-{width}-{len(screens) + 1:02}.png"
                image.crop((0, start, width, min(start + height, image.height))).save(folder / name)
                screens.append(name)
                if start + height >= image.height:
                    break
                start += max(1, height - 150)
            seams = []
            for n in nodes:
                if len(n["path"]) != 1 or n["path"] == [0] or n["id"] not in info["nodes"]:
                    continue
                y = round(info["nodes"][n["id"]]["rect"]["y"])
                top = max(0, min(y - 180, image.height - 360))
                name = f"seam-{width}-{n['path'][0]:02}.png"
                image.crop((0, top, width, min(top + 360, image.height))).save(folder / name)
                seams.append({"image": name, "y": top, "node": n["id"]})
            for key in ("nodes", "coverage", "resources"):
                write(folder / f"{key}-{width}.json", {"revision": snapshot.revision, key: info[key]})
            failures = [r for r in info["resources"] if not r["ok"]]
            views.append(
                {
                    "articleWidth": info["articleWidth"],
                    "viewport": {"width": width, "height": height, "dpr": 1},
                    "full": full,
                    "overview": "overview-" + stem + ".png",
                    "screens": screens,
                    "seams": seams,
                    "nodeMap": f"nodes-{width}.json",
                    "coverage": f"coverage-{width}.json",
                    "resources": f"resources-{width}.json",
                    "resourceFailures": len(failures),
                    "pageSupport": info["page"],
                    "fonts": extra["fonts"],
                    "status": "partial"
                    if failures or any(r["status"] != "supported" for r in info["coverage"].values())
                    else "rendered",
                }
            )
        finally:
            page.close()
    files = view_files(views)
    result = {
        "revision": snapshot.revision,
        "renderer": "offline-native",
        "views": views,
        "files": {name: sha256((folder / name).read_bytes()).hexdigest() for name in sorted(files)},
    }
    write(folder / "manifest.json", result)
    return result


def view_files(views):
    files = {"index.html"}
    for v in views:
        files.update([v["full"], v["overview"], v["nodeMap"], v["coverage"], v["resources"], *v["screens"]])
        files.update(seam["image"] for seam in v["seams"])
    return files


def locate(folder, width, x, y):
    path = Path(folder)
    manifest = json.loads((path / "manifest.json").read_text("utf8"))
    data = json.loads((path / f"nodes-{width}.json").read_text("utf8"))
    if data["revision"] != manifest["revision"]:
        raise ValueError("预览与节点映射版本不一致")
    found = []
    for k, v in data["nodes"].items():
        r = v["rect"]
        if r["x"] <= x < r["x"] + r["width"] and r["y"] <= y < r["y"] + r["height"]:
            found.append((r["width"] * r["height"], k, v))
    return [{"id": k, **v} for _, k, v in sorted(found)]

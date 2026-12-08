"""Keep the decorative images used by selected public templates available locally."""
import concurrent.futures
import hashlib
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen
from library import load, save

folder=Path(sys.argv[1])
rows=load(folder/"public-index.json")
dest=folder/"media"
dest.mkdir(exist_ok=True)
links=re.compile(r'(?:https?:)?//[^\s"\'<>\\)]+')


def images(obj):
    if isinstance(obj,list):
        for value in obj:
            yield from images(value)
    elif isinstance(obj,dict):
        for value in obj.values():
            yield from images(value)
    elif isinstance(obj,str):
        for url in links.findall(obj):
            url=("https:"+url if url.startswith("//") else url).replace("&amp;","&")
            parsed=urlsplit(url)
            if parsed.hostname not in ("statics.xiumi.us","img.xiumi.us","mmbiz.qpic.cn","mmbiz.qlogo.cn"):
                continue
            if re.search(r"\.(?:png|jpe?g|webp|gif|svg|avif)(?:$|/)",parsed.path,re.I):
                yield url


def fetch(url):
    stem=hashlib.sha256(url.encode()).hexdigest()[:24]
    exists=list(dest.glob(stem+".*"))
    if exists:return exists[0].relative_to(folder).as_posix()
    for attempt in range(2):
        try:
            with urlopen(url,timeout=16) as response:
                data=response.read()
                mime=response.headers.get_content_type()
            if data.startswith(b'\x89PNG\r\n\x1a\n'):ext="png"
            elif data.startswith(b'\xff\xd8\xff'):ext="jpg"
            elif data.startswith((b'GIF87a',b'GIF89a')):ext="gif"
            elif data.startswith(b'RIFF') and data[8:12]==b'WEBP':ext="webp"
            elif mime=="image/svg+xml" and b'<svg' in data[:2048]:ext="svg"
            elif data[4:8]==b'ftyp' and b'avi' in data[:32]:ext="avif"
            else:return None
            path=dest/(stem+"."+ext)
            path.write_bytes(data)
            return path.relative_to(folder).as_posix()
        except OSError:
            if attempt: return None


by_item={r["id"]:sorted(set(images(load(folder/r["file"])["nativeLayout"]["blueprint"]["modules"]))) for r in rows}
urls=sorted({url for group in by_item.values() for url in group})
with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
    saved=dict(zip(urls,pool.map(fetch,urls)))
for row in rows:
    row["media"]=[saved[u] for u in by_item[row["id"]] if saved[u]]
save(folder/"public-index.json",rows)
print(sum(bool(x) for x in saved.values()),"of",len(urls),"images saved")

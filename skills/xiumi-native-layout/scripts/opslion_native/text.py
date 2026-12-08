"""DOM text-node numbering, formatting and exact source ranges."""

import atexit
from functools import lru_cache
from html import escape
from html.parser import HTMLParser
import os
from pathlib import Path
import re
import shutil
from urllib.parse import urlsplit

CONTRACT = Path(__file__).with_name("contract.js")
IMAGE_FIELDS = ("src", "url", "uri", "imageUrl", "imageURL")
MARKS = {"bold": "strong", "italic": "em", "underline": "u", "strike": "s"}
_browser = None


def browser():
    global _browser
    if _browser is None:
        from playwright.sync_api import sync_playwright

        runner = sync_playwright().start()
        candidates = [
            os.environ.get("OPSLION_CHROMIUM"),
            shutil.which("chromium"),
            shutil.which("google-chrome"),
            shutil.which("msedge"),
        ]
        for key in ("PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"):
            base = Path(os.environ.get(key, "."))
            candidates.extend(
                [
                    base / "Microsoft/Edge/Application/msedge.exe",
                    base / "Google/Chrome/Application/chrome.exe",
                ]
            )
        path = next((str(x) for x in candidates if x and Path(x).is_file()), None)
        try:
            engine = runner.chromium.launch(executable_path=path, headless=True)
            page = engine.new_page()
            page.add_script_tag(content=CONTRACT.read_text(encoding="utf-8"))
        except Exception:
            runner.stop()
            raise
        _browser = engine, page
        atexit.register(runner.stop)
        atexit.register(engine.close)
    return _browser


class Fragment(HTMLParser):
    """Conservative, offset-preserving fallback for balanced Xiumi inline HTML."""

    tags = set("p div section span b strong em i u s del strike a br sub sup ul ol li".split())

    def __init__(self, html, strict=False):
        if strict and ("\r" in html or "\0" in html or re.search(r"<(?!/?[a-zA-Z]|!--)", html)):
            raise ValueError("此文字的浏览器规范化需要 Chromium")
        super().__init__(convert_charrefs=True)
        self.html, self.strict = html, strict
        self.stack, self.nodes, self.formatted = [], [], []
        self.offsets = [0] + [m.end() for m in re.finditer("\n", html)]
        self.feed(html)
        self.close()
        if self.stack and strict:
            raise ValueError("HTML 需要 Chromium 扫描（未闭合标签）")

    def handle_starttag(self, tag, attrs):
        if self.strict and (
            tag not in self.tags or tag in ("p", "a", "li") and any(s == tag for s, _ in self.stack)
        ):
            raise ValueError("HTML 需要 Chromium 扫描 " + tag)
        if tag == "br":
            self.formatted.append(("\n", {}))
        elif tag not in ("img", "hr", "wbr"):
            self.stack.append((tag, dict(attrs)))

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in ("br", "img", "hr", "wbr"):
            self.handle_endtag(tag)

    def handle_endtag(self, tag):
        if self.stack and self.stack[-1][0] == tag:
            self.stack.pop()
        elif self.strict:
            raise ValueError("HTML 需要 Chromium 扫描（标签嵌套）")

    def handle_data(self, data):
        line, col = self.getpos()
        start = self.offsets[line - 1] + col
        end = self.html.find("<", start)
        self.nodes.append((start, len(self.html) if end < 0 else end, data))
        marks = {}
        for tag, attrs in self.stack:
            if tag in ("b", "strong"):
                marks["bold"] = True
            if tag in ("i", "em"):
                marks["italic"] = True
            if tag == "u":
                marks["underline"] = True
            if tag in ("s", "del", "strike"):
                marks["strike"] = True
            if tag == "a" and attrs.get("href"):
                marks["href"] = attrs["href"]
            style = declarations(attrs.get("style") or "")
            weight = style.get("font-weight", "").lower()
            if weight:
                marks["bold"] = weight in ("bold", "bolder") or (weight.isdigit() and int(weight) >= 600)
            if "font-style" in style:
                marks["italic"] = style["font-style"] in ("italic", "oblique")
            decor = style.get("text-decoration", "") + " " + style.get("text-decoration-line", "")
            if "underline" in decor:
                marks["underline"] = True
            if "line-through" in decor:
                marks["strike"] = True
            if style.get("display") == "none" or style.get("visibility") == "hidden":
                marks["hidden"] = True
        self.formatted.append((data, {k: v for k, v in marks.items() if v}))


def template_format(markup):
    """Layout-bearing HTML tags and their attributes. Text, line breaks and Word marks may vary."""

    class Geometry(HTMLParser):
        def __init__(self):
            super().__init__()
            self.tokens = []

        def handle_starttag(self, tag, attrs):
            if tag not in ("br", "strong", "b", "i", "em", "u", "s", "del", "strike") or attrs:
                self.tokens.append(("open", tag, sorted(attrs)))

        def handle_endtag(self, tag):
            if tag not in ("br", "strong", "b", "i", "em", "u", "s", "del", "strike"):
                self.tokens.append(("close", tag))

    parser = Geometry()
    parser.feed(markup)
    parser.close()
    return parser.tokens


def fill_template_text(markup, value):
    """For a whole simple field, replace the captured text node in-place, retaining its formatted ancestors."""
    nodes = scan_many([markup])[markup]
    filled = [(index, text) for index, text in enumerate(nodes) if text.strip()]
    if len(filled) > 1:
        raise ValueError("模板文字有多个格式片段，请按 catalog 中的实际槽位填写 workplan")
    if filled:
        index, original = filled[0]
        if original == value:
            return markup
        slot = {"run": index, "original": original}
    elif not nodes:
        slot = {"run": 0, "original": "", "empty": True}
    else:
        index, original = 0, nodes[0]
        slot = {"run": index, "original": original}
    return materialize_many([(markup, [{"slot": slot, "value": value}])])[0]


def declarations(css):
    return {
        k.strip().lower(): v.strip()
        for part in css.split(";")
        if ":" in part
        for k, v in [part.split(":", 1)]
    }


def visible(markup):
    return "".join(s for s, m in Fragment(markup).formatted if not m.get("hidden"))


@lru_cache(maxsize=1)
def scanner():
    try:
        return browser()[1]
    except (ImportError, OSError, RuntimeError):
        return None
    except Exception as error:
        if type(error).__module__.startswith("playwright"):
            return None
        raise


def scan_many(markups):
    unique = list(dict.fromkeys(markups))
    if not unique:
        return {}
    page = scanner()
    if page:
        values = page.evaluate(
            "(xs) => xs.map(s => nativeContract().textRuns(s).out.map(n => n.nodeValue))", unique
        )
    else:
        values = [[n[2] for n in Fragment(s, strict=True).nodes] for s in unique]
    return dict(zip(unique, values))


def materialize_many(requests):
    if not requests:
        return []
    page = scanner()
    if page:
        return page.evaluate("(xs) => xs.map(([s, ops]) => nativeContract().materialize(s, ops))", requests)
    result = []
    for html, edits in requests:
        nodes = Fragment(html, strict=True).nodes
        replacements = []
        for edit in edits:
            slot, value = edit["slot"], edit["value"]
            if slot.get("empty") and not nodes and slot["run"] == 0 and slot["original"] == "":
                # Empty cells can have nested markup; HTML5 decides the insertion target.
                if re.fullmatch(r"<p(?:\s[^>]*)?>\s*<br\s*/?>\s*</p>", html, re.I):
                    html = re.sub(r"<br\s*/?>", lambda _: escape(value), html, count=1, flags=re.I)
                    continue
                if html == "":
                    html = escape(value)
                    continue
                raise ValueError("此空文字组件需要 Chromium")
            if slot["run"] >= len(nodes) or nodes[slot["run"]][2] != slot["original"]:
                raise ValueError("原文与指定 run 不符 " + slot["id"])
            start, end, _ = nodes[slot["run"]]
            replacements.append(
                (
                    start,
                    end,
                    escape(value, quote=False)
                    .replace("\r\n", "\n")
                    .replace("\r", "\n")
                    .replace("\n", "<br>"),
                )
            )
        for start, end, value in sorted(replacements, reverse=True):
            html = html[:start] + value + html[end:]
        result.append(html)
    return result


def slice_runs(block, start=0, end=None):
    runs = block.get("runs") or [{"text": block.get("text", "")}]
    entire = "".join(r["text"] for r in runs)
    if end is None:
        end = len(entire)
    if not (0 <= start <= end <= len(entire)):
        raise ValueError("源文字区间越界 " + block["id"])
    selected, offset = [], 0
    for r in runs:
        limit = offset + len(r["text"])
        if max(start, offset) < min(end, limit):
            selected.append({**r, "text": r["text"][max(start - offset, 0) : end - offset]})
        offset = limit
    return selected


def rich(runs):
    parts = []
    for run in runs:
        value = escape(run["text"], quote=False).replace("\n", "<br>")
        for mark, tag in MARKS.items():
            if run.get(mark):
                value = "<" + tag + ">" + value + "</" + tag + ">"
        if run.get("href"):
            url = run["href"]
            if urlsplit(url).scheme.lower() not in ("https", "http", "mailto", "tel"):
                raise ValueError("链接类型无法安全导出 " + url)
            value = '<a href="' + escape(url, quote=True) + '">' + value + "</a>"
        parts.append(value)
    return "".join(parts)


def paragraph_style(markup, values):
    def change(m):
        attrs = m[1] or ""
        old = re.search(r"""\sstyle(?:\s*=\s*(["'])(.*?)\1)?(?=\s|$)""", attrs, re.I | re.S)
        css = declarations(old[2] or "") if old else {}
        css.update(values)
        if old:
            attrs = attrs[: old.start()] + attrs[old.end() :]
        return (
            "<p"
            + attrs
            + ' style="'
            + escape("; ".join(k + ": " + str(v) for k, v in css.items()), quote=True)
            + '">'
        )

    if not re.search(r"<p(?:\s|>)", markup, re.I):
        markup = "<p>" + markup + "</p>"
    return re.sub(r"<p(\s[^>]*?)?>", change, markup, flags=re.I)

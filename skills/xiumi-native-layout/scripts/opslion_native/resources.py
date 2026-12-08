"""Detect active SVG resources and remember the ones inherited from a captured template."""

from collections import Counter
from hashlib import sha256
import json
import re

# Inspect actual graphic markup and resource references, including relative CSS and image paths.
TAG = re.compile(r"</?svg(?=[\s/>])[^>]*>", re.I)
URL = re.compile(r"""(?:url\(\s*["']?|(?:src|data)\s*=\s*["'])([^'"\s()<>]+)""", re.I)
FILE = re.compile(r"^[^\s<>\"'()]+\.svgz?(?:[?#].*)?$", re.I)
DATA = re.compile(r"^data:image/svg\+xml(?:[;,]|$)", re.I)


def graphic_strings(value, text_cell=False):
    value = value.strip()
    if not text_cell and (DATA.match(value) or FILE.fullmatch(value)):
        yield value
        return
    if value[:11].lower().startswith("data:image/"):
        return
    start = 0
    depth = 0
    for tag in TAG.finditer(value):
        if tag[0].startswith("</"):
            if depth:
                depth -= 1
                if not depth:
                    yield value[start : tag.end()]
        elif tag[0].endswith("/>"):
            if not depth:
                yield tag[0]
        else:
            if not depth:
                start = tag.start()
            depth += 1
    if depth:
        yield value[start:]
    for match in URL.finditer(value):
        ref = match[1]
        if DATA.match(ref) or FILE.fullmatch(ref):
            yield ref


def graphic_structure(value):
    """Keep the original effect and geometry; regular captured text/image slots can still be filled."""
    if isinstance(value, list):
        return [graphic_structure(part) for part in value]
    if isinstance(value, dict):
        data = {}
        for key, child in value.items():
            is_text = key == "text" and value.get("type") == "text"
            is_image = value.get("type") == "image" and key in ("src", "uri", "url", "imageUrl", "imageURL")
            if (is_text or is_image) and isinstance(child, str):
                data[key] = list(graphic_strings(child, text_cell=is_text))
            else:
                data[key] = graphic_structure(child)
        return data
    return value


def graphics(value, text_cell=False):
    if isinstance(value, dict):
        if value.get("type") == "svg-layout":
            yield "svg-layout", graphic_structure(value)
            return
        for key, child in value.items():
            if key == "link":
                continue  # An ordinary outgoing hyperlink is not a graphic in the article.
            if key in ("svgAnim", "carouselAnimatedArgs") and child:
                yield key, graphic_structure(child)
            else:
                yield from graphics(child, text_cell=(key == "text" and value.get("type") == "text"))
    elif isinstance(value, list):
        for child in value:
            yield from graphics(child)
    elif isinstance(value, str):
        yield from (("resource", s) for s in graphic_strings(value, text_cell))


def uses_svg(value):
    return next(graphics(value), None) is not None


def svg_inventory(value):
    def fingerprint(entry):
        data = json.dumps(entry, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
        return sha256(data).hexdigest()

    return Counter(fingerprint(entry) for entry in graphics(value))


def unapproved_svg(native, policy):
    if policy.get("allowSvg") is True:
        return False
    return bool(
        svg_inventory([native["roots"], native["pageStyle"]]) - Counter(policy.get("templateSvg", {}))
    )

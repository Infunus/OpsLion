"""Compare two observations of one frozen revision. Studio screenshots remain independent evidence."""

import argparse
import base64
from io import BytesIO
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "skills/xiumi-native-layout/scripts"))
from opslion_native.model import read
from opslion_native.project import Project, write


def main():
    from PIL import Image

    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("project")
    p.add_argument("--qr", action="store_true")
    args = p.parse_args()
    project = Project(args.project)
    snap = project.snapshot()
    preview = project.root / "preview"
    studio = project.root / "studio"
    baseline = read(studio / "studio-check.json")
    if (
        snap.revision != baseline.get("revision")
        or read(preview / "manifest.json")["revision"] != snap.revision
    ):
        raise ValueError("对比双方必须来自当前冻结版本")
    meta = snap.meta()
    observations = []
    scans = []
    if args.qr:
        import zxingcpp

        def decode(image):
            return [r.bytes for r in zxingcpp.read_barcodes(image)]

    for v in baseline["views"]:
        width = round(v["articleWidth"])
        ids = read(studio / f"studio-nodes-{width}.json")
        if ids["revision"] != snap.revision:
            raise ValueError("秀米节点映射版本错误")
        offline = read(preview / f"nodes-{width}.json")["nodes"]
        coverage = read(preview / f"coverage-{width}.json")["coverage"]
        verified = {}
        deviations = 0
        for k, actual in ids["nodes"].items():
            native = actual["rects"]
            approx = offline.get(k)
            if native and approx:
                r = native[0]
                a = approx["rect"]
                dw = round(a["width"] - r["width"], 1)
                dh = round(a["height"] - r["height"], 1)
                diff = abs(dw) > 2 or abs(dh) > 3
                deviations += int(diff)
                verified[k] = {
                    "offlineStatus": "approximate" if diff else coverage[k]["status"],
                    "officialStatus": "snapshot",
                    "widthDelta": dw,
                    "heightDelta": dh,
                    "path": actual["path"],
                }
            else:
                verified[k] = {"offlineStatus": coverage[k]["status"], "officialStatus": actual["status"]}
        write(studio / f"calibration-{width}.json", {"revision": snap.revision, "nodes": verified})
        observations.append(
            {
                "width": width,
                "measured": sum(bool(a["rects"]) for a in ids["nodes"].values()),
                "dimensionDifferences": deviations,
            }
        )
        im = Image.open(studio / f"studio-{width}.png")
        if im.size != (width, v["height"]):
            raise ValueError("截图尺寸不符")
        sm = im.copy()
        sm.thumbnail((200, 2350))
        sm.save(studio / f"overview-{width}.png")
        for rel in meta["relations"]:
            if rel["relation"] != "qualifies":
                continue
            b = ids["nodes"][rel["from"]]["rects"]
            qr = ids["nodes"][rel["to"]]["rects"]
            if b and qr:
                top = max(0, round(qr[0]["y"] - 90))
                bottom = min(im.height, round(b[0]["y"] + b[0]["height"] + 150))
                im.crop((0, top, width, bottom)).save(studio / f"说明与下一区域-{width}.png")
        if args.qr:
            for node in meta["nodes"].values():
                binding = node.get("binding", {})
                if binding.get("kind") != "image":
                    continue
                asset = next(a for a in meta["source"]["assets"] if a["id"] == binding["asset"])
                original = decode(Image.open(BytesIO(base64.b64decode(asset["src"].split(",", 1)[1]))))
                filename = f"source-{binding['source']}-{width}.png"
                actual = decode(Image.open(studio / filename))
                if len(original) != 1 or actual != original:
                    raise ValueError("二维码与源图不符 " + filename)
                scans.append(
                    {"owner": node.get("owner"), "source": binding["source"], "width": width, "matches": True}
                )
    result = {"revision": snap.revision, "geometry": observations, "qr": scans}
    write(studio / "calibration.json", result)
    print(observations, len(scans), "QR checks")


if __name__ == "__main__":
    main()

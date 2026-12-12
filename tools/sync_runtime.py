"""Inline the canonical DOM contract into the isolated MAIN-world function."""

from pathlib import Path
import sys
import json, re

root = Path(__file__).resolve().parents[1]
contract = root / "skills/xiumi-native-layout/scripts/opslion_native/contract.js"
runtime = root / "plugin/blueprint-runtime.js"
start = "    // BEGIN shared native contract\n"
end = "    // END shared native contract"
settings = json.loads(contract.with_name("limits.json").read_text("utf-8"))
contract_text = contract.read_text("utf-8")
limits = "const limits = { " + ", ".join(f"{key}: {value}" for key, value in settings.items()) + " };"
contract_text = re.sub(r"const limits = \{[^}]+\};", limits, contract_text, count=1)
limits_file = root / "plugin/native-limits.js"
limits_module = "export const limits = Object.freeze(" + json.dumps(settings, separators=(",", ":")) + ");\n"
if "--check" in sys.argv:
    if contract.read_text("utf8") != contract_text or limits_file.read_text("utf8") != limits_module:
        sys.exit("Native limits are stale")
else:
    contract.write_text(contract_text, encoding="utf8", newline="\n")
    limits_file.write_text(limits_module, encoding="utf8", newline="\n")
text = runtime.read_text("utf-8")
a = text.index(start) + len(start)
b = text.index(end, a)
expected = (
    text[:a]
    + "\n".join("    " + line for line in contract.read_text("utf-8").strip().splitlines())
    + "\n"
    + text[b:]
)
if "--check" in sys.argv:
    if expected != text:
        sys.exit("Runtime contract is stale")
else:
    runtime.write_text(expected, encoding="utf-8", newline="\n")


# The SVG tool validates the same wire protocol when used on its own.
svg = root / "skills/xiumi-native-layout/scripts/svg"
if svg.is_dir():
    for name, src in (
        ("blueprint-core.mjs", root / "plugin/blueprint-core.js"),
        ("native-limits.js", limits_file),
    ):
        dest = svg / name
        if "--check" in sys.argv:
            if not dest.is_file() or dest.read_text("utf8") != src.read_text("utf8"):
                sys.exit("SVG validator is stale")
        else:
            dest.write_text(src.read_text("utf8"), encoding="utf8", newline="\n")

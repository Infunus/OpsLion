# 原生工作区与组稿代码

在 Skill 的 `scripts` 目录运行 `python -m opslion_native --help`。素材库发行包也带有同一份 SDK，可以从素材库根目录运行。组稿和校验建议使用 Python 3.10 以上。安装 Skill 的 `requirements.txt`，预览使用系统 Edge、Chrome 或 Chromium。其他位置通过 `OPSLION_CHROMIUM` 指定可执行文件，也可以运行 `python -m playwright install chromium`。

```bash
python -m opslion_native ingest --materials 原稿.docx --out 工作区
python -m opslion_native init --work 工作区 --library 素材库目录 --brand daxinke
python -m opslion_native inspect --library 素材库目录 --material C04-5 --tree --styles
python -m opslion_native run --project 工作区/project.json
python -m opslion_native preview --project 工作区/project.json --widths 320,375,414
python -m opslion_native locate --preview 工作区/preview --width 375 --x 110 --y 620
python -m opslion_native check --project 工作区/project.json --final --out 工作区/checks.json
python -m opslion_native export --project 工作区/project.json --out 工作区/article.xiumi.json
```

项目里的 `layout.py` 提供 `build(doc, library, project)`。调用 `library.instantiate(doc, id, occurrence=1)` 取得某次真实出现的部件。序号从 1 开始，同源实例各自的文字与图片 edits 在此时落实。使用 `doc.append(comp)` 挂在文章底部，或 `doc.append(comp, group)` 挂到内容区。先用 `root.find(kind="text", text_contains="…")` 查看候选，`.one()` 要求唯一。用 `root.at(["col1","items",0])` 从结构定位一次，后续持有返回的 NodeRef。多个相同的标题须结合父容器或来源位置定位。

`doc.insert(group, index, ref)`、`move(ref, group, index)`、`clone(ref)`、`remove(ref)`、`replace(old, new)`、`set_children(group, refs)`、`wrap(ref, wrapper, group)`、`unwrap(wrapper, group)` 可以组合使用。顶层的 group 用 None 表示。复制品拥有独立的对象和节点 ID。移走节点会保留 ID，删除会使引用失效。节点描述含来源版本、原生路径和层级。读取 `native_copy()` 可查看完整未知字段。

对于样式和来源，直接操作产生实际效果的层级。

```python
card = library.instantiate(doc, "C04-5")
doc.append(card)
note = card.find(kind="text", text_contains="名额有限").one()
doc.text(note, source="B00034", owner="student")
doc.style(note, "paragraph", **{"text-align": "left"})
doc.style(note, "style", fontSize="94%")
doc.style(card, "comp.style", marginBottom="12px")
```

`doc.text` 接受原稿出现 ID、可选 Unicode 字符区间 start/end、role、owner。必要改字加 `change` 和 `reason`，富文本可传带标记的 runs。程序以原稿 runs 重建正文。对象确认后，在相应 source block 写 owner，使用 `doc.image(ref, block_id, owner=...)` 绑定源图。`doc.relate(note, image, "qualifies")` 登记文字说明约束哪个入口。原稿标题如果已用在图文元信息里，在 `doc.exclusions` 登记对应 field 和 reason。材料解析提示的复核结论写在 `doc.resolutions`。

`with doc.edit_native(ref, reason="…") as tx` 开启可回滚事务。`tx.native()` 提供实际字典。移动已有对象可保留身份。新增对象用 `tx.clone(existing)` 或 `tx.adopt(native, origin=...)`。原生 ID 与工作区 ID 独立。带 refCompId 的跨组件引用可用 `doc.reference(ref, path, target)` 显式绑定。拆出带交互的部件时检查 link、animation、定位约束和父级资源，再在秀米核验。

`doc.freeze()` 固定正文、样式、来源和图文元信息。工作区的 `revisions/<revision>/document.native.json` 与 `document.meta.json` 成对存放，由 `project.json` 指向同一版本。重复运行 build 总从冻结基线或新稿开始。导入已经人工修改的稿件时，用新抓取包执行 `init --baseline 新抓取.xiumi.json`。局部修订脚本提供 `patch(doc, library, project)`，使用 `python -m opslion_native patch 修订.py --project 工作区/project.json --base 上轮revision`。

`check --draft` 可边排边查；正式校验另读当前预览与 `review.json`。审稿记录例见 [阅读与视觉复核](layout-audit.md)。完整演示脚本在 [联合辅导](../examples/joint-layout.py) 和 [自习室通知](../examples/separate-layout.py)。旧组稿单和 workplan 的参数仍见 [workplan](workplan.md)。


已有合用整稿时优先走[模板流程](template-layout.md)。SDK 的 init 指定 --baseline 时默认沿用原图文信息并保护结构和排版样式；用户明确要重排基线时可传 --reflow。新建项目默认静态。用户提供的基线含 SVG 时自动启用，可按[内置 SVG 指南](svg.md)处理图层和动画。无 SVG 基线时，用户要求 SVG 可传 --allow-svg；用户要求连模板自带 SVG 也排除时传 --no-svg。局部修订可在 patch 传一个或多个 --node 节点ID，工作区会比较范围外的内容，越界修改会在写入前被拒绝。

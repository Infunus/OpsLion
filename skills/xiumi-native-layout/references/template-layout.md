# 用已有整稿模板制作本期推送

栏目已有专用生成器时沿用其既有流程，例如 Hello Week 的原生模板、栏目结构和固定区块。普通模板以用户交来的模板、已明确属于本栏目的一套整稿或最新认可的成稿为视觉依据。只有零散素材、或用户仅说参考其风格时，才按素材库自由组稿。提供的模板含 SVG 时，按[SVG 排版与编辑](svg.md)检查和调整本期使用的效果。

1. 读完整原稿和模板。用原稿决定事件、事实、段落顺序和各类图文的归属。识别模板里的标题、栏目头、正文、图注、图框、分割线和落款。取用其配色、层级、段落和留白。栏目新稿可根据实际篇幅复制、调序、增减原有模块。若用户指定固定顺序或要求原位换文，在相应位置填写。
2. 运行随 Skill 提供的原模板工具。准备命令从实际模板生成完整组件和文字、图片字段目录。新一期按本期内容填写 composition.plan.json；只改已有稿时，从 layout.plan.json 开始，保留该稿已经填好的文字、图片、组件顺序和图文信息。每行按真实 source 和 slot ID 填值。普通替换保留原生文字标签和样式，同源组件可以独立复用。
3. 保留 Word 中的重点、图文对应和段落。多个格式片段各填对应槽位。需要按原文局部加粗时用 richText；表格用 nativeTables；只有实际出现裁切、遮挡或长文溢出时才针对该实例调整。详见[工作计划](workplan.md)、[段落排版](typography.md)、[局部加粗](emphasis.md)和[原生表格](native-tables.md)。内容与品牌按本期原稿填写，大信科稿使用本期栏目标题、明确署名、无末尾句号的摘要和品牌尾图。
4. 核对最终原生包、原图与正文，比较同一正文宽度的模板和成稿。关注长短文替换、段落换行、图片比例和文末。若用户要改已有成稿的某一处，对照原稿或最后一次秀米抓取，检查其他实例的文字、图片和样式。

```powershell
python scripts/native_packet.py prepare --template 模板.xiumi.json --materials 本期文案.docx --out 工作区
python scripts/native_packet.py build --template 工作区/template.xiumi.json --plan 工作区/composition.plan.json --materials 工作区/materials.json --out 本期.xiumi.json --audit-out 工作区/audit.json
python scripts/native_packet.py validate 本期.xiumi.json --images
```

build 默认保留原模板的原生组件、页面样式、原槽位和实例编辑记录。用户明确要求完全无 SVG 时传 --no-svg；含 SVG 的模板自动启用 SVG；静态模板需要按用户要求增加 SVG 时传 --allow-svg。已有 SVG 组件可以随原模板复用；仍可通过其原本的普通文字、配图槽位更新内容，保留原动画参数和图形。独立的源稿和加粗核对入口见[内容核对](content-fidelity.md)。无品牌新稿可用 --brand none。发布和人工保存按本次实际完成的范围说明。

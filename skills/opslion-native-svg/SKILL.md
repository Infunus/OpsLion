---
name: opslion-native-svg
description: 仅在用户明确要求使用、制作或修改 SVG 时，编辑 OpsLion 秀米原生稿件中的 SVG 动画、图集与热区。
metadata:
  version: "1.0.1"
---

# 秀米原生 SVG

用户明确提出 SVG 需求或点名本 Skill 时使用。普通推送排版和原样沿用模板自带的 SVG 由通用排版流程处理。

交付本期可导入秀米的 `.xiumi.json`。把用户提供的插件抓取包和素材作为输入，保留正文、图文信息、其他组件和素材的对应关系。输入包使用 `schema=xiumi-bridge/v4` 和 `mode=native-layout`。脚本需要 Node.js 18 或以上，无第三方依赖。以下命令从本 Skill 所在目录运行。

## 改已有动画、图片或图集

1. 运行 `node scripts/svg.mjs inspect 稿件.xiumi.json` 列出实际使用的 SVG 模块。用正文位置找到目标，再运行 `node scripts/svg.mjs inspect 稿件.xiumi.json 模块ID` 查看分层、动作、参数和原值。正文位置从 1 起算；写计划时用返回的 `entry`（详情中为 `id`）和原样复制的 `path`。
2. 写修改清单并运行 `node scripts/svg.mjs apply 稿件.xiumi.json 修改.json 成稿.xiumi.json`。清单示例见[参数与素材](references/native-effects.md)。一处组件在同稿复用时，按本次出现的 ID 改动。给出的素材替换到相应图层；点击前的封面、展开后的内容图、透明热区分别定位。
3. 对成稿再次运行 `inspect` 核对修改项。若用户提供了可操作的秀米编辑页，可将成稿导入另一份空白图文，打开「预览」测试点击前后、下方正文是否移动，以及第二次点击是否符合设计。报告实际测试过的环境。

## 给现有稿件新增点击展开

现有稿件可以完全没有 SVG。用封面图、按阅读顺序排列的展开图片和封面实际宽高填写配方。例如封面宽 900、高 600：

```json
{
  "size": [900, 600],
  "cover": "封面.png",
  "panels": ["活动介绍.png", "报名方式.png"],
  "fade": 0.5,
  "expand": 1.2
}
```

运行 `node scripts/svg.mjs reveal 稿件.xiumi.json 配方.json 成稿.xiumi.json`。脚本追加一组原生组件；可选 `after` 指定排版包 `nativeLayout.sequence` 中已有的模块 ID，将组件插在它后面。点击封面后依次淡出并展开内容，一次阅读中触发一次。需要重复收起、分支选择或多层路径动画时，从具有相应效果的秀米素材抓模板，保留其触发关系，再调整内容和时序。

## 文件选择

用插件的「抓取并下载 .xiumi.json」取得可编辑的原生组件。用户提供独立 `.svg` 或 `.dom.json` 作为效果参考时，读取其中的图层、触发关系和动画时序，并在目标稿件中选用相应原生组件实现。成稿通过插件的「导入」写入空白秀米图文。

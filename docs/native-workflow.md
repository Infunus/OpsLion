# OpsLion 原生排版完整流程 3.0.1

把整个 ZIP 解压后，从 `skills/xiumi-native-layout/SKILL.md` 开始。Hello Week 沿用随包的专用 Skill 和原生成器；其他已有本期适用的完整模板时，从 skills/xiumi-native-layout/references/template-layout.md 走原模板流程。只有素材库或用户要求重新设计时，再从原生工作区自由组稿。默认使用静态部件，只有用户明确需要 SVG 时才启用配套 SVG Skill。完整模板自带的 SVG 可以随原稿原样沿用。浏览器插件为 1.6，导入协议为 xiumi-bridge/v4。

用现成模板时，原生结构与秀米画面的实测对照见 [已有模板与 SVG](验收/已有模板与SVG.md)。

## 读懂这次变化

1. 先读 `案例/旧版对照/用户反馈/反馈原文.txt` 和三张截图，再看 `案例/联合辅导/brief.md`。原件、旧组稿单和读者提出的问题可以逐项对照。
2. 打开 `案例/联合辅导/studio/studio-375.png` 阅读秀米实际画面。局部可打开 `studio/说明与下一区域-375.png`。工作区中的 `article.xiumi.json` 是对应的可编辑导入包。两组报名入口共框，讲师报名独立，学生规则紧随学生二维码。原稿中的排版、审核占位符仍待编辑填写。
3. 打开 `案例/自习室通知/studio/studio-375.png` 查看反向样本。预约和候补分时办理，各自保留标题与条件，正文用白底。该案例是开发用示例。
4. 阅读两个工作区的 `layout.py`、`review.json` 和 `checks.json`。相同引擎可以产生不同的分组和视觉层级。源素材查 `material-library/index.html`，API 查 `skills/xiumi-native-layout/references/native-sdk.md`。
5. `设计依据/` 保留了实施建议原文。实际行为、技术验收和已知边界记在 `验收/实施与验证.md`。打开 `验收/匿名对照/匿名读图.html` 可边看图边记读者答案、偏好、需修改之处和实际用时，下载的记录可按版本与实验数据匹配。

## 做一篇新稿

将当前文案、配图和栏目要求交给 AI。AI 先辨认本期模板。已有模板时按本期文案套用原组件并与模板同宽对照；自由组稿时写 Python 脚本拆用库中部件，并看全文、连续视口和接缝。最先交付的是 `.xiumi.json`。工具的工作目录、调试材料和审稿记录供复现与修订时使用。

大信科项目在包中明确填写作者、用「栏目丨标题」格式、摘要末尾省略句号并保留尾图。用其他品牌时传自己的配置；无品牌用 `--brand none`。插件按包内署名填写。用户只改某一段时，以已认可版本为基线。工程示例可在副本中重跑。

## 本机运行

在解压根目录安装 `skills/xiumi-native-layout/requirements.txt` 中的 Python 依赖。使用专用的 Hello Week 时，其依赖在 skills/opslion-hello-week/requirements.txt。动态预览使用本机 Chromium、Chrome 或 Edge。可用 `OPSLION_CHROMIUM` 指定浏览器。以下命令以 PowerShell 为例。

```powershell
python -m pip install -r skills/xiumi-native-layout/requirements.txt
$env:PYTHONPATH = (Resolve-Path 'skills/xiumi-native-layout/scripts').Path
python -m opslion_native check --project '案例/联合辅导/project.json' --final
python -m opslion_native export --project '案例/联合辅导/project.json' --out '联合辅导演示.xiumi.json'
```

运行 `python -m opslion_native run --project 项目目录/project.json` 会从工作区基线重新组稿并生成新版本。新版本的预览、审稿及最终校验须随之更新。在 `preview/index.html` 可改变窗口宽度检查动态排版。`studio/` 中是相应版本、宽度下的官方前端实测截图与节点坐标。云端保存状态在验收记录中另列。

分享前可在解压根目录运行以下命令。工具会在新的临时目录里解压指定的 ZIP，正式导出两份案例，各重建两次，再回放完整素材库和历史组稿单。

```powershell
python tools/verify_native_release.py --archive "..\OpsLion_vNext_3.0.1_完整流程.zip" --out "移交复验.json"
```

## 导入秀米

在 Chrome 或 Edge 的扩展管理页加载解压后包含 `manifest.json` 的 `plugin` 目录。打开秀米空白图文，在扩展面板选择 `.xiumi.json` 并导入。图文信息按包内字段填写，已保存的空白稿可在导入后自行保存。扩展面板也可下载当前稿件的只读节点诊断，供定位问题。


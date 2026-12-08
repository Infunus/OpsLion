已有适用整稿时走[模板流程](../skills/xiumi-native-layout/references/template-layout.md)，自由组稿见[素材库说明](AI.md)与[原生 SDK](../skills/xiumi-native-layout/references/native-sdk.md)。以下命令也可用于旧清单与素材采集。

# 秀米素材库

成品包解压后，打开 `index.html` 选样，或将整个 ZIP 和文案交给 AI。AI 可以用原生 SDK 查看整稿和部件，按正文关系编写组稿代码并检查成稿。命令和完整示例见 [AI.md](AI.md)。

## 更新通用模板

采集需要 Node.js 20+、Playwright 和装在本机的 Edge。若从已有项目使用 Playwright，可将 `OPSLION_PLAYWRIGHT` 指向该模块的 `index.mjs`。命令在本目录运行。

```sh
node collect.mjs cache
node build-public.mjs cache library
python cache-images.py library
```

`selection.json` 给出基础用途和模板栏标签，每项从新旧模板中选出最多两种不同结构。`activity-selection.json` 收录活动模板，`popular-selection.json` 收录从热门标签挑选的模板。两份清单均记录用途和视觉风格。采集时可以在缓存目录后追加要更新的秀米标签名。给已有成品库增补模板时，运行 `node build-public.mjs cache library --extend`，再运行图片缓存和栏目构建命令。预览图使用原有模板渲染内容生成。

## 加入栏目样稿

在栏目稿件的秀米编辑页点击运营狮的「抓取并下载 .xiumi.json」。把要收录的稿件和要拆出的组件写进本地清单：

```json
[{"id":"C01","file":"周报.xiumi.json","column":"周报","label":"周报整稿","style":["简约"],"parts":[["章节标题",[0]],["正文卡片",[1,"col1","items",0]]]}]
```

路径从原生包 `blueprint.modules` 起算。运行 `python build-columns.py library 清单.json`，生成整稿、独立组件、综合索引和离线浏览页。只构建通用库时，清单使用空数组 `[]` 即可。

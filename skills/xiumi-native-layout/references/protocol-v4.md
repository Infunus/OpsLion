# xiumi-bridge/v4 原生文件协议

## 协议基准

协议字段依据原生抓取与导入实现核对，相关文件：
`manifest.json`, `popup.js`, `bridge-import.js`, `blueprint-core.js`, `blueprint-runtime.js`, `save-new-article.js`, `page-runtime.js`, `payload.js`。

本 Skill 以文件协议与字段能力判断兼容性，不绑定浏览器插件版本。旧版 HTML 模板 `opslion-template/v2`、HTML 成稿 `xiumi-bridge/v3` 均不是本版原生工作流。插件可兼容旧 HTML 包，但本 Skill 不自动降级到 HTML。

## 文件结构

```json
{
  "schema": "xiumi-bridge/v4",
  "mode": "native-layout",
  "title": "成稿标题",
  "nativeLayout": {
    "schema": "opslion-native-layout-plan/v1",
    "blueprint": {
      "schema": "opslion-native-blueprint/v1",
      "adapter": "xiumi-v5-model/0.6.0",
      "source": {"paperId":"真实已保存的数字稿件 ID","url":"真实秀米来源地址"},
      "modules": ["实际原生组件树对象（不是 HTML）"],
      "pageStyle": {"fontSize":"14px"},
      "slots": [{"id":"t:[0,...]:0","kind":"text","module":0,"path":[0,"..."],"run":0,"original":"旧文字"}]
    },
    "sequence": [{"id":"模块唯一名称","source":0,"edits":{"t:[0,...]:0":"新文字"}}]
  }
}
```

上例中的 `"..."` 仅为说明，**不可照抄成真实可导入模板**。`blueprint.modules` 必须来自用户插件抓取的真实树，包含 `_comp`、`colN`、`items`、`txt1`、`img1` 等未知结构，按原样保留。

## 原生文字与图片

- **文字**：`slot.kind=text` 的 `path` 指到 `type=text` 的 cell，含 `cell.text` 富文本 HTML 字符串；`run` 是该 HTML 解析树中一个实际文字节点的编号；`original` 是其旧值。编译 plan 后通过 `edits[slot.id]="纯文字"` 替换文本节点。插件保留行内元素壳，换行转换为 `<br>`。不可将完整任意 HTML 当纯文字写入。
- **图片**：`slot.kind=image` 的 `path` 指到 `type=image` 的 cell，并指明其 `src/url/uri/imageUrl/imageURL` 字段。`edits` 可以是完整有效的公开 HTTP(S) URL，或 `data:image/png|jpeg|gif|webp|avif;base64,...`。大小分流不改变协议：小图直接进入原生组件，大图由支持此策略的插件自动上传图库并用有效 URL 替换 Data URI；现有地址直接复用。格式兼容见 `materials.md`。
- **原生文字设置（已核对用户抓取实例）**：秀米“首行缩进”写在文字 cell 的 HTML 段落 `<p style="text-indent: 2em;">`；“西文打断”写在同一 cell 的 `constraint.wordBreakMode="breakAll"` 以及段落 `<p style="word-break: break-all;">`。两项都不应凭空改成外层文字 `style.textIndent`。支持 v4 原生协议的导入端 文本 `edits` 只替换 DOM 文字节点，因此保留原生 `<p>` 标签及其属性；Skill 的 `textFormatting` 会制作实例级变体再替换文字。
- **页面样式**：`blueprint.pageStyle` 原样保留，除非用户要求确切改变全文背景、字号等。排版常见修复集中在单个组的 `style`，不在这里改。
- **编排**：同一 `source` 可以多次出现在 `sequence`，每个实例有独立 `id`、`edits`；每次导入插件会复制组件树并递归生成新 UUID。

## 插件实际限制

来自 `blueprint-core.js` 和 `blueprint-runtime.js`：

- 捕获模块数 1–500；编辑槽位至多 15000；最终顺序模块数 1–1000。
- 原生模板、展开组件及文本/图片编辑值**不按 JSON 字符数、Base64 字符数或单模块文字字符数拒绝导入**。插件对大请求与大抓取结果使用 768 KiB 级分片传输（分片长度不是模块上限）；大小分流阈值仅用于选择上传路径，不是拒绝导入的限制。
- 图片编辑值的 Data URI 允许 PNG/JPEG/GIF/WebP/AVIF；协议支持不等于秀米保存兼容。按材料规则处理静态 WebP 等不兼容格式，保持分辨率与动画。服务器可能存在独立限制。
- 来源必须是**已保存的数字 ID 稿件**；目标不能是来源稿件；目标必须空白。新建但未保存的空白图文可以导入。
- 扩展在当前秀米 v5 编辑模型中插入组件，若目标是未保存新稿，会通过 `onBtnClickSave()` 尝试保存并得到 ID。已经保存的空白稿导入后不强制保存。
- 目标策略扫描最终实际使用的 `type=image` 节点，包括未修改的模板内嵌图；已有 URL 不重复上传，小图直插、大图自动入图库，同一素材去重。大图上传失败时应在正文写入前中止并报告具体原因，不丢图、不以空地址继续。本次配套插件按最终组件树内嵌 Data URI 的字符总量分流，重复出现按次数计入预算；超过预算时从占用最大的图片开始上传，同一素材只上传一次。该预算不用于拒绝导入。
- 插件保留组件数量、嵌套层数、危险属性及图片来源格式校验；Skill 材料提取器仍保留 ZIP 解压上限（总展开量 256 MiB、单文件 64 MiB）及像素数安全检查。这些是结构与资源安全限制，不是模块字节数/字符数上限。
- 编辑器接口是秀米内部接口，不承诺所有未来版本恒定。

## 验证边界

本 Skill 的本地 Python 工具可核验 JSON、模块引用、路径、图片与原生样式修改，**不能替代秀米渲染器**。原生结构能够被插件接受 ≠ 成稿在微信手机端像素级完整。要证明裁切修复，需要查看真实渲染，条件允许时检查保存重开。

## 原生表格（v2.4.5）

来源组件必须具有 `tplId=paper-cp:layout/classic-table-normal`，其 `classicTable1` 为 `type=classic-table`，含 `thead`、`items` 行及 `tds` 单元格。表格里的文本是嵌套 `type=text` 富文本 cell，不是一个普通 HTML 表格字符串。Skill 新增编排项 `nativeTables` 与导入辅助程序 `scripts/import_native_table.py`，仅复制真实抓取组件、扩展其行并重建新模块的 slots，具体见 `native-tables.md`。纵向 `rowSpan` 合并及缺少真实父容器的滚动布局不自动假造；生成结果需手机视口与真实秀米检查。

## 图文基本信息自动填写（v2.4.8）

用 `xiumi-bridge/v4` 导入包的顶层可选字段 `article` 表示秀米编辑器的基本信息，和正文 `nativeLayout` 完全独立：

```json
"article": {
  "title": "活动预告丨本期活动标题",
  "summary": "本期活动围绕有关主题展开交流，介绍活动安排与参与方式。",
  "author": "大信科",
  "sourceUrl": ""
}
```

- AI 应依据用户本期文案/明确要求填入标题、摘要、作者、原文链接；**不能从参考模板直接照搬旧标题、旧作者、旧摘要和旧链接**
- 作者统一「大信科」，原文链接默认留空；不编造活动信息。AI 根据本期原文写一句适合分享的简短摘要（建议 15–30 字）
- 在 `composition.plan.json` 顶层设置 `article`。`native_packet.py build` 会将它写到输出文件顶层并校验。当未指定 `article.title`、但 `plan.title` 相比源模板变化且符合「栏目丨标题」结构时，自动将其作为本期标题；其他字段不继承旧模板，作者为「大信科」，链接默认空
- 支持本功能的插件会在正文插入后、保存前自动填写 `input.title`、`textarea.desc`、`input.author` 和 `input.link`。旧导入包没有 `article` 时，新版插件仍会默认填写「大信科」并清空原文链接，但不会自动猜测标题或摘要；旧插件会忽略 `article`
- 封面图有独立的秀米图库选择流程，本次不自动配置；标题等字段填写成功也不代表最终服务器已成功保存，仍须检查秀米编辑器及保存状态

### 大信科统一图文信息规范

- **标题：** 以本期原始文案提供的标题为准，最终必须写成 `栏目丨具体标题`。分隔符只能是汉字 `丨`（U+4E28），不可用 ASCII `|`、全角 `｜` 或其他竖线；构建时会自动规范常见错字形。没有可靠栏目/主标题时不要杜撰，应在工作计划中确定正式题名
- **作者：** 新生成推送统一写 `大信科`；构建器强制设置，不沿用抓取的参考稿作者。插件对旧版导入包也会按此默认填写
- **原文链接：** 默认留空，不沿用旧稿原文链接。只有用户明确要求添加特定有效 URL，才传入 `sourceUrl`。构建器默认输出 `sourceUrl:""` 以清除编辑器中可能残留的旧链接
- **摘要：** 根据本期文案写一句信息明确、内容忠实、适合微信分享的简短介绍；不要硬套标题、模板摘要或扩写未经证实的事实。摘要由使用 Skill 的 AI 编写，插件只负责准确回填，不做截句或自动摘要

示例（文案标题误用全角竖线，成稿会纠正为 `丨`）：

```json
"article": {
  "title": "活动预告｜遇见更好的自己",
  "summary": "本次活动将围绕相关主题展开分享与交流，欢迎同学们参与。"
}
```

成稿输出会规范标题并补全 `author:"大信科"`、`sourceUrl:""`。没有显式来源时不可编造原文链接。注意：输入的摘要示例仅作结构说明，生成时必须根据真实文案编写。

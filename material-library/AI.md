# 用素材库制作秀米图文

先完整读原稿，写下读者任务和对象归属。在 index.html 看栏目整稿、候选素材及原图，按 index.json 的 ID 取用。正文的阅读顺序由本期内容决定。真实样稿的局部部件、装饰和样式都可以拆开重组。

若本期已有完整模板，可直接从本库根目录用 python native_packet.py prepare 和 build 按原模板组稿，步骤见配套 Skill 的 references/template-layout.md；例如已有栏目固定模板时沿用其整稿组件。只有素材库或被要求重新设计时，在 Python 原生工作区组稿。普通组稿默认静态。用户要求 SVG 或提供的模板含 SVG 时，使用原生排版 Skill 的 `references/svg.md`。库根目录带 opslion_native，运行 python -m opslion_native --help 查看入口。用 ingest 读取 Word 和图片，init 建立工作区，inspect --material ID --library . --tree --styles 查看真实节点。layout.py 通过 Library.instantiate 取部件，使用 Document 的树操作、文字与图片绑定或原生事务组稿。实例化后即可访问未登记为独立素材的内层组件。

用 run 执行组稿，用 preview 生成当版可重排的预览与定位图。先看全文，再连续读每个入口及其上下文，比较规则和二维码的归属、标题职责和整体留白。必要时调整后重新看图。check --final 通过后 export 交付。完整操作见配套 xiumi-native-layout Skill 的 references/native-sdk.md。

按用户要求从静态素材新增 SVG 时，组稿命令可传 --allow-svg。用户提供的含 SVG 整稿走原模板流程时自动启用。仅从库里挑素材时默认静态。组稿单写 allowSvg=false 可指定完全静态。

旧清单可用 python library.py compose 组稿单.json -o 成稿.xiumi.json。它适合直接复用整块及重放既有稿件。library.py search 和 inspect 继续支持按类别选材和查看旧字段编号。

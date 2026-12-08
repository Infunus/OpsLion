# 阅读与视觉复核

用当前 revision 生成 preview。打开 index.html 可以实时改变宽度。manifest.json 记录实际正文宽度、全文、缩略图、连续分屏和接缝，每个宽度另有节点与资源报告。按截图中的正文坐标运行 locate 可列出该点上的部件及其容器。节点 ID 可回查来源和最终原生路径。

第一遍只看图和读者任务，先记录自己看到的章节、入口、条件与说明归属，再看原稿和组稿理由。常用宽度发现问题后再核对窄屏与宽屏。对归属混淆、二维码错配、视觉重量和标题标点，分别指出是哪一条边界、哪句话或哪个对象产生了影响。重复卡片与白底正文可以有合理用途。修订后检查当版证据和相邻区域。

在工作区写 review.json。reading 填读图所得的具体结论。findings 中的 evidence 是相对工作区的图片路径。已解决的问题使用 resolved 和真正复核过的 verifiedRevision。有依据保留的用 retained 并写 decision，尚未验证的外部环节单列说明。以下为字段示意。

```json
{"revision":"当前 revision","reading":"两种报名对象各有标签，分组人数说明紧跟学生二维码。","findings":[{"id":"R1","status":"retained","nodes":[],"evidence":"preview/screen-375-01.png","observed":"开场说明占据第一屏","decision":"读者需先辨认课程与参与范围"}]}
```

离线覆盖按节点记录。supported 表示已映射的常用结构和样式，approximate 表示有近似，unsupported 表示需在秀米查看。父级不确定性传给子节点。编辑器抓取的当前截图可作为相应宽度和版本的画面证据。先核对正文是否完整、错码和遮挡，再做风格判断。最终导出与预览从同一冻结版本读取。

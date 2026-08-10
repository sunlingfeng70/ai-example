# Issue 跟踪器:本地 Markdown

本仓库的 issue 和 spec 以 markdown 文件的形式存放在 `.scratch/` 下。

## 约定

- 一个功能一个目录:`.scratch/<feature-slug>/`
- spec 是 `.scratch/<feature-slug>/spec.md`
- 实现 issue 一张单子一个文件,路径为 `.scratch/<feature-slug>/issues/<NN>-<slug>.md`,从 `01` 开始编号——绝不要把多张单子合并到一个文件里
- 分类状态记录为每个 issue 文件顶部附近的一行 `Status:`(角色字符串见 `triage-labels.md`)
- 评论和对话历史追加到文件底部的 `## Comments` 标题之下

## 当某个技能说"发布到 issue 跟踪器"时

在 `.scratch/<feature-slug>/` 下新建一个文件(目录不存在则创建)。

## 当某个技能说"取出相关单子"时

读取所引用路径上的文件。通常用户会直接把路径或 issue 编号给你。

## 寻路(Wayfinding)操作

由 `/wayfinder` 使用。**地图**是一个文件,每张单子对应一个**子**文件。

- **地图**:`.scratch/<effort>/map.md` — 正文包含 Notes / Decisions-so-far / Fog 三部分。
- **子单子**:`.scratch/<effort>/issues/NN-<slug>.md`,从 `01` 开始编号,问题写在正文里。一行 `Type:` 记录单子类型(`research`/`prototype`/`grilling`/`task`);一行 `Status:` 记录 `claimed`/`resolved`。
- **阻塞**:顶部附近的一行 `Blocked by: NN, NN`。当它列出的每个文件都是 `resolved` 时,这张单子才解除阻塞。
- **前沿(Frontier)**:扫描 `.scratch/<effort>/issues/`,找出仍未关闭、未被阻塞、且未被认领的文件;编号最小的优先。
- **认领**:动手之前先把 `Status:` 设为 `claimed` 并保存。
- **解决**:把答案追加到 `## Answer` 标题之下,把 `Status:` 设为 `resolved`,然后把一条上下文指针(要点 + 链接)追加到 `map.md` 的 Decisions-so-far 里。

# 领域文档

工程类技能在探索代码库时,应当如何使用本仓库的领域文档。

## 开始探索之前,先读这些

- 仓库根目录的 **`CONTEXT.md`**,或者
- 仓库根目录的 **`CONTEXT-MAP.md`**(如果存在)—— 它会指向每个上下文各自的 `CONTEXT.md`。与当前话题相关的都要读。
- **`docs/adr/`** —— 读那些涉及你即将动手区域的 ADR。在多上下文仓库里,还要看 `src/<context>/docs/adr/` 下按上下文划分的决策。

如果这些文件不存在,**静默继续**。不要指出它们缺失,也不要一上来就建议创建。`/domain-modeling` 技能(可经由 `/grill-with-docs` 和 `/improve-codebase-architecture` 进入)会在术语或决策真正被确定下来时惰性地创建它们。

## 文件结构

单上下文仓库(多数仓库):

```
/
├── CONTEXT.md
├── docs/adr/
│   ├── 0001-event-sourced-orders.md
│   └── 0002-postgres-for-write-model.md
└── src/
```

多上下文仓库(根目录存在 `CONTEXT-MAP.md`):

```
/
├── CONTEXT-MAP.md
├── docs/adr/                          ← 系统级决策
└── src/
    ├── ordering/
    │   ├── CONTEXT.md
    │   └── docs/adr/                  ← 该上下文特有的决策
    └── billing/
        ├── CONTEXT.md
        └── docs/adr/
```

## 使用术语表里的词汇

当你的产出要给某个领域概念命名时(issue 标题、重构方案、假设、测试名),使用 `CONTEXT.md` 中定义的术语。不要漂移到术语表明确排除的同义词上。

如果你需要的概念还不在术语表里,这本身就是个信号——要么你在生造这个项目并不使用的说法(该重新考虑),要么这里确实有个缺口(记下来交给 `/domain-modeling`)。

## 指出与 ADR 的冲突

如果你的产出与某条既有 ADR 相矛盾,要明确地摆到台面上,而不是悄悄覆盖它:

> _与 ADR-0007(event-sourced orders)相矛盾——但值得重新讨论,因为……_

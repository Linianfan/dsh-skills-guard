---
name: skills-guard
description: 智能技能路由与按需生命周期管理指南（skill_load_compact / skill_unload / skill_search）。当需要按需精简加载大体积 SKILL.md、中途卸载已完成的技能作用域、检索未列出技能，或调优与验证路由词表时使用。
---

# Skills Guard 按需加载与生命周期协议

## 1. 何时加载 / 不强行加载

- **命中提示时按需加载**：收到 `[skill-route]` 或 `[plugin-route]` 时，先看提示关键词；若确实对口，优先调 `skill_load_compact(name="...")` 获取精简版（核心步骤 + 章节目录，默认 `<= 3.6 KB`，大技能可省 70%–96% 上下文）。
- **只拉需要的章节**：需要完整细则时用 `skill_load_compact(name="...", mode="section", section="<标题>")` 或 `mode="ref", ref="<相对路径>"`，避免一次性灌入整份长手册。
- **未命中不硬选**：简单问答、单行微改或无关任务无需凑技能；确实不确定时调 `skill_search(query="...")` 检索。若决定跳过已命中项，可在回复首行简写 `技能：无（<原因>）`。

## 2. 动态卸载（防串台 & 省 Token）

- **阶段切换即卸载**：某一阶段（如排查、规划、改稿）完成后，立即调 `skill_unload(names=["<skill>"])` 退出其作用域，避免旧规则影响下一阶段。
- **全清**：进入全新子任务可传 `skill_unload(all=true, reason="phase switch")`。
- **`unloadMode` 选择**：
  - `turn`（默认）：本地/低成本场景跨轮自动将旧技能正文换为短桩，最大化省 Token；
  - `explicit`：云端长对话优先保 Prompt KV Cache 时开启，仅在显式调用 `skill_unload` 时才替换短桩。

## 3. 配置与词表调优

- 用户级配置文件：`~/.dsh/skills-guard.config.json`（支持 `unloadMode`、`pinnedSkills`、`globalRules`、`compactMaxBytes`、`filterMissingSkills` 与 `router.minScore`/`topN`/`routers`）。
- 触发词表条目支持 `needs`（场景同现门）、`anti`（负向排除门）、`refOf`/`refPath`（子参考定位）与短 ASCII 词边界。修改词表无需重启 DSH，保存后下一轮生效；每次改动后务必跑路由回归集验证精度与召回。

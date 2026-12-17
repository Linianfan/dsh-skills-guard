<p align="center">
  <img src="assets/icon-180.png" width="96" height="96" alt="dsh-skills-guard icon" />
</p>

# dsh-skills-guard

> DeepSeek Harness (`dsh`) 的**技能/插件路由 + 渐进式精简加载 + 动态生命周期卸载**插件与配套 Skill（零外部依赖、ESM、Node.js `>= 20`）。

[![CI](https://github.com/Linianfan/dsh-skills-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/Linianfan/dsh-skills-guard/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Linianfan/dsh-skills-guard)](https://github.com/Linianfan/dsh-skills-guard/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)

---

## 1.0.1 路由修复

- 在宿主发出 `agent/inbox/claimed` 时读取用户输入，让首个请求就能带上路由提示。兼容只提供 `user/message` 的宿主，实际注入时机取决于宿主事件顺序。
- 过滤系统上下文和已注入的提示，按会话处理新消息。多个参考页指向同一技能时合并展示，保留参考路径。
- 复用已编译的触发词和匹配规则。词表更新时重新加载，读取失败时沿用该路径缓存的有效版本。没有可用缓存时跳过对应路由。
- 使用源码版升级时，在仓库目录执行 `git pull --ff-only` 和 `node install.mjs --profile desktop`，然后重启 dsh。安装器保留已有配置和触发词表。

## 为什么需要它

1. **防遗忘也防硬凑**：仅靠系统提示里几十上百个技能目录，模型常遗漏专用流程或随意乱选；通过触发词表 + 场景同现门（`needs`）+ 负向排除门（`anti`），仅在高置信度时向模型精确提示 1 条 `[skill-route]` / `[plugin-route]`。
2. **源头省 Token + 保护 Prompt KV Cache**：传统守卫把 50–80 KB 的长 `SKILL.md` 全量灌入对话再跨轮抹掉；`dsh-skills-guard` 新增 **`skill_load_compact`**，在加载时直接按 UTF-8 字节预算提炼核心规则 + 章节目录（长手册体积压缩 **90%+**），并支持 **`unloadMode: "explicit"`** 保护云端 Prompt KV Cache。
3. **动态作用域卸载与多会话隔离**：提供 `skill_unload`（支持指定名称与 `all: true`）及 `turn` 模式下的自动跨轮替换短桩，按会话独立隔离状态，同时准确追踪 `run_code` 嵌套调用（`tool/ptc-dispatch`）。

---

## 与旧版 v0.4 架构对比

| 维度 | v0.4.x | v1.0.1（本仓库） |
|---|---|---|
| 加载粒度 | 依赖宿主整本读入 | **`skill_load_compact`**（`compact` / `section` / `ref` / `full`），源头压进 `<= 3.6 KB` |
| 未知技能检索 | 无 | **`skill_search`** 关键词匹配本地 `~/.dsh/skills` 与 `~/.agents/skills` |
| 路由精确度 | `needs` + 词长加权 + Hub 降权 | 新增 **`anti` 负向排除门** + **短 ASCII 词边界** + 可选 `filterMissingSkills` |
| 卸载策略 | 仅固定跨轮卸载 | 可配 **`unloadMode: "turn" \| "explicit"`**（本地极限省流 vs 云端保 KV 缓存） |
| 个人规则解耦 | 源码硬编码规则与路径 | 全部抽离至 `~/.dsh/skills-guard.config.json`（热重载，开源包 0 硬编码） |

---

## 目录结构

```text
dsh-skills-guard/
├── index.js                 # Cordis 插件入口（生命周期钩子 + 3 个隔离注册工具）
├── route.js                 # 技能触发词路由器
├── route-plugins.js         # 插件/MCP 触发词路由器
├── lib/
│   ├── routing.js           # 两套路由共用的词表缓存、文本归一化和匹配规则
│   ├── config.js            # ~/.dsh/skills-guard.config.json mtime 缓存加载器
│   ├── extractor.js         # Markdown 分段提炼、字节预算裁剪、路径穿越拦截
│   └── inventory.js         # ~/.dsh/skills 与 ~/.agents/skills 目录扫描与检索
├── skills/
│   └── skills-guard/
│       └── SKILL.md         # 配套 Agent 行为准则手册
├── examples/                # 脱敏示例配置与词表模板
├── assets/
│   └── icon-180.png         # 插件市场卡片图标（180×180）
├── test/                    # 独立运行的路由、生命周期和性能测试
├── install.mjs              # 一键安装器（支持 --dry-run / --doctor / --profile）
└── cordis.patch.yml
```

---

## 快速安装

要使用主分支的最新修复，请选择方式三。npm 和 GitHub Releases 的版本以各自的发布记录为准。

### 方式一：通过 DSH CLI / npm 安装（推荐）

```bash
# 安装插件本体到指定 profile（如 desktop / web）
dsh plugin --profile desktop add dsh-skills-guard

# 可选：同步安装配套 Skill（skills-guard）与默认配置
npx -y dsh-skills-guard --skill-only
```

### 方式二：通过 GitHub Release `.tgz` 安装

前往 [GitHub Releases](https://github.com/Linianfan/dsh-skills-guard/releases) 下载 `dsh-skills-guard-<version>.tgz` 后解压运行 `install.mjs`，也可以将下面的文件名换成下载包的实际名称，直接安装。

```bash
npm install -g "./dsh-skills-guard-<version>.tgz"
dsh-skills-guard --profile desktop
```

### 方式三：源码安装

```bash
git clone https://github.com/Linianfan/dsh-skills-guard.git
cd dsh-skills-guard

# 1. 先跑全部测试确认环境正常
npm test

# 2. 预览安装动作（不写入磁盘）
node install.mjs --dry-run

# 3. 安装插件、配套 Skill 与示例配置到 ~/.dsh
node install.mjs --profile desktop

# 4. 检查安装状态
node install.mjs --doctor
```

安装完成后重启 DeepSeek Harness 即可生效。

---

## 注册的工具面

| 工具 | 参数 | 作用 |
|---|---|---|
| `skill_load_compact` | `name`, `mode?` (`compact` \| `section` \| `ref` \| `full`), `section?`, `ref?` | 按需精简加载技能正文（默认 `<= 3.6 KB` 摘要 + 章节目录） |
| `skill_unload` | `names?`, `all?`, `reason?` | 中途将已完成技能的正文标记为卸载，下步发送前替换为短桩 |
| `skill_search` | `query`, `limit?` | 当不确定可用哪个技能时检索本地已安装技能库 |

---

## 配置说明（`~/.dsh/skills-guard.config.json`）

```json
{
  "minTools": 3,
  "stubMinChars": 800,
  "unloadMode": "turn",
  "compactMaxBytes": 3600,
  "pinnedSkills": [],
  "globalRules": [],
  "filterMissingSkills": false,
  "router": {
    "minScore": 6,
    "topN": 2,
    "families": [],
    "routers": []
  }
}
```

- **`unloadMode`**：
  - `"turn"`：非 `pinnedSkills` 且非本轮新加载的技能，在跨轮 `agent/pre-step` 时自动替换为短桩。
  - `"explicit"`：仅在模型显式调用 `skill_unload` 时替换，避免改写历史前缀导致云端 Prompt KV Cache 失效。
- **`pinnedSkills` / `globalRules`**：支持自定义跨轮保留技能和每轮前置轻量规则（`cleanUserText` 会自动剥离 `globalRules`，防止自触发死循环）。

---

## 许可

[MIT](./LICENSE)

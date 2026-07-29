# ASRP — AI Session Recovery Protocol

> *Like LSP for language servers, but for AI session continuity.*

一套开放标准协议，让所有 AI CLI 工具（Copilot CLI、Cursor、Windsurf、Cline 等）能够以统一格式保存和恢复工作会话。

**我们不做工具，我们做协议。**

## 问题

使用 AI CLI 工具时，系统重启或进程中断会导致项目上下文完全丢失。每个工具各自造轮子，互不兼容，恢复质量参差不齐。

## 解决方案

ASRP 定义：
- **统一 Checkpoint 格式** — JSON Schema 规范，所有工具通用
- **标准目录结构** — `~/.asrp/sessions/` 统一存储
- **恢复流程规范** — Detect → Present → Restore → Resume
- **合规测试套件** — 验证任何实现是否符合协议
- **参考实现 SDK** — TypeScript / Python / Go

## 文档

| 文档 | 内容 |
|------|------|
| [ASRP-SPEC.md](./ASRP-SPEC.md) | ⭐ 协议规范 + JSON Schema + SDK API |
| [PROPOSAL.md](./PROPOSAL.md) | 初始技术提案（背景参考） |
| [FEASIBILITY.md](./FEASIBILITY.md) | 可行性分析（资源/Token/并发） |
| [DISCUSSION-ROUND2.md](./DISCUSSION-ROUND2.md) | 实施细节讨论纪要 |

## 开发状态

🟢 **MVP 原型已跑通** — 已可扫描 Copilot CLI 的本地 session，并生成可直接粘贴回新会话的恢复上下文。

### 当前已验证能力

- `status`：扫描中断的 session
- `list`：列出全部 session 及状态
- `recover`：生成恢复上下文
- `recover --copy`：复制恢复上下文到剪贴板
- `inspect`：查看详细恢复信息
- **virtual agent handoff**：识别 `subagent.started/completed/failed`，记住多个 agent 谁完成了、谁失败了、谁需要接手
- `watch`：后台持续扫描并自动把恢复结果写到 `C:\Users\<you>\.asrp\recoveries\`
- **mindkeep 桥接**：`recover --mindkeep` 把恢复上下文作为 session recap 写进 [mindkeep](https://github.com/AllenS0104/mindkeep) 长期记忆（按 session 原始 cwd 落到正确项目）；`watch --mindkeep` 自动为每个新捕获的中断 session 落一条 recap

### Quick Start

> ⚠️ **尚未发布到 npm。** 下面的 `npm install -g` 命令在包正式发布后才可用（发布步骤见 [RELEASE.md](RELEASE.md)）。当前请使用下方「从源码本地开发」方式。

发布后（规划中）：

```bash
npm install -g asrp-cli
asrp doctor     # 一键自检环境是否就绪
asrp status     # 扫描中断的 session
```

从源码本地开发（当前推荐）：

```bash
git clone https://github.com/AllenS0104/ai-session-auto-recovery.git
cd ai-session-auto-recovery
npm install
npm run build
npm link

asrp doctor
asrp status
asrp list
asrp list --full
asrp recover <session-id> --copy
asrp export <session-id> -o session-backup.json
asrp watch --interval 30
asrp start --interval 30
asrp bg-status
```

> 💡 第一次使用先跑 `asrp doctor`：它会检查 Node 版本、Copilot session 目录、恢复产物目录可写性、剪贴板与 mindkeep 桥接是否可用，并给出 ✓/!/✗ 诊断（`!` = 可选项未就绪、不阻塞；`✗` = 必须修复）。

> 💡 `recover` / `inspect` 的参数既可以用 session 的 **hash 前缀**（如 `5b82ff55`），也可以直接用**项目文件夹名**（如 `asrp recover W-pilot`）。`list` 现在以文件夹名为主标识显示，因为大多数 session 没有 summary；每行下方还会显示该 session 的**具体位置**（工作目录，`~` 代表 home，过长路径会中间省略），加 `--full` 可显示完整路径并额外列出 `~/.copilot/session-state/<id>` 的 session 数据目录。`recover` 是**只读回顾**：读取 Copilot 已落盘的数据重建现场，不改动、不覆盖任何原始 session。

### 导出为 ASRP 标准包（Export / Backup Mode）

把一个 session 导出成**可移植、跨工具**的 ASRP 标准包（JSON），便于备份、分享、迁移，也是「工具 → 协议」的落地载体：

```bash
asrp export <session-id> -o session-backup.json   # 写入文件（已存在需加 --force 覆盖）
asrp export                                        # 不带参数：优先当前目录的中断 session，否则回退到最近改动的 session（自动选择结果打印到 stderr）
asrp export <session-id>                           # 省略 -o：直接打印到 stdout
asrp export <session-id> --source-tool cursor      # 覆盖 source_tool 标签（未来多适配器）
```

导出的包遵循 [`schema/asrp-package.schema.json`](schema/asrp-package.schema.json)（JSON Schema draft-07），带 `format_version` / `min_compatible_version` 版本字段，读取时按语义化版本做 exact / compatible / unsupported 的兼容判定。导出前会先做结构校验，非法包会被拒绝写出。

### 清理旧恢复产物（clean）

```bash
asrp clean --older-than 30d --dry-run  # 先预览（推荐，支持 d/h/w 单位）
asrp clean --older-than 30d            # 实删：交互式会先要求 y/N 确认
asrp clean --older-than 30d --yes      # 跳过确认（非交互/脚本场景必须显式加 --yes）
```

- 只清理 `~/.asrp/recoveries` 下的 `*.md` / `*.json` 恢复文件，**永远保留 `index.json`**。
- **实删不可逆**：交互终端会列出将删文件并要求确认；非交互 shell 下不带 `--yes` 会拒绝执行。
- `--older-than` 必须大于 0，且格式合法（如 `30d`/`12h`/`2w`），否则命令报错退出，避免误删。

### 自动后台模式

如果你希望它像守护进程一样一直盯着：

```bash
asrp start --interval 30
asrp bg-status
```

停止后台守护：

```bash
asrp stop
```

如果只想前台跑或快速扫一次并生成恢复文件：

```bash
asrp watch --once
```

### mindkeep 桥接（长期记忆）

如果本机装了 [mindkeep](https://github.com/AllenS0104/mindkeep)（`pipx install mindkeep`），ASRP 可以把恢复上下文直接沉淀成一条 **session recap** 写进它的 per-project 长期记忆：

```bash
asrp recover <session-id> --mindkeep            # 写入 session recap
asrp recover <session-id> --mindkeep --mindkeep-facts   # 额外把 todos/最后请求写成 facts
asrp watch --mindkeep                           # 后台为每个新中断 session 自动落 recap
```

- recap 会按 session 的**原始 cwd** 落到 mindkeep 里对应的项目（mindkeep 按路径哈希隔离），下次在同一项目开新会话即可 `mindkeep recall` 回来。
- 桥接自动定位 mindkeep 的 pipx venv Python；如需手动指定可设 `MINDKEEP_PYTHON` 环境变量。
- mindkeep 未安装时该步骤会被安全跳过，不影响正常恢复输出。

生成的文件会落在：

```text
C:\Users\<you>\.asrp\recoveries\
```

其中包含：

- `index.json` — 当前所有可恢复 session 的索引
- `<session-id>.md` — 可直接阅读/粘贴的恢复上下文
- `<session-id>.json` — 结构化恢复数据

### 当前产品模式

1. **Passive Recover Mode** — 默认模式，读取 Copilot CLI 已落盘的 session 数据并恢复。
2. **Protocol Mode** — 将恢复格式沉淀为 ASRP 标准，面向更多 AI CLI 工具。
3. **Watch Mode** — 后续阶段，增加后台监控和主动 checkpoint。

## License

MIT

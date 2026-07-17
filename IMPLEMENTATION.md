# ASRP 落地实施方案 — 基于 Copilot CLI 现有数据

> **日期**: 2026-04-16  
> **关键发现**: Copilot CLI 已在磁盘上保存了大量 session 数据，但恢复机制缺失

---

## 一、关键发现：Copilot CLI 已有的数据

通过分析 `~/.copilot/session-state/{id}/`，发现 Copilot CLI 已经在写：

```
session-state/{session-id}/
├── workspace.yaml          ✅ session 元数据 (id, cwd, summary, 时间)
├── events.jsonl            ✅ 完整事件流 (消息、工具调用、agent) — 可达 23MB
├── session.db              ✅ SQLite (todos 表 + todo_deps 表)
├── plan.md                 ✅ 当前计划
├── inuse.{pid}.lock        ✅ 进程锁 (可用于检测异常退出!)
├── checkpoints/index.md    ⚠️ 空的! 没有实际 checkpoint
└── files/                  ✅ session 产出文件
```

### 🎯 核心洞察

1. **数据已经在磁盘上** — 不需要修改 Copilot CLI 来"保存"数据
2. **events.jsonl 包含一切** — 9796 个事件，80 条用户消息，2431 次工具调用
3. **lock 文件可检测崩溃** — `inuse.{pid}.lock` 存在但进程不在 = 异常退出
4. **checkpoints 是空的** — 这正是我们的机会！
5. **todos 结构化存储在 SQLite** — 可直接读取

### 这意味着什么？

**我们不需要"侵入" Copilot CLI，只需要"读取"它已有的数据，然后提供恢复服务。**

---

## 二、ASRP 工具的工作模式

```
模式 1: 被动监控 + 恢复 (MVP 推荐)
──────────────────────────────────

不需要常驻后台，不需要修改 Copilot CLI。

工作流:

  用户正常使用 Copilot CLI
  ↓
  Copilot CLI 自动写入 session 数据到磁盘
  ↓
  系统重启 / 进程崩溃 / CLI 更新
  ↓
  用户重新打开终端
  ↓
  用户运行: asrp recover (或 asrp status)
  ↓
  ASRP 工具:
    1. 扫描 ~/.copilot/session-state/
    2. 找到 lock 文件仍在但进程已死的 session
    3. 读取 workspace.yaml + session.db + plan.md + events.jsonl
    4. 生成恢复摘要
    5. 输出可以粘贴到新 Copilot CLI session 的恢复上下文
  ↓
  用户把恢复上下文粘贴到新 session (或 ASRP 自动注入)


模式 2: 主动监控 (Phase 2)
─────────────────────────

asrp watch — 后台常驻进程
  ↓
  定期扫描 session 目录
  定期创建 ASRP 标准 checkpoint (从 events.jsonl 提取)
  捕获系统关机信号
  ↓
  恢复时有更精确的 checkpoint 可用
```

---

## 三、CLI 命令设计

```bash
# 安装
npm install -g asrp-cli

# ── 核心命令 ──

asrp status
  # 扫描所有 session，显示状态
  # ┌────────────────────────────────────────────────────────┐
  # │ ASRP Session Scanner                                   │
  # ├────────────────────────────────────────────────────────┤
  # │ ⚠️  1 interrupted session found                        │
  # │                                                        │
  # │ ID:      9a695782-47b2-40ed-99f1-35928bddf29a          │
  # │ Tool:    Copilot CLI v0.0.421                          │
  # │ Project: Review Kids AI App                            │
  # │ Dir:     C:\Users\v-songjun                            │
  # │ Last:    2026-04-15 14:04 (1 day ago)                  │
  # │ Todos:   12/18 done                                    │
  # │ Plan:    ✅ found (3.2 KB)                             │
  # │ Events:  9796 events over 8 days                       │
  # │                                                        │
  # │ Run `asrp recover 9a695782` to generate recovery ctx   │
  # └────────────────────────────────────────────────────────┘

asrp recover [session-id]
  # 生成恢复上下文，可直接粘贴到新 AI CLI session
  # 输出一段结构化的 markdown:
  #   - 项目概述
  #   - TODO 状态
  #   - Plan 摘要
  #   - 关键决策
  #   - 最近操作
  #   - 恢复建议

asrp recover [session-id] --copy
  # 同上，但自动复制到剪贴板

asrp recover [session-id] --inject
  # 自动启动新 Copilot CLI session 并注入恢复上下文
  # (Phase 2 — 需要研究 Copilot CLI 启动参数)

# ── 辅助命令 ──

asrp list
  # 列出所有 session (包括正常完成的)

asrp inspect [session-id]
  # 详细查看某个 session 的所有数据

asrp clean [--older-than 30d]
  # 清理旧的 ASRP checkpoint

asrp export [session-id] -o session-backup.json
  # 导出 session 为 ASRP 标准格式 (便于分享/迁移)
```

---

## 四、恢复上下文生成逻辑

```
输入:
  workspace.yaml  → 项目名、目录、时间
  session.db      → todos 列表和状态
  plan.md         → 当前计划
  events.jsonl    → 提取关键信息:
                     - 最后 5 条 user.message (提取意图)
                     - session.plan_changed 事件 (决策变化)
                     - 最后 10 条 tool.execution (最近操作)
                     - assistant.turn_end (最后的 AI 输出摘要)

处理 (全部本地，不调用 LLM，零 token 消耗):
  1. 解析 workspace.yaml → 项目名、目录
  2. 查询 session.db → todos 统计 (done/pending/in_progress)
  3. 读取 plan.md → 原样包含
  4. 解析 events.jsonl:
     - 提取最后 5 条 user.message 的 content
     - 提取最后的 file edit/create 操作
     - 提取 session.plan_changed 记录
  5. 生成结构化 markdown

输出 (示例):
```

```markdown
## 🔄 Session Recovery Context

**Project**: Review Kids AI App
**Directory**: C:\Users\v-songjun
**Last Active**: 2026-04-15 14:04 (interrupted)
**Tool**: Copilot CLI v0.0.421

### 📋 Plan
[plan.md 内容]

### ✅ Progress (12/18 todos)
Done:
- [x] Fix LevelComplete Props API
- [x] Fix PromptLab state mutation
- ...

In Progress:
- [ ] → Setup Vitest config
- [ ] → Home progress UI

Pending:
- [ ] Integration tests
- ...

### 💬 Last User Requests
1. "帮我检查所有 MDX 文件的 LevelComplete 用法"
2. "修复 PromptLab 的状态变异 bug"
3. ...

### 📝 Recent File Changes
- files/meeting-minutes-sprint-review.md (created)
- files/V2-PRODUCT-BRIEF.md (created)

### 🎯 Recovery Hint
请继续上次未完成的工作。上次正在进行 Vitest 配置和 Home 页面进度 UI 开发。
```

---

## 五、项目结构 (实现)

```
asrp/
├── package.json
├── tsconfig.json
├── src/
│   ├── index.ts              # CLI 入口 (commander.js)
│   ├── scanner.ts            # 扫描 session 目录
│   ├── parsers/
│   │   ├── workspace.ts      # 解析 workspace.yaml
│   │   ├── events.ts         # 解析 events.jsonl (流式)
│   │   ├── todos.ts          # 读取 session.db (SQLite)
│   │   └── plan.ts           # 读取 plan.md
│   ├── recovery/
│   │   ├── detector.ts       # 检测中断 session (lock 文件 + 进程检查)
│   │   ├── context-builder.ts # 生成恢复上下文
│   │   └── formatter.ts      # 输出格式化 (markdown / JSON)
│   ├── adapters/
│   │   ├── base.ts           # adapter 基类
│   │   └── copilot-cli.ts    # Copilot CLI adapter
│   └── utils/
│       ├── process.ts        # 进程检查工具
│       └── clipboard.ts      # 剪贴板操作
├── tests/
│   ├── scanner.test.ts
│   ├── parsers/
│   ├── recovery/
│   └── fixtures/             # 模拟的 session 数据
└── README.md
```

---

## 六、依赖选择 (最小化)

```json
{
  "dependencies": {
    "commander": "^12.0.0",     // CLI 框架
    "yaml": "^2.4.0",           // 解析 workspace.yaml
    "better-sqlite3": "^11.0",  // 读取 session.db
    "chalk": "^5.3.0",          // 终端颜色
    "clipboardy": "^4.0.0"      // 剪贴板 (--copy 功能)
  },
  "devDependencies": {
    "typescript": "^5.4",
    "vitest": "^1.6",
    "tsup": "^8.0"              // 打包
  }
}
```

**零 LLM 依赖，零网络请求，零 token 消耗。** 纯本地工具。

---

## 七、中断检测逻辑 (核心算法)

```typescript
// detector.ts — 如何判断一个 session 是"中断"的

interface SessionStatus {
  status: 'active' | 'completed' | 'interrupted' | 'stale';
  pid?: number;
  lastActivity: Date;
}

function detectSessionStatus(sessionDir: string): SessionStatus {
  // 1. 查找 lock 文件
  const lockFiles = glob.sync('inuse.*.lock', { cwd: sessionDir });
  
  if (lockFiles.length === 0) {
    // 无 lock 文件 → 正常退出 (completed) 或从未启动
    return { status: 'completed', lastActivity: getLastModified(sessionDir) };
  }
  
  // 2. 提取 PID
  const pid = parseInt(lockFiles[0].match(/inuse\.(\d+)\.lock/)[1]);
  
  // 3. 检查进程是否存活
  if (isProcessAlive(pid)) {
    return { status: 'active', pid, lastActivity: new Date() };
  }
  
  // 4. 进程已死但 lock 文件存在 → 异常中断!
  const lastActivity = getLastEventTime(sessionDir);
  const hoursSinceActivity = (Date.now() - lastActivity.getTime()) / 3600000;
  
  if (hoursSinceActivity > 168) { // 7 天
    return { status: 'stale', pid, lastActivity };
  }
  
  return { status: 'interrupted', pid, lastActivity };
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0); // 信号 0 = 只检查不杀
    return true;
  } catch {
    return false;
  }
}
```

---

## 八、开发计划

### Sprint 1 (3-5 天): 核心功能
- [ ] 项目初始化 (TypeScript + Vitest + tsup)
- [ ] scanner.ts — 扫描 session 目录
- [ ] parsers — workspace.yaml, session.db, plan.md
- [ ] detector.ts — 中断检测 (lock + process check)
- [ ] `asrp status` 命令
- [ ] `asrp list` 命令

### Sprint 2 (3-5 天): 恢复功能
- [ ] events.ts — 流式解析 events.jsonl (提取关键信息)
- [ ] context-builder.ts — 生成恢复上下文
- [ ] formatter.ts — markdown 输出
- [ ] `asrp recover` 命令
- [ ] `asrp recover --copy` 剪贴板功能
- [ ] `asrp inspect` 命令

### Sprint 3 (2-3 天): 完善 + 发布
- [ ] 单元测试 + 集成测试
- [ ] `asrp clean` 命令
- [ ] `asrp export` 命令
- [ ] README + 使用文档
- [ ] npm 包发布准备

---

*这个方案的美妙之处: 我们不修改 Copilot CLI 一行代码，不消耗一个 token，仅靠读取它已有的磁盘数据，就能提供完整的恢复能力。*

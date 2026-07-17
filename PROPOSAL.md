# AI Session Auto-Recovery 项目提案

> **项目名称**: AI Session Auto-Recovery  
> **版本**: v0.1 Draft  
> **日期**: 2026-04-16  
> **状态**: 提案讨论阶段

---

## 1. 问题陈述

### 1.1 痛点描述

在使用 AI CLI 工具（如 GitHub Copilot CLI、Cursor、Windsurf、Cline 等）进行开发时，用户经常遭遇以下场景导致工作丢失：

| 场景 | 频率 | 影响程度 |
|------|------|---------|
| Windows Update 自动重启 | 高 | 🔴 严重 — 整个 session 丢失 |
| CLI/Platform 版本更新 | 中 | 🔴 严重 — 进程被终止 |
| 蓝屏/系统崩溃 | 低 | 🔴 严重 — 无法优雅关闭 |
| 网络断连/Session Timeout | 高 | 🟡 中等 — 部分上下文可恢复 |
| 用户意外关闭终端 | 中 | 🟡 中等 — 取决于是否有 checkpoint |
| 长时间无操作被回收 | 中 | 🟡 中等 — 云端 session 超时 |

### 1.2 用户影响

- **时间浪费**: 需要重新向 AI 解释项目背景、已做决策、当前进度
- **上下文丢失**: AI 的推理链和决策依据消失，可能做出不同甚至矛盾的决策
- **代码风险**: 未完成的半成品代码可能留在工作区，恢复时难以判断状态
- **心智负担**: 用户不得不手动维护 memory/notes 来防御性保存

### 1.3 现有工具的不足

| 工具 | 当前状态 | 缺陷 |
|------|---------|------|
| Copilot CLI | 有 session store (SQLite)，但仅在正常退出时保存 | 异常退出时 checkpoint 可能不完整 |
| Cursor | 有 conversation history | 不持久化 plan/todo 状态 |
| Cline | 有 task history | 缺乏结构化的恢复机制 |
| Windsurf | 有 cascade memory | 手动触发，非自动 |

---

## 2. 解决方案总览

### 2.1 架构设计

```
┌─────────────────────────────────────────────────────┐
│                   AI CLI Session                     │
│                                                      │
│  ┌──────────┐  ┌──────────┐  ┌───────────────────┐  │
│  │ Plan     │  │ Todos    │  │ Decision Log      │  │
│  │ Manager  │  │ Tracker  │  │ (structured JSON)  │  │
│  └────┬─────┘  └────┬─────┘  └────────┬──────────┘  │
│       │              │                  │             │
│       └──────────────┼──────────────────┘             │
│                      ▼                                │
│            ┌─────────────────┐                        │
│            │  State Aggregator│                        │
│            │  (event-driven) │                        │
│            └────────┬────────┘                        │
│                     │                                 │
│         ┌───────────┼───────────┐                     │
│         ▼           ▼           ▼                     │
│  ┌──────────┐ ┌──────────┐ ┌──────────┐             │
│  │Auto      │ │Signal    │ │Heartbeat │             │
│  │Checkpoint│ │Catcher   │ │Monitor   │             │
│  └────┬─────┘ └────┬─────┘ └────┬─────┘             │
│       │             │            │                    │
└───────┼─────────────┼────────────┼────────────────────┘
        │             │            │
        ▼             ▼            ▼
  ┌─────────────────────────────────────┐
  │     Persistent Storage Layer        │
  │  (SQLite + JSON files on disk)      │
  │                                     │
  │  • session_state.db                 │
  │  • checkpoints/                     │
  │  • recovery_manifest.json           │
  └─────────────────────────────────────┘
        │
        ▼
  ┌─────────────────────────────────────┐
  │     Recovery Engine                 │
  │  (启动时自动检测 + 恢复)             │
  │                                     │
  │  • 检测未完成 session               │
  │  • 加载最近 checkpoint              │
  │  • 重建上下文并提示用户              │
  └─────────────────────────────────────┘
```

### 2.2 五大核心模块

---

## 3. 模块一：自动 Checkpoint 机制

### 3.1 触发策略

```
Checkpoint 触发条件 (满足任一即触发):
├── 时间触发: 每 2 分钟自动保存
├── 事件触发:
│   ├── 用户消息发送后
│   ├── 文件编辑/创建完成后
│   ├── 命令执行完成后
│   ├── Plan 更新后
│   └── Todo 状态变更后
└── 里程碑触发:
    ├── 所有测试通过
    ├── 构建成功
    └── Git commit 完成
```

### 3.2 Checkpoint 数据结构

```json
{
  "checkpoint_id": "cp-20260416-113052-a1b2",
  "session_id": "sess-xxxxx",
  "timestamp": "2026-04-16T11:30:52Z",
  "trigger": "event:file_edit",
  "state": {
    "plan": {
      "content_hash": "sha256:...",
      "file_path": "plan.md",
      "snapshot": "..."
    },
    "todos": [
      {"id": "setup-db", "status": "done", "title": "Setup database schema"},
      {"id": "api-routes", "status": "in_progress", "title": "Implement API routes"},
      {"id": "frontend", "status": "pending", "title": "Build frontend"}
    ],
    "decisions": [
      {"key": "database", "value": "PostgreSQL", "reason": "团队已有经验"},
      {"key": "auth", "value": "JWT", "reason": "无状态，适合微服务"}
    ],
    "file_changes": [
      {"path": "src/db.ts", "action": "created", "hash": "sha256:..."},
      {"path": "src/routes/auth.ts", "action": "edited", "hash": "sha256:..."}
    ],
    "conversation_summary": "用户正在构建一个任务管理 API，已完成数据库设计，正在实现 auth 路由",
    "current_task": "实现 POST /api/auth/login 端点",
    "working_directory": "/home/user/project",
    "git_state": {
      "branch": "feature/auth",
      "last_commit": "abc1234",
      "uncommitted_files": ["src/routes/auth.ts"]
    }
  },
  "recovery_hint": "继续实现 auth 路由中的 login 端点，参考 plan.md 第 3 节"
}
```

### 3.3 存储策略

- **保留最近 10 个 checkpoint**，按 FIFO 淘汰
- **里程碑 checkpoint 永久保留**（如 git commit、测试全通过）
- **存储位置**: `~/.copilot/session-state/{session-id}/checkpoints/`
- **单个 checkpoint 目标大小**: < 100KB（仅保存元数据和摘要，不复制文件）

---

## 4. 模块二：OS 信号捕获与紧急保存

### 4.1 需要捕获的信号

| 平台 | 信号/事件 | 描述 |
|------|----------|------|
| Windows | `CTRL_CLOSE_EVENT` | 终端窗口关闭 |
| Windows | `CTRL_LOGOFF_EVENT` | 用户注销 |
| Windows | `CTRL_SHUTDOWN_EVENT` | 系统关机/重启 |
| Windows | `WM_QUERYENDSESSION` | Windows 请求结束会话 |
| Linux/Mac | `SIGTERM` | 优雅终止 |
| Linux/Mac | `SIGHUP` | 终端断开 |
| Linux/Mac | `SIGINT` | Ctrl+C |

### 4.2 紧急保存流程

```
信号接收 (< 5秒内完成所有操作)
    │
    ├─ 1. 立即写入 emergency_checkpoint.json  (~50ms)
    │     - 当前 todos 状态
    │     - 最后一条用户消息
    │     - 当前正在执行的操作
    │
    ├─ 2. Flush SQLite WAL to disk              (~100ms)
    │
    ├─ 3. 写入 recovery_manifest.json           (~50ms)
    │     - session_id
    │     - interrupted: true
    │     - last_checkpoint_id
    │     - emergency: true
    │
    └─ 4. 优雅退出
```

### 4.3 Windows 特殊处理

```javascript
// Windows: 使用 SetConsoleCtrlHandler
// Node.js 实现示例
if (process.platform === 'win32') {
  const handler = require('./win32-shutdown-handler');
  handler.register(() => {
    emergencySave();
    return true; // 告诉 Windows 我们处理了这个事件
  });
}

// 额外: Windows Task Scheduler 注册关机前任务
// schtasks /create /tn "AI-Session-Save" /tr "node emergency-save.js" 
//   /sc ONEVENT /ec System /mo "*[System[EventID=1074]]"
```

---

## 5. 模块三：增量 Memory 同步

### 5.1 设计原则

- **写入频率**: 事件驱动，而非定时
- **写入粒度**: 增量追加，而非全量覆盖
- **写入格式**: 结构化 JSON Lines（便于追加和解析）

### 5.2 Memory 分层

```
Memory Layer Model:
    
L1 - Working Memory (RAM)
│   最近 3 轮对话 + 当前 plan + active todos
│   恢复来源: 需要 checkpoint
│   
L2 - Session Memory (Disk - SQLite)
│   完整 session 历史, 所有 todos, 所有 file changes
│   恢复来源: session_state.db (自动 WAL flush)
│   
L3 - Project Memory (Disk - JSON/MD)
│   跨 session 持久化: 架构决策, 技术栈选择, 项目约定
│   恢复来源: .copilot/memory/ 目录
│   
L4 - Global Memory (Cloud/Disk)
    用户偏好, 常用工具链, 代码风格
    恢复来源: ~/.copilot/global-memory/
```

### 5.3 自动 Memory 提取规则

每次 AI 做出以下类型的决策时，自动提取并持久化：

```yaml
auto_extract_rules:
  - trigger: "技术选型决策"
    example: "选择 PostgreSQL 而非 MySQL"
    save_to: "L3 - Project Memory"
    
  - trigger: "架构决策"
    example: "采用微服务架构，API Gateway 统一入口"
    save_to: "L3 - Project Memory"
    
  - trigger: "Bug 修复方案"
    example: "race condition 通过 mutex 解决"
    save_to: "L2 - Session Memory"
    
  - trigger: "用户偏好确认"
    example: "用户偏好 TypeScript 而非 JavaScript"
    save_to: "L4 - Global Memory"
    
  - trigger: "TODO 状态变更"
    example: "setup-db: pending → done"
    save_to: "L2 - Session Memory (即时)"
```

---

## 6. 模块四：断点续传与恢复引擎

### 6.1 恢复流程

```
AI CLI 启动
    │
    ├─ 检查 recovery_manifest.json 是否存在
    │
    ├─ YES: 发现未完成 session
    │   │
    │   ├─ 读取最近 checkpoint
    │   ├─ 重建上下文:
    │   │   ├─ 加载 plan.md
    │   │   ├─ 加载 todos 状态
    │   │   ├─ 加载 decisions log
    │   │   ├─ 检查 git 状态变化
    │   │   └─ 检查文件变化 (hash 对比)
    │   │
    │   ├─ 生成恢复摘要:
    │   │   "检测到上次 session 异常中断 (2026-04-16 11:30)
    │   │    项目: task-manager-api
    │   │    进度: 3/7 todos 已完成
    │   │    当前任务: 实现 auth 路由
    │   │    上次操作: 编辑 src/routes/auth.ts"
    │   │
    │   └─ 询问用户:
    │       [1] 恢复并继续
    │       [2] 查看详细状态后决定
    │       [3] 放弃，开始新 session
    │
    └─ NO: 正常启动
```

### 6.2 智能恢复策略

```yaml
recovery_strategies:
  
  clean_shutdown:
    # 正常关闭，checkpoint 完整
    action: "直接加载最近 checkpoint，恢复完整上下文"
    confidence: "高"
    
  signal_caught:
    # 捕获到关机信号，有 emergency checkpoint
    action: "加载 emergency checkpoint + 最近完整 checkpoint 合并"
    confidence: "高"
    
  crash_no_signal:
    # 蓝屏/崩溃，无 emergency checkpoint
    action: "加载最近完整 checkpoint + SQLite WAL recovery"
    confidence: "中"
    data_loss: "可能丢失最后 1-2 分钟的操作"
    
  stale_session:
    # session 超过 24 小时未活动
    action: "加载 checkpoint + 重新检查项目状态 (git diff, file changes)"
    confidence: "中"
    extra: "可能需要用户确认当前意图是否改变"
```

### 6.3 恢复后的上下文注入

恢复时，将以下信息作为 system context 注入 AI：

```markdown
## Recovery Context (Auto-injected)

**Session recovered from checkpoint cp-20260416-113052**
**Interruption type**: System restart (Windows Update)
**Time since interruption**: 2 hours 15 minutes

### Project State
- **Repository**: /home/user/task-manager-api
- **Branch**: feature/auth (3 commits ahead of main)
- **Uncommitted changes**: src/routes/auth.ts

### Plan Summary
Building a task manager REST API with JWT auth...

### Todo Progress (3/7 done)
- [x] Setup project structure
- [x] Design database schema  
- [x] Setup database connection
- [ ] **→ Implement auth routes** (was in progress)
- [ ] Implement task CRUD
- [ ] Add input validation
- [ ] Write tests

### Key Decisions Made
1. Database: PostgreSQL (team familiarity)
2. Auth: JWT with refresh tokens
3. ORM: Prisma

### Last Action Before Interruption
Editing `src/routes/auth.ts` - implementing POST /api/auth/login
```

---

## 7. 模块五：心跳监控与预警

### 7.1 心跳机制

```
┌─────────────────────────────────────┐
│  Heartbeat Monitor (独立进程/线程)    │
│                                      │
│  每 30s 写入 heartbeat.json:         │
│  {                                   │
│    "pid": 12345,                     │
│    "timestamp": "2026-04-16T11:30",  │
│    "session_id": "sess-xxx",         │
│    "status": "active"                │
│  }                                   │
│                                      │
│  检测逻辑:                            │
│  if (now - last_heartbeat > 90s)     │
│    → session 可能已死                 │
│    → 标记为 needs_recovery            │
└─────────────────────────────────────┘
```

### 7.2 Windows Update 预警

```javascript
// 监控 Windows Update 重启计划
// 通过 WMI 查询 pending reboot
async function checkPendingReboot() {
  const checks = [
    // Registry: Component-Based Servicing
    'reg query "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending"',
    // Registry: Windows Update
    'reg query "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired"',
    // Registry: File Rename Operations
    'reg query "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager" /v PendingFileRenameOperations'
  ];
  
  // 如果检测到 pending reboot:
  // 1. 立即触发完整 checkpoint
  // 2. 通知用户: "⚠️ 检测到系统即将重启，已自动保存当前进度"
}
```

---

## 8. 技术栈建议

| 组件 | 技术选择 | 理由 |
|------|---------|------|
| 持久化存储 | SQLite + JSON files | 轻量、无依赖、跨平台 |
| 信号处理 | Node.js `process.on()` + native addon (Windows) | 覆盖主流信号 |
| 心跳监控 | 独立 worker thread | 不阻塞主进程 |
| Checkpoint 序列化 | JSON + gzip | 快速、紧凑 |
| 文件变更检测 | xxHash (文件哈希) | 比 SHA256 快 10x |
| 开发语言 | TypeScript (Node.js) | 与主流 AI CLI 生态一致 |
| 测试 | Vitest + Mock FS | 快速、支持 ESM |

---

## 9. 开发路线图

### Phase 1: MVP — 基础 Checkpoint + 恢复 (核心价值)
- 实现自动 checkpoint（时间触发 + 事件触发）
- 实现基础恢复引擎（检测 + 加载 + 提示）
- Checkpoint 数据结构定义与序列化
- 单元测试

### Phase 2: 信号捕获 + 紧急保存
- OS 信号处理（Windows + Linux + Mac）
- Emergency checkpoint 快速保存
- SQLite WAL flush
- Windows shutdown handler native addon

### Phase 3: 智能 Memory 同步
- Memory 分层实现（L1-L4）
- 自动决策提取规则引擎
- 增量 memory 写入（JSON Lines）
- Memory 合并与去重

### Phase 4: 心跳监控 + 预警
- Heartbeat monitor（worker thread）
- Windows Update 重启检测
- 用户通知机制
- Session 健康状态 dashboard

### Phase 5: 生态集成
- VS Code 扩展集成
- GitHub Copilot CLI plugin API
- Cursor / Windsurf adapter
- CLI 独立工具版本（`ai-recover` 命令）

---

## 10. 讨论会议程建议

### 会议信息
- **主题**: AI Session Auto-Recovery — 项目启动讨论
- **时长**: 90 分钟
- **参会人**: 产品经理、CLI 开发者、系统工程师、AI/Memory 专家、用户代表

### 议程

| 时间 | 议题 | 负责人 |
|------|------|--------|
| 0-10 min | 问题陈述 & 用户痛点数据 | 产品经理 |
| 10-25 min | 技术方案 Overview (本提案) | 项目负责人 |
| 25-40 min | Checkpoint 机制深度讨论 | CLI 开发者 |
| 40-55 min | OS 信号捕获 & 跨平台挑战 | 系统工程师 |
| 55-70 min | Memory 分层 & 恢复策略 | AI/Memory 专家 |
| 70-80 min | 用户场景验证 & 优先级排序 | 用户代表 + 全员 |
| 80-90 min | 下一步行动 & 分工 | 项目负责人 |

### 会前准备
1. 阅读本提案
2. 收集各自领域的技术约束和风险
3. 准备 1-2 个最关心的问题

### 会议产出
- [ ] 确认 MVP 范围
- [ ] 确认技术栈
- [ ] 确认负责人分工
- [ ] 确定 Phase 1 启动时间

---

## 11. 开放问题 (待讨论)

1. **Checkpoint 频率 vs 性能**: 2 分钟间隔是否合适？是否需要自适应？
2. **跨平台优先级**: Windows 优先还是三平台同步开发？
3. **隐私与安全**: Checkpoint 数据是否加密？存储在哪里？
4. **云同步**: 是否需要支持跨设备恢复（通过云存储）？
5. **第三方 AI CLI 集成**: 以 plugin 还是 standalone tool 形式提供？
6. **数据保留策略**: Checkpoint 保留多久？磁盘空间上限？
7. **恢复精度指标**: 如何量化 "恢复成功率"？

---

## 12. 成功指标

| 指标 | 目标 |
|------|------|
| 正常关闭恢复率 | 99%+ |
| 异常崩溃恢复率 | 95%+ |
| Checkpoint 写入延迟 | < 200ms |
| Emergency save 延迟 | < 500ms |
| 恢复后上下文准确度 | > 90% (用户主观评分) |
| 磁盘空间占用 | < 50MB/session |

---

*本提案为初始草案，欢迎所有参会者提出修改意见和补充。*

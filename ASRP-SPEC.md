# ASRP — AI Session Recovery Protocol

> **An open standard for AI CLI session persistence and recovery**  
> *Like LSP for language servers, but for AI session continuity.*

---

## 🎯 Vision

ASRP (AI Session Recovery Protocol) 定义了一套开放标准，让所有 AI CLI 工具（Copilot CLI、Cursor、Windsurf、Cline 等）能够以统一格式保存和恢复工作会话。

**我们不做编辑器，我们做协议。**

```
Before ASRP:                          After ASRP:
                                       
Copilot CLI → 自己的格式               Copilot CLI ─┐
Cursor      → 自己的格式               Cursor       ─┤
Windsurf    → 自己的格式               Windsurf     ─┼→ ASRP 统一格式
Cline       → 自己的格式               Cline        ─┤
                                       新工具 X     ─┘
❌ 互不兼容                             
❌ 各自造轮子                           ✅ 一次定义，处处恢复
❌ 恢复质量参差不齐                      ✅ 跨工具迁移会话
```

---

## 🏗 项目组成

```
asrp/
├── spec/                    # 协议规范 (核心)
│   ├── SPEC.md              # ASRP 协议规范文档
│   ├── schema/              # JSON Schema 定义
│   │   ├── checkpoint.schema.json
│   │   ├── manifest.schema.json
│   │   └── session-state.schema.json
│   └── examples/            # 示例文件
│
├── sdk/                     # 参考实现 SDK
│   ├── typescript/          # TypeScript SDK (npm)
│   ├── python/              # Python SDK (pip)   — Phase 2
│   └── go/                  # Go SDK             — Phase 3
│
├── adapters/                # 各工具适配器
│   ├── copilot-cli/         # GitHub Copilot CLI adapter
│   ├── cursor/              # Cursor adapter     — 社区贡献
│   ├── cline/               # Cline adapter      — 社区贡献
│   └── template/            # 适配器模板
│
├── cli/                     # 独立 CLI 工具
│   └── asrp-cli/            # asrp list / asrp restore / asrp inspect
│
├── docs/                    # 文档站
│   ├── getting-started.md
│   ├── for-tool-authors.md  # 工具作者接入指南
│   └── for-users.md         # 用户使用指南
│
└── tests/                   # 协议合规测试套件
    └── compliance/          # 任何实现都可以跑的测试
```

---

## 📐 Protocol Specification (v0.1 Draft)

### 1. 核心概念

```
Session
  │
  ├── SessionState          # 会话的完整可恢复状态
  │   ├── plan              # 当前计划
  │   ├── todos             # 任务列表及状态
  │   ├── decisions         # 已做的关键决策
  │   ├── context           # 上下文摘要
  │   ├── workspace         # 工作区状态
  │   └── custom            # 工具特定扩展字段
  │
  ├── Checkpoint            # SessionState 的某一时刻快照
  │   ├── checkpoint_id     # 唯一标识
  │   ├── timestamp         # 创建时间
  │   ├── trigger           # 触发原因
  │   ├── state             # SessionState 快照
  │   └── metadata          # 格式版本、校验和等
  │
  └── RecoveryManifest      # 恢复入口文件
      ├── session_id
      ├── status            # active | completed | interrupted
      ├── last_checkpoint
      └── emergency         # 是否紧急保存
```

### 2. 目录结构规范

```
所有 ASRP 兼容工具必须将数据存储在以下结构中:

~/.asrp/                              # ASRP 根目录 (XDG_DATA_HOME 兼容)
├── sessions/
│   ├── {session-id}/
│   │   ├── manifest.json             # RecoveryManifest
│   │   ├── checkpoints/
│   │   │   ├── cp-{timestamp}-{hash}.json
│   │   │   ├── cp-{timestamp}-{hash}.json
│   │   │   └── emergency.json        # 紧急保存 (如果有)
│   │   └── state.db                  # SQLite (可选，用于结构化查询)
│   └── {session-id}/
│       └── ...
├── config.json                       # 全局配置
└── global-memory/                    # 跨 session 持久化 (L4)
    └── preferences.json
```

### 3. Checkpoint 格式 (JSON Schema)

```jsonc
// checkpoint.schema.json — 核心协议文件
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "https://asrp.dev/schema/checkpoint.json",
  "type": "object",
  "required": ["asrp_version", "checkpoint_id", "timestamp", "state"],
  "properties": {
    
    // ── 协议元数据 ──
    "asrp_version": {
      "type": "string",
      "const": "0.1.0",
      "description": "ASRP 协议版本"
    },
    "checkpoint_id": {
      "type": "string",
      "pattern": "^cp-[0-9]{8}-[0-9]{6}-[a-f0-9]{4}$",
      "description": "格式: cp-YYYYMMDD-HHmmss-hash"
    },
    "timestamp": {
      "type": "string",
      "format": "date-time"
    },
    "trigger": {
      "type": "string",
      "enum": ["timer", "event:user_message", "event:file_change", 
               "event:todo_update", "event:plan_update", "event:git_commit",
               "milestone:tests_passed", "milestone:build_success",
               "manual", "emergency", "shutdown"],
      "description": "触发 checkpoint 的原因"
    },
    "checksum": {
      "type": "string",
      "description": "CRC32 校验和，用于完整性验证"
    },
    
    // ── 工具信息 ──
    "tool": {
      "type": "object",
      "properties": {
        "name": { "type": "string", "description": "e.g. copilot-cli, cursor, cline" },
        "version": { "type": "string" }
      }
    },
    
    // ── 核心状态 (所有工具必须支持) ──
    "state": {
      "type": "object",
      "required": ["workspace"],
      "properties": {
        
        "workspace": {
          "type": "object",
          "required": ["cwd"],
          "properties": {
            "cwd": { "type": "string", "description": "工作目录绝对路径" },
            "git": {
              "type": "object",
              "properties": {
                "branch": { "type": "string" },
                "last_commit": { "type": "string" },
                "uncommitted_files": { 
                  "type": "array", 
                  "items": { "type": "string" } 
                }
              }
            }
          }
        },
        
        "plan": {
          "type": "object",
          "properties": {
            "content": { "type": "string", "description": "Plan 内容 (markdown)" },
            "content_hash": { "type": "string" },
            "file_path": { "type": "string", "description": "Plan 文件路径 (如果有)" }
          }
        },
        
        "todos": {
          "type": "array",
          "items": {
            "type": "object",
            "required": ["id", "title", "status"],
            "properties": {
              "id": { "type": "string" },
              "title": { "type": "string" },
              "description": { "type": "string" },
              "status": { 
                "type": "string", 
                "enum": ["pending", "in_progress", "done", "blocked"] 
              }
            }
          }
        },
        
        "decisions": {
          "type": "array",
          "items": {
            "type": "object",
            "required": ["key", "value"],
            "properties": {
              "key": { "type": "string", "description": "决策主题" },
              "value": { "type": "string", "description": "决策结果" },
              "reason": { "type": "string", "description": "决策理由" }
            }
          }
        },
        
        "context": {
          "type": "object",
          "properties": {
            "summary": { 
              "type": "string", 
              "maxLength": 1000,
              "description": "当前会话的简要描述" 
            },
            "current_task": { 
              "type": "string", 
              "maxLength": 500,
              "description": "当前正在做什么" 
            },
            "recovery_hint": { 
              "type": "string", 
              "maxLength": 500,
              "description": "给 AI 的恢复提示：接下来该做什么" 
            }
          }
        },
        
        "file_changes": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "path": { "type": "string" },
              "action": { "type": "string", "enum": ["created", "edited", "deleted"] },
              "hash": { "type": "string", "description": "文件内容 hash" }
            }
          }
        }
      }
    },
    
    // ── 扩展字段 (工具特定数据) ──
    "extensions": {
      "type": "object",
      "description": "工具特定的扩展数据，key 为工具名",
      "additionalProperties": true,
      "examples": [{
        "copilot-cli": {
          "session_store_path": "...",
          "memory_entries": []
        },
        "cursor": {
          "composer_history": [],
          "tab_state": {}
        }
      }]
    }
  }
}
```

### 4. RecoveryManifest 格式

```jsonc
// manifest.json — 每个 session 目录下必须有
{
  "asrp_version": "0.1.0",
  "session_id": "sess-20260416-a1b2c3d4",
  "created_at": "2026-04-16T09:00:00Z",
  "updated_at": "2026-04-16T11:30:52Z",
  
  "status": "interrupted",       // active | completed | interrupted
  "interruption_type": "signal",  // signal | crash | timeout | unknown
  
  "tool": {
    "name": "copilot-cli",
    "version": "1.0.28"
  },
  
  "workspace": {
    "cwd": "C:\\Users\\user\\project",
    "repository": "user/project"
  },
  
  "checkpoints": {
    "count": 7,
    "latest": "cp-20260416-113052-a1b2",
    "latest_milestone": "cp-20260416-110000-f3e4",
    "has_emergency": true
  },
  
  "recovery_summary": "正在构建 task-manager-api，已完成 3/7 个任务，当前在实现 auth 路由"
}
```

### 5. 协议行为规范

```yaml
# ASRP 合规工具必须满足以下行为:

MUST:
  - 在 session 开始时创建 manifest.json (status: active)
  - 在 session 正常结束时更新 manifest.json (status: completed)
  - checkpoint 文件使用原子写入 (write-tmp + rename)
  - checkpoint 包含 asrp_version 字段
  - 遵守目录结构规范 (~/.asrp/sessions/{id}/)
  - 恢复时验证 checkpoint checksum

SHOULD:
  - 每 2 分钟 或 关键事件时创建 checkpoint
  - 捕获 SIGTERM/SIGHUP/CTRL_CLOSE 并创建 emergency checkpoint
  - 保留最近 10 个 checkpoint，FIFO 淘汰
  - 启动时检测 status: interrupted 的 session
  - 恢复时向用户展示摘要并确认

MAY:
  - 使用 extensions 字段存储工具特定数据
  - 实现 watchdog 伴生进程
  - 实现 checkpoint 压缩 (gzip)
  - 实现 checkpoint 加密
  - 支持云同步
  
MUST NOT:
  - checkpoint 中存储完整对话历史原文
  - checkpoint 中存储 API key、密码等凭证
  - checkpoint 中存储文件完整内容 (仅 hash + 路径)
  - 将 checkpoint 数据发送到远程服务器 (除非用户显式启用云同步)
```

### 6. 恢复流程规范

```
ASRP-compatible tool startup:

  1. DETECT
     scan ~/.asrp/sessions/
     filter: manifest.status == "interrupted" 
             AND manifest.updated_at > (now - 7 days)
             AND manifest.workspace.cwd == current_cwd  (优先)
  
  2. PRESENT (if candidates found)
     display recovery summary to user
     options: [restore, inspect, dismiss, delete]
  
  3. RESTORE (if user chooses)
     load latest valid checkpoint
     validate checksum
     inject state into session context
     update manifest.status = "active"
     create new checkpoint (post-recovery baseline)
  
  4. RESUME
     continue session with recovered context
```

---

## 🔌 SDK API (TypeScript 参考实现)

```typescript
import { ASRP } from '@asrp/sdk';

// ── 初始化 ──
const asrp = new ASRP({
  tool: { name: 'my-ai-cli', version: '1.0.0' },
  cwd: process.cwd(),
  checkpointInterval: 120_000,  // 2 minutes
  maxCheckpoints: 10,
});

await asrp.start();  
// → 创建 session 目录 + manifest
// → 注册信号处理
// → 启动定时 checkpoint

// ── 保存状态 ──
await asrp.save({
  plan: planContent,
  todos: [
    { id: 'auth', title: 'Implement auth', status: 'in_progress' },
  ],
  decisions: [
    { key: 'database', value: 'PostgreSQL', reason: 'Team familiarity' },
  ],
  context: {
    summary: 'Building a task manager API',
    current_task: 'Implementing login endpoint',
    recovery_hint: 'Continue with POST /api/auth/login',
  },
});

// ── 检测恢复 ──
const candidates = await ASRP.detect();
if (candidates.length > 0) {
  const state = await ASRP.restore(candidates[0].sessionId);
  // → state.todos, state.plan, state.context, ...
  // → 注入到 AI 上下文
}

// ── 优雅关闭 ──
await asrp.shutdown();  
// → 最终 checkpoint + manifest.status = "completed"
```

---

## 🗺 Roadmap

### Phase 1: 协议 + 参考实现
- 发布 ASRP Spec v0.1
- 发布 TypeScript SDK (`@asrp/sdk`)
- 发布 Copilot CLI adapter (dogfooding)
- 发布合规测试套件
- 发布 `asrp-cli` 独立工具

### Phase 2: 生态扩展
- Python SDK (`pip install asrp`)
- 社区 adapters (Cursor, Cline, Windsurf)
- VS Code 扩展 (可视化管理 sessions)
- 协议 v0.2 (根据社区反馈修订)

### Phase 3: 高级特性
- 加密 checkpoint
- 云同步 (跨设备恢复)
- 跨工具 session 迁移 (Copilot CLI → Cursor)
- Watchdog 伴生进程
- Web dashboard

---

## 🤝 社区策略

```
开源运营计划:

Day 1 发布:
├─ GitHub repo (MIT License)
├─ 协议规范 + JSON Schema
├─ TypeScript SDK + npm 包
├─ 一个可用的 adapter (Copilot CLI)
└─ 清晰的 Contributing Guide

社区增长:
├─ 发布 Reddit (r/programming, r/ChatGPTCoding, r/cursor)
├─ Hacker News Show HN
├─ Twitter/X 技术社区
├─ 提交 PR 到 awesome-ai-tools 列表
├─ 写一篇 "Why AI CLI tools keep losing your work" 博文
└─ 在各工具的 GitHub Issues 中引用 ASRP

adapter 贡献模式:
├─ 提供 adapter 模板 + 详细文档
├─ 社区 PR → 维护者 review → 合并
├─ 每个 adapter 独立 npm 包 (@asrp/adapter-cursor)
└─ 合规测试套件自动验证 adapter 正确性
```

---

## 📊 对比：工具 vs 协议

| 维度 | 做工具 | 做协议 (ASRP) |
|------|--------|---------------|
| 竞争壁垒 | 🔴 低 — 容易被复制 | 🟢 高 — 网络效应 |
| 被厂商替代风险 | 🔴 高 | 🟢 低 — 厂商可以加入 |
| 社区参与度 | 🟡 中 | 🟢 高 — 每个工具都可以贡献 adapter |
| 开发工作量 | 🟢 小 | 🟡 中 — 需要规范设计 |
| 商业化路径 | 🟡 SaaS/付费版 | 🟡 企业支持/认证/云同步 |
| 长期影响力 | 🔴 有限 | 🟢 可能成为行业标准 |

---

*ASRP — Making AI session continuity a solved problem, not a per-tool feature.*

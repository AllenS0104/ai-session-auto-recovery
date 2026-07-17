# 可行性分析报告 — AI Session Auto-Recovery

> **日期**: 2026-04-16  
> **针对**: PROPOSAL.md 中提出的五大模块  

---

## 一、总体可行性评估

| 模块 | 技术可行性 | 落地难度 | 优先级 |
|------|-----------|---------|--------|
| 自动 Checkpoint | ✅ 高 (95%) | 🟢 低 | P0 — MVP 核心 |
| OS 信号捕获 | ✅ 高 (90%) | 🟡 中 | P0 — MVP 核心 |
| 增量 Memory 同步 | ✅ 高 (85%) | 🟡 中 | P1 — 第二阶段 |
| 断点续传恢复引擎 | 🟡 中 (75%) | 🔴 高 | P0 — MVP 核心 |
| 心跳监控 + 预警 | ✅ 高 (90%) | 🟢 低 | P2 — 锦上添花 |

### 最大风险点
- **恢复引擎的"智能"部分**：Checkpoint 数据 → 可用上下文的转化依赖 LLM 理解力，这部分效果不可控
- **跨平台信号处理**：Windows 的 `CTRL_SHUTDOWN_EVENT` 只给 ~5 秒，蓝屏/断电 = 零时间
- **与第三方 CLI 集成**：各工具没有统一 plugin API，适配成本高

---

## 二、资源占用分析

### 2.1 磁盘空间

| 项目 | 单次大小 | 累积上限 | 说明 |
|------|---------|---------|------|
| 单个 Checkpoint (JSON) | 5-50 KB | — | 仅元数据+摘要，不含文件副本 |
| 10 个滚动 Checkpoint | — | 500 KB | FIFO 淘汰 |
| 里程碑 Checkpoint | 10-80 KB | 2 MB/session | 永久保留，但数量有限 |
| SQLite session DB | 100-500 KB | 1 MB | 含 WAL 文件 |
| Memory 层 (L2-L3) | 20-100 KB | 500 KB | JSON Lines 增量追加 |
| Heartbeat 文件 | < 1 KB | < 1 KB | 单文件覆盖写入 |
| **总计/每个 session** | — | **~5 MB** | 极端情况 < 10 MB |

**结论**: 磁盘占用可忽略。即使同时跑 10 个 CLI session，总共 < 100 MB。

### 2.2 CPU 占用

| 操作 | 频率 | 单次耗时 | CPU 占比 |
|------|------|---------|---------|
| Checkpoint 序列化 (JSON.stringify) | 每 2 分钟 | 1-5 ms | ≈ 0% |
| SQLite 写入 | 事件触发 (~30次/小时) | 0.5-2 ms | ≈ 0% |
| 文件 Hash (xxHash) | 每次 checkpoint | 1-10 ms (取决于文件数) | ≈ 0% |
| Heartbeat 写入 | 每 30 秒 | < 1 ms | ≈ 0% |
| 信号处理注册 | 一次性 | < 1 ms | 0% |
| Windows Update 检测 | 每 5 分钟 | 10-50 ms (reg query) | ≈ 0% |
| **合计 CPU overhead** | — | — | **< 0.1%** |

**结论**: 对 CPU 几乎零影响。所有操作都是轻量级 I/O 操作。

### 2.3 内存占用

| 组件 | 内存占用 | 说明 |
|------|---------|------|
| State Aggregator (内存中状态) | 2-5 MB | todos + decisions + file hashes |
| Heartbeat Worker Thread | 1-2 MB | 独立线程最小开销 |
| SQLite 连接 + Cache | 1-3 MB | 默认 page cache |
| Signal Handler 注册 | < 100 KB | 几个函数引用 |
| **合计** | **5-10 MB** | 相比 CLI 本身 (200-500 MB) 可忽略 |

**结论**: 内存增量 < 2-3%，用户无感知。

---

## 三、Token 消耗分析 ⚠️ （最关键的成本问题）

### 3.1 哪些操作消耗 Token？

| 操作 | 是否消耗 Token | 说明 |
|------|---------------|------|
| Checkpoint 写入/读取 | ❌ 不消耗 | 纯本地 I/O |
| SQLite 操作 | ❌ 不消耗 | 纯本地 I/O |
| 信号捕获 + 紧急保存 | ❌ 不消耗 | 纯本地 I/O |
| 心跳监控 | ❌ 不消耗 | 纯本地 I/O |
| 文件 Hash 计算 | ❌ 不消耗 | 纯本地计算 |
| **恢复时上下文注入** | ✅ **消耗** | 作为 system prompt 注入 |
| **恢复时摘要生成** | ✅ **消耗** | 需要 LLM 总结状态 |
| **自动 Memory 提取** | ✅ **可能消耗** | 取决于实现方式 |

### 3.2 Token 消耗量估算

```
场景: 正常使用 1 小时，中途恢复 1 次

┌─────────────────────────────────────────────────────────┐
│  正常 Session Token 消耗 (无 Recovery)                    │
│                                                          │
│  用户消息:        ~2,000 tokens/小时                      │
│  AI 响应:         ~8,000 tokens/小时                      │
│  System Prompt:   ~1,500 tokens (一次性)                  │
│  Tool 调用:       ~3,000 tokens/小时                      │
│  ────────────────────────────────                        │
│  合计:            ~14,500 tokens/小时                     │
└─────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────┐
│  Recovery 额外 Token 消耗 (每次恢复)                      │
│                                                          │
│  恢复上下文注入:   ~800-2,000 tokens                      │
│    - plan 摘要:     300-500 tokens                       │
│    - todos 状态:    200-400 tokens                       │
│    - decisions:     200-500 tokens                       │
│    - git/file 状态: 100-300 tokens                       │
│    - recovery hint: 50-100 tokens                        │
│                                                          │
│  恢复摘要生成:     ~500 tokens (AI 输出)                  │
│  ────────────────────────────────                        │
│  合计:             ~1,300-2,500 tokens/次                 │
└─────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────┐
│  自动 Memory 提取 (如果用 LLM 做)                         │
│                                                          │
│  方案 A (规则引擎, 无 LLM):  0 tokens   ← 推荐 MVP      │
│  方案 B (LLM 分类):         ~200 tokens/次提取            │
│  方案 C (LLM 摘要+分类):    ~500 tokens/次提取            │
│                                                          │
│  提取频率: ~5-10次/小时                                   │
│  方案 B 额外成本: 1,000-2,000 tokens/小时                 │
└─────────────────────────────────────────────────────────┘
```

### 3.3 Token 成本比例总结

| 方案 | 额外 Token/次恢复 | 占比 (vs 正常 1h) | 费用增量 |
|------|-------------------|-------------------|---------|
| **MVP (规则引擎 + 恢复注入)** | ~1,500 tokens | **~10%** | $0.01-0.03 |
| 进阶 (+ LLM Memory 提取) | ~3,500 tokens | **~24%** | $0.03-0.08 |
| 全功能 (+ LLM 摘要) | ~5,000 tokens | **~34%** | $0.05-0.12 |

**结论**: 
- **MVP 方案几乎零额外 Token 成本** — 95% 操作是纯本地 I/O
- 恢复时一次性注入 ~1,500 tokens ≈ 正常使用 6 分钟的量，完全可接受
- **推荐 Memory 提取用规则引擎（正则 + 关键词匹配），避免 LLM 调用**

---

## 四、多 CLI 实例并发分析 ⚠️

### 4.1 冲突场景

```
用户同时打开:
  Terminal 1: Copilot CLI — 项目 A (React frontend)
  Terminal 2: Copilot CLI — 项目 B (Python backend)  
  Terminal 3: Cursor      — 项目 A (同一个项目!)
  Terminal 4: Cline       — 项目 C

潜在冲突点:
  ├─ 💥 Global Memory (L4) 写入冲突
  ├─ 💥 同项目 Project Memory (L3) 写入冲突 (Terminal 1 & 3)
  ├─ ✅ Session Memory (L2) 无冲突 (各自独立 session ID)
  └─ ✅ Checkpoint 无冲突 (各自独立目录)
```

### 4.2 解决方案

#### 策略 1: Session 隔离 (默认)

```
存储路径隔离:

~/.copilot/sessions/
├── sess-a1b2c3/          ← Terminal 1 (独立)
│   ├── checkpoints/
│   ├── session_state.db
│   └── heartbeat.json
├── sess-d4e5f6/          ← Terminal 2 (独立)
│   ├── checkpoints/
│   ├── session_state.db
│   └── heartbeat.json
└── ...

每个 CLI 实例有唯一 session ID → 零冲突
```

#### 策略 2: 共享资源加锁

```
Global Memory (L4) — 多实例共享:
  └─ 使用 SQLite WAL 模式 (支持并发读，单写)
  └─ 写入时获取 file lock
  └─ 读取无锁 (MVCC)

Project Memory (L3) — 同项目多实例共享:
  └─ 使用 advisory file lock
  └─ 或: 每个实例写自己的分片，启动时合并
     project-a/.copilot/memory/
     ├── sess-a1b2c3.jsonl   ← Copilot CLI 的记录
     ├── sess-x7y8z9.jsonl   ← Cursor 的记录
     └── merged.json         ← 启动时合并
```

#### 策略 3: Heartbeat 去重

```
恢复时处理多实例:

检测到 3 个未完成 session 属于同一项目:
  sess-a1b2c3 (Copilot CLI, 中断于 11:30)
  sess-x7y8z9 (Cursor, 中断于 11:30)
  sess-m4n5o6 (Copilot CLI, 正常完成)

恢复策略:
  1. 按时间排序，展示列表让用户选择
  2. 标记已正常完成的 session
  3. 合并同项目的 decisions (去重)
```

### 4.3 资源竞争评估

| 资源 | 4 个 CLI 并发 | 风险 | 缓解方案 |
|------|-------------|------|---------|
| CPU | 4 × 0.1% = 0.4% | ✅ 无风险 | — |
| 内存 | 4 × 10 MB = 40 MB | ✅ 无风险 | — |
| 磁盘 I/O | 4 × 30 writes/hr | ✅ 无风险 | 合并写入批次 |
| 磁盘空间 | 4 × 5 MB = 20 MB | ✅ 无风险 | — |
| SQLite 锁 | 共享 DB 写入竞争 | ⚠️ 低风险 | WAL 模式 + 重试 |
| Token | 4 × 恢复 = 6,000 tokens | ✅ 无风险 | 各自独立计费 |

**结论**: 多实例并发**基本无影响**，核心设计是 session 隔离，唯一需要注意的是共享 Memory 层的写入协调，用 SQLite WAL + file lock 即可解决。

---

## 五、最诚实的风险评估

### 能做好的 ✅
1. **Checkpoint 机制** — 纯工程问题，技术成熟，难度低
2. **信号捕获** — 各平台有成熟 API，Node.js 生态支持好
3. **心跳监控** — Worker thread + 文件写入，简单可靠
4. **多实例隔离** — Session ID 隔离方案简单有效

### 有挑战但可解决的 🟡
5. **Emergency save 时间窗口** — Windows 给 5 秒，需要严格控制保存逻辑
6. **SQLite WAL recovery** — 崩溃后 WAL 可能不完整，需要 corruption 处理
7. **跨工具适配** — 每个 CLI 工具的内部结构不同，需要 adapter 模式

### 很难做好的 🔴
8. **恢复上下文的"质量"** — Checkpoint 数据 ≠ 完整上下文，LLM 可能无法准确理解中断前的推理链
9. **蓝屏/断电恢复** — 零信号时间，只能依赖最近的定时 checkpoint，必然有 1-2 分钟数据丢失
10. **用户意图漂移** — 恢复后用户可能已经改变想法，但系统仍按旧 plan 恢复

### 坦率地说
- MVP (Checkpoint + 信号捕获 + 基础恢复) 可行性 **90%+**，能覆盖 70% 的中断场景
- 完整方案 (全部 5 模块) 可行性 **75%**，最大瓶颈在恢复质量
- **不可能做到 100% 无损恢复** — 蓝屏/断电场景必然有少量数据丢失
- **最大 ROI** 在于 MVP — 用 20% 的开发量解决 80% 的痛点

---

## 六、建议的 MVP 范围 (最小可行产品)

```
MVP 只做这些:

1. ✅ 自动 Checkpoint (每 2 分钟 + 关键事件)
   - JSON 序列化到磁盘
   - 保留最近 10 个
   
2. ✅ SIGTERM/SIGHUP/CTRL_CLOSE 信号捕获
   - Emergency checkpoint
   - SQLite flush
   
3. ✅ 启动时检测 + 恢复提示
   - 发现未完成 session → 展示摘要 → 用户选择恢复/放弃
   - 恢复 = 注入 checkpoint 数据作为上下文

MVP 不做:
   ❌ LLM 驱动的 Memory 提取
   ❌ 心跳监控
   ❌ Windows Update 预警
   ❌ 跨工具适配
   ❌ 云同步
```

**MVP 预估资源**:
- 开发: 2 人 × 2-3 周
- 额外资源占用: CPU < 0.1%, 内存 < 10 MB, 磁盘 < 5 MB
- 额外 Token 消耗: 每次恢复 ~1,500 tokens (~10% overhead)

---

*本分析基于当前主流 AI CLI 工具的架构和 Node.js 运行时环境。实际数据可能因具体实现而有差异。*

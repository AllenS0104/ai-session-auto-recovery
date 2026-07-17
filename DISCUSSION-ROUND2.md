# 第二轮深度讨论纪要 — 实施细节确认

> **日期**: 2026-04-16  
> **议题**: MVP 落地前的细节确认、注意点、模式选择  
> **前置文档**: PROPOSAL.md, FEASIBILITY.md

---

## 📋 讨论议程

1. [产品形态与交付模式](#1-产品形态与交付模式)
2. [Checkpoint 机制细节](#2-checkpoint-机制细节)
3. [恢复模式与用户体验](#3-恢复模式与用户体验)
4. [数据安全与隐私](#4-数据安全与隐私)
5. [边界情况与防御性设计](#5-边界情况与防御性设计)
6. [版本兼容与升级策略](#6-版本兼容与升级策略)
7. [测试策略](#7-测试策略)
8. [待决议项汇总](#8-待决议项汇总)

---

## 1. 产品形态与交付模式

### 1.1 核心问题：这个工具以什么形式存在？

```
方案对比:

┌──────────────────┬────────────────┬────────────────┬────────────────┐
│                  │  A. npm 包     │  B. 独立 CLI   │  C. SDK/Library│
│                  │  (嵌入式)      │  (伴生进程)     │  (集成式)      │
├──────────────────┼────────────────┼────────────────┼────────────────┤
│ 安装方式          │ npm install    │ brew/scoop     │ import/require │
│ 运行方式          │ 被宿主CLI调用   │ 独立后台运行    │ 嵌入宿主代码    │
│ 与宿主关系        │ 依赖库         │ 独立进程/IPC    │ 深度集成       │
│ 适配多工具难度     │ 🔴 每个都要改  │ 🟢 通用        │ 🟡 需要 adapter│
│ 获取上下文能力     │ 🟢 直接访问    │ 🔴 需要 IPC    │ 🟢 直接访问    │
│ 宿主崩溃时存活     │ 🔴 一起死      │ 🟢 独立存活    │ 🔴 一起死      │
│ 开发复杂度        │ 🟢 低          │ 🟡 中          │ 🟢 低          │
└──────────────────┴────────────────┴────────────────┴────────────────┘
```

### 1.2 推荐: 混合模式 (A+B)

```
┌─────────────────────────────────────────────────────┐
│  AI CLI 宿主进程 (Copilot CLI / Cursor / etc.)       │
│                                                      │
│  ┌────────────────────────────────────────────┐      │
│  │  recovery-sdk (npm package, 嵌入式)         │      │
│  │                                             │      │
│  │  • checkpoint.save(state)                   │      │
│  │  • checkpoint.load(sessionId)               │      │
│  │  • signals.register(callback)               │      │
│  │  • recovery.detect() → RecoveryManifest     │      │
│  └──────────────┬─────────────────────────────┘      │
│                 │ 写入                                │
│                 ▼                                     │
│  ~/.copilot/sessions/{id}/  (磁盘)                    │
│                                                      │
└──────────────────────────────────────────────────────┘
         │ 
         │ spawn (仅在需要时)
         ▼
┌─────────────────────────────────────────────────────┐
│  recovery-watchdog (独立伴生进程, 可选)               │
│                                                      │
│  • 监控宿主进程心跳                                    │
│  • 宿主死亡 → 标记 session 需恢复                      │
│  • Windows Update 预警                               │
│  • 资源占用: ~5 MB 内存, ~0% CPU                      │
│                                                      │
│  注意: MVP 阶段可以不做 watchdog                       │
│  仅靠 SDK 内的信号捕获 + 定时 checkpoint 已覆盖 80%    │
└─────────────────────────────────────────────────────┘
```

### 1.3 接口设计草案

```typescript
// recovery-sdk 核心 API

interface RecoverySDK {
  // 初始化 — 宿主启动时调用一次
  init(config: RecoveryConfig): Promise<void>;
  
  // Checkpoint 操作
  checkpoint: {
    save(state: SessionState): Promise<CheckpointId>;
    load(checkpointId: string): Promise<SessionState>;
    list(sessionId: string): Promise<CheckpointMeta[]>;
    prune(sessionId: string, keep?: number): Promise<void>;
  };
  
  // 恢复检测 — 启动时调用
  recovery: {
    detect(): Promise<RecoveryCandidate[]>;
    restore(sessionId: string): Promise<SessionState>;
    dismiss(sessionId: string): Promise<void>;
  };
  
  // 信号处理 — init 时自动注册，也可手动
  signals: {
    onShutdown(callback: () => void): void;
    onEmergency(callback: () => void): void;
  };
  
  // 生命周期
  shutdown(): Promise<void>;  // 优雅关闭，最终 checkpoint
}

interface RecoveryConfig {
  sessionId: string;
  workingDirectory: string;
  storageRoot?: string;         // 默认 ~/.copilot/sessions/
  checkpointInterval?: number;  // 默认 120_000 (2分钟)
  maxCheckpoints?: number;      // 默认 10
  enableWatchdog?: boolean;     // 默认 false (MVP)
}

interface SessionState {
  plan?: string;                // plan.md 内容
  todos?: TodoItem[];
  decisions?: Decision[];
  fileChanges?: FileChange[];
  conversationSummary?: string;
  currentTask?: string;
  gitState?: GitState;
  custom?: Record<string, unknown>;  // 宿主自定义数据
}
```

### ⚠️ 待决议
- [ ] **决议 1.1**: MVP 是否包含 watchdog 伴生进程？还是纯 SDK 模式？
- [ ] **决议 1.2**: 是否需要提供 CLI 命令（如 `ai-recover list`、`ai-recover restore`）让用户手动管理？
- [ ] **决议 1.3**: 目标宿主是仅 Copilot CLI，还是第一天就设计通用 adapter？

---

## 2. Checkpoint 机制细节

### 2.1 Checkpoint 触发时机的精确定义

```
⏱ 定时触发:
│
├─ 间隔: 2 分钟 (可配置)
├─ 计时器类型: setInterval → 不精确但足够
├─ 空闲优化: 如果上次 checkpoint 后无任何变化 → 跳过
│  (通过 dirty flag 控制，任何状态变更设 dirty=true)
└─ 注意: 不要用 setTimeout 递归 — 递归深度问题

📌 事件触发 (每次都 save? 还是 debounce?):
│
├─ 用户消息发送后         → ✅ 立即 save (关键节点)
├─ AI 响应完成后          → ⚠️ debounce 2秒 (避免流式输出中频繁触发)
├─ 文件 edit/create 后    → ✅ 立即 save (数据变更)
├─ 命令执行完成后         → ⚠️ debounce 5秒 (命令可能连续执行)
├─ Plan 更新后            → ✅ 立即 save
├─ Todo 状态变更后        → ✅ 立即 save
├─ Git commit 后          → ✅ 立即 save + 标记为里程碑
└─ 测试全通过后           → ✅ 立即 save + 标记为里程碑

🎯 里程碑触发 (永久保留):
│
├─ git commit
├─ 所有测试通过
├─ 用户显式 /checkpoint 命令
└─ session 正常结束
```

### 2.2 Checkpoint 内容粒度 — 什么该存什么不该存

```
✅ 必须存 (恢复的关键信息):
├─ todos 列表及状态
├─ plan.md 内容 (或 hash + 路径)
├─ 关键决策记录
├─ 当前正在执行的任务描述
├─ working directory
├─ git branch + last commit hash
├─ 未提交文件列表
└─ recovery hint (一句话描述"接下来该做什么")

⚠️ 可选存 (增加恢复质量但占空间):
├─ 最近 3 轮对话摘要 (不是原文!)
├─ 文件变更的 diff 摘要
├─ 命令执行历史 (最近 10 条)
└─ 用户偏好/风格备注

❌ 不存 (隐私/性能/冗余):
├─ 完整对话历史 (太大，且含敏感信息)
├─ 文件完整内容 (冗余，文件在磁盘上)
├─ API key / token / credential
├─ 环境变量
└─ 二进制文件内容
```

### 2.3 Checkpoint 写入的原子性保证

```
问题: 写入 checkpoint 时进程被杀 → 文件损坏

解决: Write-Ahead + Rename 模式

  1. 写入临时文件:  cp-xxxx.json.tmp
  2. fsync() 确保刷盘
  3. 原子 rename:   cp-xxxx.json.tmp → cp-xxxx.json
  4. 删除旧的超限 checkpoint

  即使在步骤 1-2 被杀:
    → .tmp 文件存在但不完整
    → 恢复时忽略 .tmp 文件
    → 使用上一个完整的 checkpoint

  代码示例:
  async function atomicWrite(path, data) {
    const tmp = path + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(data));
    await fs.fdatasync(await fs.open(tmp, 'r'));  // 确保刷盘
    await fs.rename(tmp, path);                    // 原子操作
  }
```

### ⚠️ 待决议
- [ ] **决议 2.1**: 事件触发的 debounce 时间？(建议: 关键事件立即，非关键事件 2-5 秒)
- [ ] **决议 2.2**: 对话摘要是否纳入 checkpoint？(增加 ~500 bytes，但恢复质量提升明显)
- [ ] **决议 2.3**: 里程碑 checkpoint 的保留上限？(建议: 每 session 最多 20 个)
- [ ] **决议 2.4**: checkpoint 是否压缩？(gzip 可减小 60-70%，但增加 ~5ms 延迟)

---

## 3. 恢复模式与用户体验

### 3.1 三种恢复模式

```
┌─────────────────────────────────────────────────────────────┐
│  Mode A: 交互式恢复 (推荐默认)                                │
│                                                              │
│  CLI 启动 → 检测到中断 session → 展示摘要 → 用户选择          │
│                                                              │
│  ┌──────────────────────────────────────────────────────┐    │
│  │ ⚠️  检测到上次会话异常中断                              │    │
│  │                                                       │    │
│  │ 📁 项目: task-manager-api                             │    │
│  │ 🕐 中断时间: 2026-04-16 11:30 (1小时前)                │    │
│  │ 📊 进度: 3/7 todos 完成                                │    │
│  │ 📝 当前任务: 实现 auth 路由                             │    │
│  │                                                       │    │
│  │ [1] 恢复并继续                                         │    │
│  │ [2] 查看详细状态                                       │    │
│  │ [3] 忽略，开始新会话                                    │    │
│  │ [4] 删除此恢复点                                       │    │
│  └──────────────────────────────────────────────────────┘    │
│                                                              │
│  优点: 用户有控制权，透明                                      │
│  缺点: 多一步交互                                             │
└─────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│  Mode B: 静默恢复                                            │
│                                                              │
│  CLI 启动 → 检测到中断 → 自动加载上下文 → 显示通知            │
│                                                              │
│  ┌──────────────────────────────────────────────────────┐    │
│  │ ℹ️  已自动恢复上次会话 (中断于 11:30)                    │    │
│  │     项目: task-manager-api | 进度: 3/7                 │    │
│  │     输入 /recovery-info 查看详情                        │    │
│  └──────────────────────────────────────────────────────┘    │
│                                                              │
│  优点: 无缝体验，零额外操作                                    │
│  缺点: 用户可能不想恢复；恢复错了 session 会困惑                │
└─────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│  Mode C: 按需恢复                                            │
│                                                              │
│  CLI 启动 → 正常开始 → 用户主动输入 /recover 触发              │
│                                                              │
│  $ /recover
│  找到 2 个可恢复的会话:
│    1. task-manager-api (11:30, 3/7 done)
│    2. blog-redesign (昨天, 5/5 done ✓)
│  选择恢复哪个? [1/2/取消]
│                                                              │
│  优点: 完全用户主导，不干扰正常流程                             │
│  缺点: 用户可能忘记/不知道有此功能                              │
└─────────────────────────────────────────────────────────────┘
```

### 3.2 恢复后的上下文注入策略

```
策略 A: System Prompt 注入 (推荐 MVP)
─────────────────────────────────────
  恢复数据 → 格式化为 markdown → 作为 system message 注入
  
  优点: 简单，所有 LLM 都支持
  缺点: 占用 context window，大约 800-2000 tokens
  
  实现:
    const recoveryContext = formatRecoveryContext(checkpoint);
    session.systemMessages.push({
      role: 'system',
      content: `[Recovery Context]\n${recoveryContext}`
    });

策略 B: 分层注入
─────────────────
  核心信息 → system prompt (固定)
  补充信息 → 首条 assistant message (可被截断)
  
  system: "你正在恢复一个中断的 session，项目是 X，进度是 Y"
  assistant: "根据上次的 checkpoint，我来总结一下当前状态..."
  
  优点: 核心信息不会被截断
  缺点: 实现稍复杂

策略 C: Tool-based 注入
─────────────────────────
  恢复信息注入为 tool result (类似 SQL query result)
  
  优点: 与现有 tool 调用机制一致
  缺点: 需要定义虚拟 tool
```

### 3.3 多 session 恢复的优先级规则

```
当检测到多个可恢复 session 时:

排序规则:
  1. 同目录 session 优先 (cwd 匹配)
  2. 未完成 > 已完成
  3. 中断时间越近越优先
  4. in_progress todos 越多越优先

自动选择条件 (仅 Mode B 静默恢复时):
  如果只有 1 个 session 且 cwd 匹配 且 中断 < 24 小时
  → 自动恢复
  否则
  → 降级为 Mode A 交互式
```

### ⚠️ 待决议
- [ ] **决议 3.1**: 默认恢复模式？(建议: Mode A 交互式)
- [ ] **决议 3.2**: 恢复数据注入方式？(建议: 策略 A — System Prompt)
- [ ] **决议 3.3**: session 超过多久不再提示恢复？(建议: 7 天)
- [ ] **决议 3.4**: 是否提供 `/checkpoint` 命令让用户手动触发保存？

---

## 4. 数据安全与隐私

### 4.1 Checkpoint 中的敏感数据风险

```
⚠️ 风险清单:

高风险:
├─ 对话中可能包含 API keys、密码
│  → 缓解: checkpoint 不存对话原文，只存摘要
│  → 摘要由规则引擎生成，不含具体值
│
├─ 代码片段可能包含硬编码 secret
│  → 缓解: 不存文件内容，只存 hash + 路径
│
└─ git diff 可能暴露敏感改动
   → 缓解: 只存文件名列表，不存 diff 内容

中风险:
├─ project path 暴露用户目录结构
│  → 接受: 必要信息，无法避免
│
└─ decision log 可能包含业务逻辑细节
   → 接受: 仅本地存储，风险可控
```

### 4.2 存储安全措施

```
MVP (最低要求):
├─ 文件权限: 仅当前用户可读写 (chmod 600 / Windows ACL)
├─ 存储位置: 用户 home 目录下 (~/.copilot/)
├─ 不上传: 所有数据纯本地，不经过网络
└─ 清理: 提供 /recover clear-all 命令彻底删除

增强 (Phase 2+):
├─ 加密: AES-256 加密 checkpoint 文件
│  → key 从用户 OS keychain 获取
│  → Windows: Credential Manager
│  → macOS: Keychain
│  → Linux: libsecret
├─ 内容扫描: 写入前用正则扫描常见 secret 模式
│  → AWS key, GitHub token, password=, etc.
│  → 检测到 → 替换为 [REDACTED]
└─ 审计日志: 记录谁/何时访问了 checkpoint
```

### ⚠️ 待决议
- [ ] **决议 4.1**: MVP 是否需要加密？(建议: 不需要，文件权限足够)
- [ ] **决议 4.2**: 是否需要 secret 扫描？(建议: MVP 不需要，因为不存对话原文)
- [ ] **决议 4.3**: checkpoint 数据是否允许用户导出/分享？

---

## 5. 边界情况与防御性设计

### 5.1 关键边界情况

```
Case 1: 磁盘空间不足
─────────────────────
  检测: 写入前检查剩余空间 (需 > 10 MB)
  处理: 
    空间不足 → 删除最旧 checkpoint → 重试
    仍然不足 → log warning → 跳过本次 checkpoint
    紧急保存时 → 写入最小化数据 (仅 todos + current_task)

Case 2: Checkpoint 文件损坏
───────────────────────────
  检测: JSON.parse 失败 / checksum 不匹配
  处理:
    单个损坏 → 跳过，使用上一个完整的 checkpoint
    全部损坏 → 通知用户 "无法恢复，建议从 git 状态重建"
    预防: 写入时计算 CRC32 校验和，读取时验证

Case 3: SQLite WAL 损坏
────────────────────────
  检测: 打开数据库报 SQLITE_CORRUPT
  处理:
    尝试 1: PRAGMA integrity_check → 如果部分可读 → 导出可用数据
    尝试 2: 从最近 checkpoint 重建 session DB
    尝试 3: 放弃 DB，仅从 JSON checkpoint 恢复

Case 4: 恢复时 cwd 已改变或项目已删除
──────────────────────────────────────
  检测: checkpoint.workingDirectory 不存在
  处理:
    → 通知用户: "原项目目录不存在: /old/path"
    → 询问: 是否在当前目录恢复？/ 指定新目录？/ 放弃？

Case 5: 恢复时 git 分支已改变
─────────────────────────────
  检测: current branch ≠ checkpoint.gitState.branch
  处理:
    → 通知用户: "⚠️ 分支已从 feature/auth 切换到 main"
    → 询问: 切回原分支恢复？/ 在当前分支恢复？/ 放弃？

Case 6: 恢复时文件已被外部修改
──────────────────────────────
  检测: file hash ≠ checkpoint.fileChanges[].hash
  处理:
    → 列出变更文件
    → 通知: "以下文件在中断后被修改，恢复可能不准确"
    → 建议: 用户自行确认后继续

Case 7: 定时器在长时间运行命令期间触发
──────────────────────────────────────
  场景: npm install 运行中 → 2 分钟到 → checkpoint
  处理:
    → checkpoint 正常保存，标记 "命令执行中: npm install"
    → 恢复时不会重新执行命令，只提示用户

Case 8: 多个 emergency checkpoint 同时写入 (多 session)
───────────────────────────────────────────────────────
  场景: Windows 关机 → 4 个 CLI 同时收到信号 → 同时写磁盘
  处理:
    → 各自写到独立目录，无冲突
    → I/O 竞争: SSD 上 4 个并发小文件写入 < 50ms，可接受
```

### 5.2 降级策略

```
完整恢复失败时的降级路径:

Level 1 (最佳): 完整 checkpoint 恢复
  → 所有数据完整，恢复体验最好

Level 2: 部分 checkpoint + git 状态补充
  → checkpoint 部分损坏
  → 通过 git log/diff 补充缺失信息

Level 3: 仅 emergency checkpoint
  → 只有 todos + current_task
  → 需要 AI 重新分析项目状态

Level 4: 仅 git 状态推断
  → 无 checkpoint 可用
  → 通过 git status/log/diff 推断用户可能在做什么
  → "检测到 feature/auth 分支有未提交更改，是否需要继续这项工作？"

Level 5: 完全重建
  → 无任何恢复数据
  → 提示用户: "无法恢复上次会话，请重新描述你的任务"
```

### ⚠️ 待决议
- [ ] **决议 5.1**: checkpoint 是否包含 CRC32 校验和？(建议: 是)
- [ ] **决议 5.2**: 磁盘空间最低阈值？(建议: 10 MB)
- [ ] **决议 5.3**: git 分支不匹配时的默认行为？(建议: 提示用户选择)

---

## 6. 版本兼容与升级策略

### 6.1 Checkpoint 格式版本化

```json
{
  "format_version": "1.0.0",
  "min_compatible_version": "1.0.0",
  "checkpoint_id": "cp-xxxx",
  ...
}
```

```
版本兼容策略:

读取时:
  if (checkpoint.format_version === currentVersion)
    → 正常读取
  else if (checkpoint.format_version >= min_compatible_version)
    → 兼容模式读取 (忽略未知字段)
  else
    → 警告: "此 checkpoint 由旧版本创建，部分数据可能无法恢复"
    → 尽力恢复 (best-effort)

写入时:
  → 总是使用当前最新版本
  → 包含 min_compatible_version 字段

升级迁移:
  → 不做自动迁移 (checkpoint 是短期数据，旧的自然淘汰)
  → 如果需要: 提供 recovery-sdk migrate 命令
```

### ⚠️ 待决议
- [ ] **决议 6.1**: 是否需要向前兼容旧版 checkpoint？(建议: best-effort，不强制)

---

## 7. 测试策略

### 7.1 如何测试"崩溃恢复"？

```
单元测试:
├─ Checkpoint 序列化/反序列化
├─ 原子写入 (模拟中途失败)
├─ FIFO 淘汰逻辑
├─ 恢复检测逻辑
├─ 多 session 排序/过滤
└─ 边界情况 (磁盘满、文件损坏、目录不存在)

集成测试:
├─ 完整 save → kill → restore 流程
├─ 信号处理 (发送 SIGTERM → 验证 emergency checkpoint)
├─ SQLite WAL recovery
└─ 多实例并发写入

模拟崩溃测试:
├─ 方法 1: process.kill(pid, 'SIGKILL') — 模拟强杀
├─ 方法 2: 写入中途 mock fs.rename 抛异常 — 模拟原子性失败  
├─ 方法 3: 注入 latency → setTimeout 中途 SIGTERM — 模拟信号竞争
└─ 方法 4: Docker 容器 → docker stop/docker kill — 模拟不同关机行为

E2E 测试:
├─ 启动 CLI → 模拟工作 → kill -9 → 重启 → 验证恢复
├─ 多窗口并发 → 全部 kill → 重启 → 验证独立恢复
└─ 长时间运行 (1 小时) → 验证 checkpoint 数量和磁盘占用
```

### ⚠️ 待决议
- [ ] **决议 7.1**: 是否需要 CI 中的崩溃模拟测试？(建议: 需要，但可以 Phase 2)
- [ ] **决议 7.2**: 测试框架选择？(建议: Vitest — 快速、支持 ESM)

---

## 8. 待决议项汇总

### 高优先级 (阻塞 MVP 开发)

| ID | 问题 | 建议 | 状态 |
|----|------|------|------|
| 1.1 | MVP 是否包含 watchdog？ | ❌ 不含，纯 SDK | ⏳ 待确认 |
| 1.2 | 是否提供 CLI 管理命令？ | ✅ 提供 `/recover` 和 `/checkpoint` | ⏳ 待确认 |
| 1.3 | 目标宿主范围？ | 先做 Copilot CLI，API 设计兼顾通用 | ⏳ 待确认 |
| 3.1 | 默认恢复模式？ | Mode A 交互式 | ⏳ 待确认 |
| 3.2 | 上下文注入方式？ | System Prompt 注入 | ⏳ 待确认 |

### 中优先级 (影响实现质量)

| ID | 问题 | 建议 | 状态 |
|----|------|------|------|
| 2.1 | 事件 debounce 时间 | 关键事件即时，非关键 2-5 秒 | ⏳ 待确认 |
| 2.2 | 对话摘要是否纳入 checkpoint | ✅ 纳入 (提升恢复质量) | ⏳ 待确认 |
| 2.3 | 里程碑 checkpoint 上限 | 20 个/session | ⏳ 待确认 |
| 3.3 | 超时不恢复阈值 | 7 天 | ⏳ 待确认 |
| 5.1 | 是否包含 CRC32 校验 | ✅ 包含 | ⏳ 待确认 |

### 低优先级 (Phase 2+ 决定)

| ID | 问题 | 建议 | 状态 |
|----|------|------|------|
| 2.4 | checkpoint 是否压缩 | Phase 2 考虑 | 延后 |
| 3.4 | 手动 `/checkpoint` 命令 | ✅ 提供 | 延后 |
| 4.1 | MVP 是否加密 | ❌ 不需要 | 延后 |
| 4.2 | secret 扫描 | ❌ MVP 不需要 | 延后 |
| 6.1 | 旧版 checkpoint 兼容 | best-effort | 延后 |
| 7.1 | CI 崩溃模拟测试 | Phase 2 | 延后 |

---

## 9. 下一步行动

```
确认完上述决议后:

 1. 初始化项目骨架 (TypeScript + Vitest)
 2. 实现 Checkpoint 核心 (save/load/prune)
 3. 实现信号捕获 (SIGTERM + Windows handler)
 4. 实现恢复检测 (detect + restore)
 5. 编写单元测试
 6. 编写集成测试 (模拟崩溃)
 7. 编写使用文档
 8. 发布 npm 包 (beta)
```

---

*请各位参会者对待决议项逐一确认，确认完成后即可启动开发。*

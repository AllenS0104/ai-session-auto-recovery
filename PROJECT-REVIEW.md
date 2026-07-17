# 项目整理与下一步会议纪要

> **日期**: 2026-04-16  
> **项目**: ASRP — AI Session Recovery Protocol

---

## 一、会议结论

项目方向已经比较清晰：**协议优先，工具落地**。

也就是说：

- **长期**：把 ASRP 做成 AI CLI 的开放恢复协议
- **短期**：先用一个可工作的 Copilot CLI 恢复工具来验证价值

这是一个很稳的路径，因为它同时满足两件事：

1. 用户今天就能用上
2. 项目未来不容易被单一厂商功能替代

---

## 二、当前项目现状

### 已完成

- 协议定位与愿景明确：从“单一工具”升级为“开放标准”
- 初始提案、可行性分析、细节讨论纪要已成体系
- TypeScript CLI 原型已实现并跑通
- 已验证能直接读取 Copilot CLI 的真实本地 session 数据
- 已验证能生成恢复上下文并复制到剪贴板

### 已跑通的命令

```bash
asrp status
asrp list
asrp recover <session-id>
asrp recover <session-id> --copy
asrp inspect <session-id>
```

### 已验证的真实效果

- 成功扫描本机大量 Copilot 历史 session
- 成功识别 active / completed / interrupted / stale 状态
- 成功从真实 session 中提取：
  - plan.md
  - todos / todo_deps
  - events.jsonl 中的用户请求与工具调用
  - 最近文件变更
  - 恢复提示

---

## 三、项目的真正亮点

### 1. 不改 Copilot CLI 源码

这是关键优势。因为 GitHub Copilot CLI 不允许改造源码，但它已经把 session 数据落盘了。

ASRP 当前原型采用的是：

**读取现有数据 → 识别异常退出 → 生成恢复上下文**

这条路合规、轻量、可立即落地。

### 2. 零 Token 成本

整个恢复流程目前是纯本地：

- 不调用远端模型
- 不消耗额外 token
- 不依赖云端服务

### 3. 方向有扩展性

今天先支持 Copilot CLI，
明天可以做：

- Cursor adapter
- Cline adapter
- Windsurf adapter
- 标准化导出/导入格式

---

## 四、目前仍然存在的缺口

### 工程层面

- 还没有系统化单元测试 / 集成测试
- 还没有正式发布 npm 包
- 还没有 `clean` / `export` / `watch` 等完整命令
- 还没有真正把 ASRP JSON Schema 落到代码校验

### 产品层面

- 输出内容还偏“技术化”，可以进一步分层
- 还没有交互式恢复流程（例如选择恢复哪个 session）
- 还没有针对普通用户的极简 onboarding

### 协议层面

- 目前更像“Copilot CLI 恢复器”
- 距离“跨工具统一协议”还差：
  - schema 文件
  - 合规测试套件
  - adapter 接入规范

---

## 五、建议保留的三种模式

### Mode A — Passive Recover Mode（当前主线）

用户 session 中断后，运行：

```bash
asrp recover --copy
```

优点：

- 最容易落地
- 对现有工具零侵入
- 可以立刻验证用户价值

### Mode B — Export / Backup Mode（下一步）

用户主动导出一个标准化 ASRP 包：

```bash
asrp export <session-id> -o backup.json
```

价值：

- 便于迁移
- 便于分享
- 便于调试与协议标准化

### Mode C — Watch / Guard Mode（后续增强）

后台观察 session 状态，主动做 checkpoint 和恢复提示。

价值更高，但复杂度也更高，建议放到第二阶段。

---

## 六、下一步建议：按优先级推进

### P0：把原型变成“可公开试用”的 beta

这是最值得马上做的。

包含：

1. 补 README 与安装说明
2. `npm link` / 本地可执行
3. 完善错误处理与输出格式
4. 加最基本的测试
5. 加 `export` 和 `clean` 命令

### P1：把“工具”提升为“协议”

包含：

1. 落地 JSON Schema 文件
2. 增加 schema 校验
3. 设计 adapter 接口
4. 写“for tool authors”接入文档

### P2：开始小范围真实用户验证

建议找 3 类用户试用：

- 重度 Copilot CLI 用户
- 多工具切换用户
- 经常遇到 Windows 自动重启的开发者

收集他们最关心的 3 件事：

1. 恢复内容够不够用
2. 命令是否简单
3. 是否真的减少了“重新解释背景”的痛苦

---

## 七、我给这个项目的判断

### 结论

**值得继续，而且值得尽快做成 beta。**

原因不是“概念新”，而是：

- 痛点真实
- 今天已经有工作原型
- 成本低
- 可快速验证
- 还有机会往开放标准演进

### 最重要的一条原则

> **先让人用起来，再让生态跟进。**

不要一开始就只写协议文档。  
应该一边沉淀协议，一边用 Copilot CLI 原型做 dogfooding。

---

## 八、推荐的下一阶段目标

下一阶段不要做太散，建议只盯住一个目标：

> **把 ASRP 做成一个别人今天就能安装、明天就愿意继续用的恢复工具。**

只要这个目标跑通，协议化、适配器、社区化都会更容易。

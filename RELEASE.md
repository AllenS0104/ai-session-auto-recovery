# RELEASE.md — ASRP 发布运行手册（v0.1）

本文件把「把 `asrp-cli` 发到 npm 并交付给第一批 dogfooding 用户」拆成可执行步骤。
之所以单列，是因为下面几步需要**人类的账号与凭据**（npm 登录、创建 GitHub 仓库），
CLI 代理无法代为完成。工程侧的发布就绪工作（`files` 白名单、`prepublishOnly`、LICENSE、
干净 tarball、`asrp doctor`）已完成并验证。

---

## 状态速览

| 项 | 状态 |
| --- | --- |
| 构建 `npm run build` | ✅ 通过 |
| 测试 `npm test` | ✅ 30/30 通过 |
| `npm pack` tarball | ✅ 仅 6 文件 / ~19 kB（dist、schema、README、LICENSE、package.json）|
| LICENSE (MIT) | ✅ 已添加 |
| 发布元数据 | ✅ files/engines/prepublishOnly 就位 |
| **npm 包名** | ✅ 已定稿 `asrp-cli`（无 scope，npm 上未被占用）|
| **GitHub 仓库** | ⏳ 需人工创建（见下）|
| `npm publish` | ⏳ 待 GitHub 仓库 + npm login 完成 |

---

## 发布前必做（按顺序）

### 1. 创建并推送 GitHub 仓库
`package.json` 的 `repository` / `bugs` / `homepage` 及 README 内文档链接都指向
`github.com/AllenS0104/ai-session-auto-recovery`，该仓库**尚未创建**。发布前先建好并推送，
否则 npm 包主页的 Repository / Issues 链接会是死链。

```bash
git init
git add .
git commit -m "chore: ASRP v0.1"
git branch -M main
git remote add origin https://github.com/AllenS0104/ai-session-auto-recovery.git
git push -u origin main
```

### 2. 包名（已定稿）
包名已定为无 scope 的 **`asrp-cli`**（与 bin 名 `asrp` 一致，`npm view asrp-cli` 确认未被占用）。
无 scope 包默认公开发布，无需 `publishConfig.access`。如未来要转品牌 scope（`@asrp/cli`），
需先在 npm 创建 `asrp` 组织。

### 3. 登录并发布
```bash
npm login
npm publish        # prepublishOnly 会自动先跑 build + test，任一失败则中止
```

### 4. 发布后自检
```bash
npm view <定稿包名> version
npm install -g <定稿包名>
asrp doctor        # 全新机器上应能看到环境诊断
```

---

## 首批 dogfooding 用户验证清单（P2 目标）

面向 3 类用户（重度 Copilot CLI 用户 / 多工具切换用户 / 常遇系统自动重启的开发者），
每人跑一遍并回收反馈：

1. `asrp doctor` — 环境是否一次通过？`!` 项是否让人困惑？
2. `asrp status` / `asrp recover` — 恢复内容够不够用，能否直接粘回新会话继续？
3. `asrp export -o backup.json` — 导出包是否可读、可迁移？
4. 命令是否简单、是否真的减少了「重新解释背景」的痛苦？

反馈聚焦三点：**恢复内容够不够用 / 命令是否简单 / 是否真的省事**。

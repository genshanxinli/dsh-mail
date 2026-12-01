# dsh-mail

DeepSeek Harness (`dsh`) 邮件收发插件（POP3 只读收信 + SMTP 发信，支持收件箱/发件箱分类、中文 UTF-8/GBK 解码、`/mail` Skill 与 Web UI 面板）。

## 安装方法

### 1. 通过 DSH CLI 安装（推荐）
```bash
# 从 GitHub 安装到 web profile（桌面端可将 web 替换为 desktop）
dsh plugin --profile web add https://github.com/genshanxinli/dsh-mail.git

# 或本地源码软链开发安装
dsh plugin --profile web add link:/path/to/dsh-mail
```

### 2. 通过 Web UI 安装
打开 DSH Web 界面 → **插件** → 输入仓库地址 `https://github.com/genshanxinli/dsh-mail.git` 安装并启用，重启 `dsh web` 即可生效。

## 配置账号与授权码

支持以下三种方式（优先级从高到低）：
1. **Web UI 图形化配置（最简单）**：点击左侧边栏 **「邮箱」** → 右上角 **「设置」** 按钮，填入邮箱账号、客户端授权码（及 POP3/SMTP 地址，网易灵犀默认 `pophz.qiye.163.com:995` / `smtphz.qiye.163.com:465`），保存后自动以 `600` 权限写入 `~/.dsh/dsh-mail.json`。
2. **本机配置文件**：手动创建 `~/.dsh/dsh-mail.json`（`chmod 600`）：
   ```json
   {
     "email": "user@example.com",
     "password": "<客户端授权码>"
   }
   ```
3. **环境变量**：`DSH_MAIL_USER` 与 `DSH_MAIL_PASS`。

> 严禁将真实授权码硬编码或提交到 Git 仓库。

## 使用方式
- **会话内显式调用**：在聊天框输入 `/mail 查一下今天最新邮件` 或 `/mail 给 xx@example.com 发一封测试邮件`，模型会自动识别并调用对应工具。
- **Web UI 面板**：点击左侧 **「邮箱」** 图标，可切换 **收件箱 / 发件箱**、搜索、阅读正文、写邮件与快速回复。
- **Agent 工具**：`mail`（统一工具，通过 `action`: `list` | `search` | `read` | `send` | `reply` 分发）。

## 测试
```bash
npm test
```

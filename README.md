# dsh-mail

DeepSeek Harness (`dsh`) 邮件收发插件（支持 POP3 收信 + SMTP 发信，适配网易灵犀办公 / 企业邮箱）。

## 已验证的服务器参数（网易灵犀办公）
- **POP3（SSL）**：`pophz.qiye.163.com:995`（只读模式，代码层严格禁止发送 `DELE` 命令）
- **SMTP（SSL）**：`smtphz.qiye.163.com:465`
- **认证方式**：邮箱账号 + 客户端授权码（支持 UTF-8 / GBK / GB2312 中文 MIME 编码）

## 配置方式（优先级从高到低）
1. **DSH 插件 `Config`**（在 DSH 设置面板或 `cordis.patch.yml` 中配置 `email`、`password` 等字段）
2. **环境变量**：
   - `DSH_MAIL_USER`（或 `DSH_MAIL_EMAIL`）
   - `DSH_MAIL_PASS`（或 `DSH_MAIL_AUTH_CODE`）
   - 可选：`DSH_MAIL_POP3_HOST`、`DSH_MAIL_POP3_PORT`、`DSH_MAIL_SMTP_HOST`、`DSH_MAIL_SMTP_PORT`
3. **本机配置文件**：`~/.dsh/dsh-mail.json`（或 `$DSH_HOME/dsh-mail.json`）

```json
{
  "email": "user@example.com",
  "password": "<客户端授权码>"
}
```

> 请勿将授权码硬编码或提交到 Git 仓库。

## 已注册的 Agent 工具
- `mail_list`：分页获取最新邮件列表（主题、发件人、收件人、时间、UID、序号），支持本地索引缓存
- `mail_search`：按关键词、发件人、主题或时间范围搜索（增量同步邮件头到本地轻量索引）
- `mail_read`：读取指定邮件正文（纯文本或 HTML 转文本）及附件列表，支持按需保存附件到本地目录
- `mail_send`：通过 SMTP 发送新邮件（支持纯文本、HTML、抄送/密送及附件）
- `mail_reply`：回复指定邮件（自动设置 `In-Reply-To`、`References` 与 `Re:` 主题，支持 `replyAll`）

## 测试
```bash
npm test
```

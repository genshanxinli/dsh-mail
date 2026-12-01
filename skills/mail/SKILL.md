---
name: mail
description: 使用 dsh-mail 插件查询、搜索、阅读、发送和回复邮件（POP3 收信 / SMTP 发信）。当用户输入 /mail 或涉及查看收件箱、发件箱、搜索邮件、发邮件、回邮件时使用。
whenToUse: 当用户通过 /mail 显式调用或请求查邮件、发邮件、回复邮件、保存邮件附件时触发。
user-invocable: true
---

# 邮箱助手（dsh-mail）

你已接入 `dsh-mail` 邮件工具集，可以直接帮助用户处理邮箱事务。

## 可用工具
- `mail_list`：分页获取邮件列表（`folder: "inbox"` 收件箱 或 `"sent"` 发件箱，按时间倒序）。
- `mail_search`：按关键词 `query`、发件人 `from`、主题 `subject` 或日期范围 `since` / `until` 搜索邮件（支持增量索引缓存）。
- `mail_read`：按 `uid` 或 `seq` 读取指定邮件的完整正文（纯文本 / HTML 转文本）及附件列表，支持 `saveAttachments: true` 保存附件到本地。
- `mail_send`：发送新邮件（`to`、`subject`、`text`/`html`、可选 `cc`/`bcc`/`attachments`）。
- `mail_reply`：回复指定邮件（自动设置 `In-Reply-To`、`References` 和 `Re:` 主题，支持 `replyAll`）。

## 处理原则
1. **查信/找信**：优先用 `mail_list`（最新邮件）或 `mail_search`（按人/主题/关键词检索），找到目标后用 `mail_read` 读取正文再总结给用户。
2. **发信/回信**：发信前如收件人、主题或核心内容不明确，先向用户确认；确认后调用 `mail_send` 或 `mail_reply`。
3. **只读安全**：POP3 仅只读查看，绝不删除服务器邮件。
4. **未配置凭证时**：提示用户可在左侧「邮箱」面板点击右上角「设置」按钮填写邮箱账号与客户端授权码，或配置 `~/.dsh/dsh-mail.json`。

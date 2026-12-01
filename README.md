# dsh-mail

DeepSeek Harness (`dsh`) 邮件收发插件（支持 POP3 收信 + SMTP 发信，适配网易灵犀办公 / 企业邮箱）。

## 已验证的服务器参数（网易灵犀办公）
- **POP3（SSL）**: `pophz.qiye.163.com:995`
- **SMTP（SSL）**: `smtphz.qiye.163.com:465`
- **认证方式**: 邮箱账号 + 客户端授权码（请勿将授权码提交到仓库）

## 计划能力
- DSH Bundle 插件（Cordis ESM 模块，导出 `name`, `inject`, `Config`, `apply`）
- Agent 工具：`mail_list`、`mail_search`、`mail_read`、`mail_send`、`mail_reply` 等
- 可选本地缓存索引，加速 POP3 历史邮件检索

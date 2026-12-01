---
name: mail
description: Use dsh-mail tools (POP3 read-only / SMTP) to list, search, read, send, or reply to emails on /mail or mail requests.
user-invocable: true
---

# Mail (`dsh-mail`)
Tools:
- `mail_list({folder?:"inbox"|"sent", page?, pageSize?, refresh?})`
- `mail_search({query?, from?, subject?, since?, until?, limit?})`
- `mail_read({uid?|seq?, saveAttachments?, attachmentDir?})`
- `mail_send({to, subject, text?, html?, cc?, bcc?, attachments?})`
- `mail_reply({uid?|seq?, text?, html?, replyAll?, attachments?})`

Rules:
1. Read: `mail_list`/`mail_search` -> `mail_read`. Summarize concisely.
2. Send/Reply: confirm `to`/`subject`/`text` with user if ambiguous.
3. Read-only POP3 (never deletes mail). If unconfigured, direct user to Mail panel -> Settings or `~/.dsh/dsh-mail.json`.

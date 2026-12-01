---
name: mail
description: Unified email tool (POP3 read-only / SMTP) for /mail or email tasks.
user-invocable: true
---
# Mail (`dsh-mail`)
Call `mail({action, ...})`:
- `list`: `{folder?:"inbox"|"sent", page?, pageSize?, refresh?}`
- `search`: `{query?, from?, subject?, since?, until?, limit?}`
- `read`: `{seq?|uid?, saveAttachments?, attachmentDir?, includeQuoted?, maxBodyChars?}`
- `send`: `{to, subject, text?, html?, cc?, bcc?, attachments?}`
- `reply`: `{seq?|uid?, text?, html?, replyAll?, attachments?}`
Rules: Read via list/search->read; confirm unclear to/subject/text before sending; POP3 never deletes.

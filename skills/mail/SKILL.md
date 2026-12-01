---
name: mail
description: Mail tools (POP3 read-only / SMTP) for /mail or email tasks.
user-invocable: true
---
# Mail (`dsh-mail`)
- `mail_list({folder?:"inbox"|"sent", page?, pageSize?, refresh?})`
- `mail_search({query?, from?, subject?, since?, until?, limit?})`
- `mail_read({uid?|seq?, saveAttachments?, attachmentDir?, maxBodyChars?})`
- `mail_send({to, subject, text?, html?, cc?, bcc?, attachments?})`
- `mail_reply({uid?|seq?, text?, html?, replyAll?, attachments?})`
Rules: Read via list/search->read; confirm unclear to/subject/text before sending; POP3 is read-only (never deletes).

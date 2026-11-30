# emailb Command Reference

## 配置与凭据

- 发现顺序：`--config` > `$EMAILBUDDY_CONFIG` > `./emailb.config.json` > 用户配置（Windows `%APPDATA%\emailb\config.json`，其它 `~/.config/emailb/config.json`）。当前目录 `.env` 自动加载。
- **在项目目录外运行读不到 `./emailb.config.json`**，会报 `Missing IMAP host`；用 `--config` 显式指定、设 `EMAILBUDDY_CONFIG`，或把配置复制到用户目录。
- 凭据三种写法，优先级从高到低：环境变量 > 配置文件引用（`passwordEnv` / `tokenEnv` 指向的变量名）> 配置文件明文 `password` / `token`。**环境变量始终压过配置文件**；被覆盖时 `doctor` 会多一条 `credential` warning 并指出该 unset 哪个变量。
- `EMAILBUDDY_TOKEN` / `IMAP_TOKEN` 走 XOAUTH2；有 token 时优先于 password。
- IMAP 默认 `tls=true`、端口 993（明文 143 需显式 `tls:false`）；`rejectUnauthorized` 默认 true。
- SMTP 可整段省略：主机默认由 IMAP 主机推导（`imap.` → `smtp.`，`outlook.office365.com` → `smtp.office365.com`，其它原样），端口默认 465，`secure` 默认按端口是否为 465，`from` 默认账号地址。海外/信创节点推导会错，必须显式配 `smtp.host`。
- 环境变量：`EMAILBUDDY_HOST/PORT/USER/PASSWORD/TOKEN/TLS/REJECT_UNAUTHORIZED/FOLDER`、`EMAILBUDDY_SMTP_HOST/PORT/SECURE/FROM/REJECT_UNAUTHORIZED`、`EMAILBUDDY_MAX_RECIPIENTS/MAX_BODY_CHARS/MAX_ATTACHMENT_BYTES/DEFAULT_LIMIT/MAX_LIMIT/REQUEST_TIMEOUT_MS`、`EMAILBUDDY_FORMAT/CONFIG/AUDIT_LOG`；旧别名 `IMAP_HOST/PORT/USER/PASSWORD/TOKEN`。
- 环境变量值会剥掉首尾引号（Windows `set VAR="value"` 场景）。

配置样例（占位符，无真实值）：

```json
{
  "host": "<imap-host>",
  "port": 993,
  "tls": true,
  "user": "<user>",
  "passwordEnv": "<PASSWORD_ENV>",
  "defaultFolder": "INBOX",
  "smtp": {
    "host": "<smtp-host>",
    "port": 465,
    "secure": true,
    "from": "<user>",
    "rejectUnauthorized": true
  },
  "guard": {
    "defaultLimit": 20,
    "maxLimit": 100,
    "maxAttachmentBytes": 52428800,
    "maxBodyChars": 50000,
    "maxRecipients": 50,
    "requestTimeoutMs": 30000
  },
  "output": { "format": "auto", "maxColWidth": 60 },
  "audit": { "enabled": false, "path": "" }
}
```

`guard` 默认值同上。`emailb config path` 输出 `{ configPath, source, durationMs }`，`source` 为 `--config` / `EMAILBUDDY_CONFIG` / `local or user config` / `user config` / `none found`。

## 命令

别名：`search` → `list`，`get` → `message`。共享 flag：`-c/--config`、`--format auto|table|json|csv|tsv`、`--audit-log <path>`、`-v/--verbose`。`--folder` 仅 `list` / `message` / `attachments` / `attachment` 有效，默认 `defaultFolder`（配置未设则 `INBOX`）。`config` 不接受 `--audit-log`。

### `emailb folders`

- 列邮箱文件夹。`data`：`{ count, folders[] }`，`folders[]` 含 `path / name / specialUse / subscribed`。
- table 列：`PATH / NAME / SPECIAL-USE / SUBSCRIBED`。允许 csv/tsv。

### `emailb list [--folder <path>] [--from <text>] [--to <text>] [--subject <text>] [--since YYYY-MM-DD] [--before YYYY-MM-DD] [--unseen|--seen] [--flagged] [--limit N] [--start N]`

- 别名 `search`。`--since` / `--before` 必须是 `YYYY-MM-DD` 且是真实日期；`--unseen` 与 `--seen` 互斥。
- `--from/--to/--subject` 是**客户端子串匹配**（不区分大小写，可匹配显示名或邮箱地址），不下发 IMAP SEARCH；`--since/--before/--unseen/--seen/--flagged` 由服务端过滤。
- `--limit` 默认 `guard.defaultLimit`（20），必须 ≤ `guard.maxLimit`（默认 100）；`--start` 非负整数，默认 0。
- `data`：`{ folder, criteria, startAt, limit, total, count, messages[] }`。`messages[]` 关键字段：`uid / from / to / subject / date / seen / flagged / attachmentCount / sizeBytes`。
- table 列：`UID / DATE / FROM / SUBJECT / ATT`（DATE 是日期前 10 字符；ATT 为附件数，0 显示空）。
- `total > startAt + count` 时 `warnings` 提示 `use --start <N> to page`。按 uid 倒序（最新在前）。
- 允许 csv/tsv。

### `emailb message <uid> [--folder <path>] [--body-limit N] [--html]`

- 别名 `get`。`uid` 必须正整数。`--body-limit` 正整数，实际取 `min(请求值, guard.maxBodyChars)`；默认直接用 `guard.maxBodyChars`（50000）。
- `--html` 输出 HTML 正文（没有 HTML part 时显示 `(no HTML part)`），否则输出纯文本（空则 `(empty)`）。
- `data`：`{ message }`，`message` 含 `uid / folder / subject / from / to / cc / date / messageId / seen / flagged / textBody / htmlBody / truncated / attachments[] / sizeBytes`。
- 正文超限时 `textBody` 末尾追加 `[truncated at <N> characters]`，`truncated=true`。
- 底层 imapflow 用 `BODY.PEEK` 抓 source，**不会标记已读**。
- table/detail 模式输出逐行明细；**不允许 csv/tsv**。

### `emailb attachments <uid> [--folder <path>]`

- `data`：`{ folder, uid, count, attachments[] }`，`attachments[]` 含 `index / filename / contentType / sizeBytes / contentId`，`index` 从 1 开始。
- table 列：`INDEX / FILENAME / TYPE / SIZE`。无附件时 `warnings` 提示。允许 csv/tsv。

### `emailb attachment <uid> <n> [--folder <path>] --out <path> [--force]`

- `<n>` 是 1 基附件序号，来自 `attachments` 的 `data.attachments[].index`；不存在报 `NOT_FOUND`（exit 1）。
- **`--out` 必填**：以 `/` 或 `\` 结尾视为目录（用清洗后的附件名），否则视为目标文件路径。文件已存在且无 `--force` → USAGE 错误（exit 2）。
- 附件名里的 `/` 和 `\` 被替换为 `_`，避免逃出下载目录。
- `data`：`{ folder, uid, index, filename, contentType, bytes, path }`；`path` 是实际落盘路径。用 Read 工具读这个路径，CLI 不返回 base64。
- **不允许 csv/tsv**。

### `emailb send [--to <addr> ...] [--cc <addr> ...] [--bcc <addr> ...] [--subject <text>] [--from <addr>] [--body <text>|--body-file <path>] [--html-body <html>|--html-file <path>] [--attach <path> ...] [--yes] [--dry-run]`

- **唯一写命令**：不发 `--yes` 也不发 `--dry-run` 时直接 USAGE 错误（`Refusing to send without --yes`）。
- `--dry-run` 只做本地校验并输出预览，**不连 SMTP**。
- `--to` 必填且至少一个地址；`--subject` 必填且非空。`--to/--cc/--bcc` 可重复、可逗号/分号分隔；只接受裸邮箱地址（不带显示名），重复地址去重。收件人总数 ≤ `guard.maxRecipients`（50）。
- `--body` 与 `--body-file` 二选一；`--html-body` 与 `--html-file` 二选一；两者可同时提供生成多部分邮件；至少要有一个正文。正文与 HTML 字符数合计 ≤ `guard.maxBodyChars`（50000）。
- `--attach` 可重复，按原文件名发送；附件总大小 ≤ `guard.maxAttachmentBytes`（50MB）。
- `--from` 覆盖 `smtp.from` / 账号地址。
- `data`：`{ from, to, cc, bcc, subject, bodyChars, htmlChars, attachments[], dryRun, sent, messageId, accepted, rejected, response }`。
- 有被拒收件人时 `warnings` 提示。发信**不保证**写入「已发送」，取决于服务商；要留档开审计日志（只记收件人与主题，不记正文）。
- **不允许 csv/tsv**。

### `emailb me`

- `data`：`{ account }`，含 `host / port / tls / user / authKind / folderCount / capabilities[]`。table/detail 输出明细。不允许 csv/tsv。

### `emailb doctor`

- 检查项：`config`、`server`（`host:port (TLS|plain)`）、`auth`（`password (<user>, <source>)` 或 `XOAUTH2 token (<source>)`）、`smtp`（`host:port (TLS|STARTTLS), from ...`）、`credential`（warn，环境变量覆盖时）、`connect`（当前账号与文件夹数）、`default folder`（未找到为 warn）、`mode`（固定 `read + send`，不是错误）。
- `data`：`{ host, configPath, auth, healthy, checks[] }`；`checks[]` 含 `check / status / detail`，`status` 为 `ok` / `warn` / `fail`。连接失败提前返回，exit 1。
- 不允许 csv/tsv。

## 输出与退出码

成功信封（除 `config` 外）：

```json
{
  "ok": true,
  "command": "list",
  "host": "<imap-host>",
  "data": { "folder": "INBOX", "total": 12, "count": 2, "messages": [] },
  "warnings": ["showing 2 of 12 messages; use --start 2 to page"],
  "durationMs": 120
}
```

失败信封：

```json
{ "ok": false, "command": "message", "code": "NOT_FOUND", "reason": "Message uid 1042 not found in folder \"INBOX\"", "durationMs": 40 }
```

| 退出码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 请求失败（`NOT_FOUND` / `UNKNOWN`） |
| 2 | 用法 / 配置错误（`USAGE` / `CONFIG`） |
| 3 | 连接 / 认证失败（`AUTH` / `CONNECTION`） |
| 4 | 超时（`TIMEOUT`） |
| 5 | SMTP 发送失败（`SEND`） |
| 130 | 中断 |

错误码：`USAGE`、`CONFIG`、`AUTH`、`NOT_FOUND`、`CONNECTION`、`TIMEOUT`、`SEND`、`UNKNOWN`。

`--format`：`auto|table|json|csv|tsv`；`auto` 在 TTY 下为 table，管道为 json。csv/tsv 仅对 `folders` / `list` / `attachments` 生效，导出 `table.columns` 指定列；其它命令用 csv/tsv 会 USAGE 错误。table 模式下 detail 类命令用 `LABEL  VALUE` 对齐输出。

## 常用组合

```bash
emailb doctor --format json
emailb folders --format json
emailb list --from "<user>" --since 2026-10-01 --limit 20 --format json
emailb message <uid> --body-limit 4000 --format json
emailb attachments <uid> --format json
emailb attachment <uid> 1 --out ./downloads/
# 用 Read 工具读 data.path

# 发信：先预览再确认
emailb send --to <addr> --subject "Hi" --body "Hello" --dry-run --format json
emailb send --to <addr> --subject "Hi" --body "Hello" --yes --format json
```

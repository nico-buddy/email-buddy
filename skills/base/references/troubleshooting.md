# emailb Troubleshooting

## 先跑 doctor

```bash
emailb doctor --format json
```

看 `data.checks[].check/status/detail`（`status` 为 `ok` / `warn` / `fail`）：

| check | fail / warn 时的常见原因 |
|---|---|
| config | `environment only` 表示没有配置文件，靠环境变量提供凭据，正常；`emailb config path` 确认路径 |
| server | `host:port (TLS\|plain)`；端口 993/143 与 tls 配置不一致会连不上 |
| auth | `password (<user>, <source>)` 或 `XOAUTH2 token (<source>)`；`unknown` 表示没找到凭据 |
| smtp | 显示推导/配置的 SMTP 端点与 from；端点推导错误时这里就能看出来 |
| credential | warn，环境变量（如 `EMAILBUDDY_PASSWORD`）压过了配置文件里的明文；按提示 unset |
| connect | IMAP 连接/登录失败；`detail` 是服务端回复原文（imapflow 的 `responseText`），认证失败会附服务商排查清单 |
| default folder | warn，配置的 `defaultFolder` 在邮箱里不存在；用 `folders` 看真实路径再改配置或传 `--folder` |
| mode | 固定 `read + send`，不是错误；提醒 send 需 `--yes` |

连接失败会提前返回，后续检查不执行。`data.healthy=true` 才表示连接通过。

## 按错误码/退出码

### `USAGE` / `CONFIG` / exit 2

- `Missing IMAP host`：**在项目目录外运行读不到 `./emailb.config.json`**。用 `emailb --config "<project>/emailb.config.json" doctor`、设 `EMAILBUDDY_CONFIG`，或复制配置到用户目录。
- `Missing mailbox user`：设 `EMAILBUDDY_USER` / `IMAP_USER` 或配置 `user` / `userEnv`。
- `Environment variable <X> referenced by passwordEnv is not set`：变量没设；设变量，或删掉 `passwordEnv` 换成明文 `password`。
- `Missing mailbox credentials`：需要 `EMAILBUDDY_PASSWORD` / `EMAILBUDDY_TOKEN`，或配置明文 `password` / `token`。
- `Refusing to send without --yes`：正常保护。先 `--dry-run` 预览，确认后再加 `--yes`。
- `--to is required` / `--subject is required and must not be empty`：发信必填项。
- `Invalid email address for --to/--cc/--bcc`：只接受裸地址（`a@b.com`），不要带显示名或尖括号。
- `Provide a body with --body/--body-file or --html-body/--html-file`：至少要一种正文。
- `Use either --body or --body-file, not both`（HTML 同理）：二选一。
- `N recipients exceed guard.maxRecipients (50)` / `Body exceeds guard.maxBodyChars` / `Attachments total N bytes, above guard.maxAttachmentBytes`：发送限额，按提示缩减或调整配置。
- `Missing --out`：`attachment` 必须给输出路径。
- `File already exists: ... (use --force to overwrite)`：附件目标文件已存在。
- flag 用错命令：`--folder` 只对 list/message/attachments/attachment；`--limit/--start` 只对 list；`--body-limit/--html` 只对 message；`--out/--force` 只对 attachment；发送专属 `--cc/--bcc/--body/--body-file/--html-body/--html-file/--attach/--yes/--dry-run` 不能用于其它命令；`list --to` 不能重复（重复只对 send 有效）。
- `--format csv|tsv` 用于 `message/attachment/send/me/doctor/config`：这些命令只支持 auto/table/json。
- `--since/--before must be an ISO date in YYYY-MM-DD format`：改成真实日期，如 `2026-10-01`。
- `--unseen` 与 `--seen` 同时给：二选一。
- 注意：exit 2 且 `--format json` 时错误 envelope 在 **stdout**；table/csv 时在 **stderr**。

### `AUTH` / `CONNECTION` / exit 3

- **认证失败**：`Authentication failed for <host>:<port>: <服务端原文>`。imapflow 把真正的回复放在 `responseText` / `response`，CLI 会原样透出并在 `reason` 后附服务商清单。
  - 腾讯企业邮箱 / 企业微信邮箱（`*.exmail.qq.com`）：①管理员在管理端放开 IMAP/SMTP 客户端访问权限；②网页版开启 IMAP/SMTP 服务；③开启安全登录后必须用「客户端专用密码」（16 位），不是登录密码。
  - Gmail：两步验证 + App Password。
  - QQ 邮箱 / 163 / 126：开启 IMAP 服务并使用授权码。
- `credential` warning 说明环境变量盖掉了配置文件里的密码；确认要用哪份凭据，unset 另一个。
- `Failed to connect to <host>:<port>`：主机/端口错、内网不通、TLS 不匹配（993 配 `tls:false` 或反之）。
- SMTP 侧 530/534/535 或 `authentication failed` → `AUTH`；`ECONN*/ENOTFOUND/EAI_AGAIN/EPROTO/ESSL` 或 certificate 字样 → `CONNECTION`。
- 认证失败不要循环重试；按 `doctor` 的提示修配置或服务端开关。

### `TIMEOUT` / exit 4

- `Connection to <host>:<port> timed out` / `IMAP operation on <target> timed out` / `SMTP connection ... timed out`。
- **没有 `--timeout` flag**：调整 `guard.requestTimeoutMs`（配置或 `EMAILBUDDY_REQUEST_TIMEOUT_MS`）。
- 网络不通常伪装成超时；先确认主机可达、端口开放。

### `NOT_FOUND` / exit 1

- `Message uid <uid> not found in folder "<folder>"`：uid 不存在、folder 不对，或该账号看不到这封邮件。用 `list` 重新确认 uid。
- `Attachment <n> does not exist on message uid <uid>...`：序号超出范围；`attachments <uid>` 看实际有几个。
- `Mailbox <folder> does not exist on <host>`：文件夹名不对；用 `folders` 拿真实 path（英文路径如 `INBOX` / `Sent Messages` / `Deleted Messages` / `Junk`）。

### `SEND` / exit 5

- `SMTP send failed on <host>:<port>: <reason>`：SMTP 连上了但拒收邮件（如策略拦截、发件人不被允许、邮件被判垃圾）。
- 先看 `dry-run` 的输出确认收件人/主题/附件是否符合预期；再检查 `smtp.from` 是否被服务商允许。
- 部分服务商返回 `250 OK` 但实际不投递；CLI 无法验证，需要留档就开审计日志。

## 结果不符合预期

- **结果在 `data` 里** — 信封 `{ok, command, host, data, warnings, durationMs}`，`list` 在 `data.messages`，`doctor` 在 `data.checks`。
- **`showing N of M messages` warning** — `total` 是命中总数、`count` 是本页条数；用 `--start <N>` 翻页，`--limit` 最多 `guard.maxLimit`（默认 100）。
- **搜不到邮件但网页版能看到** — `--from/--to/--subject` 是客户端子串匹配，检查关键词；`--since/--before` 用的是内部日期；只拉最近 30 天是网页版收取范围设置问题。
- **`--from` 命中太多** — 文本条件太宽；配合 `--since` / `--unseen` / `--flagged` 先缩小范围。
- **邮件正文被截断** — 默认 `guard.maxBodyChars`（50000），`--body-limit` 只能调小；`data.message.truncated=true`，正文末尾有 `[truncated at N characters]`。
- **正文是 HTML 标签** — 默认输出纯文本；要 HTML 用 `--html`，没有 HTML part 会显示 `(no HTML part)`。
- **读完后邮件变已读？** — 底层用 `BODY.PEEK`，读取不会标记已读；若仍有变化，检查是否有其它客户端同步。
- **附件下载报 `File already exists`** — 换 `--out` 路径或加 `--force`。
- **发信成功但「已发送」里没有** — 服务商不保证写入，CLI 也不主动追加；需要留档开审计日志。

## 配置与凭据

- 发现顺序：`--config` > `$EMAILBUDDY_CONFIG` > `./emailb.config.json` > 用户配置（`%APPDATA%\emailb\config.json` / `~/.config/emailb/config.json`）。
- **当前目录的 `.env` 自动加载**；配置同目录 `.env` 也可被 `passwordEnv` 引用。
- 环境变量（含旧 `IMAP_*`）始终压过配置文件；值里的首尾引号会被剥掉。
- 配置明文 `password` 会落盘；`emailb.config.json` 与 `.env` 已被 `.gitignore` 排除，不要手动跟踪。共享机器收紧文件权限。
- **不要读取/打印**配置、`.env`、环境变量里的密码或 token；排查认证只看 `doctor`。
- SMTP 主机推导：`imap.` → `smtp.`；`outlook.office365.com` → `smtp.office365.com`；`hwimap.*` / `xcimap.*` 推导不对，必须显式配 `smtp.host`。端口 587 通常要 `secure:false`（STARTTLS）。
- `send` 是唯一写命令；没有删除/移动邮件命令。

## CLI 不可用

```bash
emailb --version
# command not found:
npm link
# 或直接用绝对路径:
node D:/workspace/tools/emailBuddy/dist/cli.js --version
```

源码改动后重新构建：`npm run build`。插件方式安装的 CLI 在插件 `bin/`，启用插件后自动进 PATH。

---
name: email-playbook
description: "邮箱 CLI：IMAP 读邮件（列文件夹、搜索邮件、看正文、列附件、下载附件、当前账号、体检），SMTP 发邮件（send 需 --yes，--dry-run 不触网）。Use this skill when the user asks to read email, 查邮件/搜邮件/看邮件正文, list mailbox folders, list/download email attachments, 看邮箱账号, check email connectivity/auth, 发邮件/发送邮件/send an email with attachments. 所有邮件读写统一走 emailb CLI。Do NOT trigger for generic web pages, Jira, Confluence, or non-email messaging."
agent_created: true
---

# Email Playbook（通用基线）

`emailb` CLI 的**路由层**：决定用哪个命令、怎么搜索、附件怎么落盘、发信前怎么预览与确认。本 skill 不实现 IMAP/SMTP 客户端；所有邮件读写统一走 `emailb`。

> 这是随工具分发的通用说明书，不要在里面写自己的场景。各团队的邮箱端点、账号、常用文件夹不同，写在同目录的 `scenarios/` 里（见文末「本地场景」）。

## ⚠️ 强制前置（gate）

**任何邮件任务，先加载本 skill，再走决策树；不要直接抓网页邮箱或用其它方式绕过。**

- 先确认 CLI 可用：`emailb --version`。插件方式安装时 `emailb` 随包分发在插件的 `bin/`，插件启用后自动进 PATH，无需 npm link。若命令丢失，说明插件未启用或 PATH 未刷新；从源码安装时才需要 `npm run build && npm link`。
- 首次使用或环境可疑：`emailb doctor --format json`，看 `data.checks[]` 里 config / server / auth / smtp / credential / connect / default folder / mode 各项；`data.healthy=true` 表示连接通过。
- 配置发现顺序：`--config` > `$EMAILBUDDY_CONFIG` > `./emailb.config.json` > 用户配置。**在项目目录外运行常读不到项目里的配置**，报 `Missing IMAP host`；用 `--config` 或 `EMAILBUDDY_CONFIG` 显式指定，或复制配置到用户目录。
- 凭据发现顺序：环境变量 > 配置文件（`passwordEnv` / `tokenEnv` 指向的变量或配置文件明文）。**环境变量始终压过配置文件**；`doctor` 的 `credential` 行会提示该 unset 哪个变量。不要读取或回显任何密码/token。
- **本项目不是只读**：`send` 是唯一改变外部状态的命令，**必须显式 `--yes`**；`--dry-run` 只做本地校验与预览，不连 SMTP。没有删除/移动邮件的命令。发信前先 `--dry-run` 给用户确认。
- 读正文走 `BODY.PEEK`（imapflow 默认），不会把邮件标记为已读。

## emailb 调用约定

| 用途 | 命令 |
|---|---|
| 列文件夹 | `emailb folders --format json` |
| 搜索邮件 | `emailb list --from "<user>" --since YYYY-MM-DD --limit 20 --format json` |
| 看单封邮件 | `emailb message <uid> --body-limit 4000 --format json` |
| 看 HTML 正文 | `emailb message <uid> --html --format json` |
| 列附件 | `emailb attachments <uid> --format json` |
| 下载附件 | `emailb attachment <uid> <n> --out ./downloads/ [--force]` |
| 当前账号 | `emailb me --format json` |
| 发信预览 | `emailb send --to <addr> --subject <text> --body <text> --dry-run` |
| 实际发信 | `emailb send --to <addr> --subject <text> --body <text> --yes` |
| 环境检查 | `emailb doctor --format json` |
| 配置文件位置 | `emailb config path` |

别名：`search` = `list`，`get` = `message`。通用 flag：`-c/--config`、`--format auto|table|json|csv|tsv`、`--audit-log <path>`、`-v/--verbose`；`--folder` 仅对 `list` / `message` / `attachments` / `attachment` 有效。

`--format csv|tsv` **只能用于列表命令** `folders` / `list` / `attachments`；`message` / `attachment` / `send` / `me` / `doctor` / `config` 用 csv/tsv 会 USAGE 错误。`--limit` 只对 `list` 有效，默认 20、上限 `guard.maxLimit`（默认 100）。翻页只用 `--start`；**没有 `--timeout` flag**，超时改配置 `guard.requestTimeoutMs`。

## 决策树

```
用户给的是什么?
├── "有哪些文件夹"      → folders（拿到真实 folder path 再喂给 --folder）
├── 关键词/发件人/日期  → list --from/--to/--subject/--since/--before/--unseen/--seen/--flagged
│                         ├── 结果多 → --limit（≤100）+ --start 翻页
│                         └── 拿到 uid → message
├── 邮件 uid            → message <uid>（正文默认 maxBodyChars 封顶）
│                         ├── 要 HTML → --html
│                         └── 要附件 → attachments <uid> → attachment <uid> <n> --out ...
├── "发封邮件"          → send --dry-run 预览 → 用户确认 → send --yes
│                         （--to/--cc/--bcc、--body/--body-file、--html-body/--html-file、--attach）
├── 当前账号/端点       → me 或 doctor
└── 配置/连接问题       → doctor → config path
```

## 输出约定

- 成功 JSON：`{ ok:true, command, host, data, warnings?, durationMs }`。**数据在 `data` 里**（与 jirab/dbb 不同），例如 `data.messages` / `data.message` / `data.attachments`。
- `config path` 不走统一信封：JSON 是 `{ configPath, source, durationMs }`。
- 失败 JSON：`{ ok:false, command, code, reason, durationMs }`。
- 错误码：`USAGE` / `CONFIG`（exit 2）、`AUTH`（3）、`CONNECTION`（3）、`TIMEOUT`（4）、`NOT_FOUND`（1）、`SEND`（5）、`UNKNOWN`（1）。
- 退出码：`0` 成功、`1` 请求失败、`2` 用法/配置、`3` 连接/认证、`4` 超时、`5` SMTP 拒信等发送失败、`130` 中断。
- `warnings` 同时写 stderr 并出现在 JSON 中，属正常（如还有更多邮件、被拒收件人、审计写入失败、环境变量覆盖配置里的凭据）。
- `data.total` 是命中总数，`data.count` 是本页条数；出现 `showing N of M...` warning 时用 `--start N` 翻页。
- `--format json` 时错误 envelope 走 **stdout**；其它格式走 **stderr**。以退出码为准。
- table 模式：`list`/`folders`/`attachments` 出表格；`message`/`attachment`/`send`/`me`/`doctor` 出 `标签: 值` 明细。

## Common Pitfalls

1. **有写操作** — `send` 改变外部状态，必须 `--yes`；未确认时 CLI 直接 USAGE 错误拒绝发送。发信前先 `--dry-run` 并把预览给用户看。
2. **数据在 `data` 里** — 信封是 `{ok, command, host, data, warnings, durationMs}`，不要写 `data.rows` / `data.messages[].uid` 以外的路径。
3. **搜索的文本条件是本地匹配** — `--from/--to/--subject` 拉信封在客户端做不区分大小写子串匹配（可匹配显示名或邮箱地址），不下发 IMAP SEARCH：部分服务器会静默忽略带字符串的 SEARCH 并返回全部邮件。`--since/--before/--unseen/--seen/--flagged` 由服务端过滤，先缩小范围再本地匹配。
4. **`--to` 在 list 与 send 里不同** — `list --to` 只接受一个值（重复会 USAGE 错误）；`send --to` 可重复、也可逗号/分号分隔。
5. **`attachment` 必须给 `--out`** — 不写直接 USAGE 错误。以 `/` 或 `\` 结尾视为目录（用附件原文件名），否则视为目标文件；文件已存在且无 `--force` → exit 2。索引是 **1 基**，从 `attachments` 的 `data.attachments[].index` 取。
6. **`message` 的正文被截断** — 默认 `guard.maxBodyChars`（50000）；`--body-limit` 只能调小（会与上限取 min），调大改配置。截断时正文末尾追加 `[truncated at N characters]`，`data.message.truncated=true`。
7. **默认文件夹可能不对** — 用 `folders` 看真实路径（如 `Sent Messages`、`Deleted Messages`），再喂给 `--folder`；`doctor` 的 `default folder` 是 warn 说明没找到。
8. **凭据/env 覆盖很常见** — `EMAILBUDDY_*` / `IMAP_*` 环境变量压过配置文件明文；`doctor` 的 `credential` 警告会告诉你该 unset 哪个变量。
9. **SMTP 端点不一定能推导** — `imap.` → `smtp.`、`outlook.office365.com` → `smtp.office365.com`；海外/信创节点（如 `hwimap.*` / `xcimap.*`）推导错误，必须显式配 `smtp.host`。端口 465 默认隐式 TLS，587 通常要 `secure:false`（STARTTLS）。
10. **发信不保证进「已发送」** — 取决于服务商。需要留档就开审计日志（只记收件人/主题，不记正文）。
11. **地址与附件校验** — 收件人只接受裸邮箱地址（不带显示名），总数受 `guard.maxRecipients`（50）限制；`--body` 与 `--body-file` 二选一，`--html-body` 与 `--html-file` 二选一；附件总大小受 `guard.maxAttachmentBytes`（50MB）限制。
12. **不要加 `--password` 参数** — 没有这个 flag；密码进进程列表和 shell 历史比落盘更糟。

## Examples

```bash
emailb doctor --format json
emailb config path
emailb folders --format json
emailb list --from "<user>" --since 2026-10-01 --limit 20 --format json
emailb list --folder "<FOLDER>" --unseen --format json
emailb message 1042 --body-limit 4000 --format json
emailb message 1042 --html --format json
emailb attachments 1042 --format json
emailb attachment 1042 1 --out ./downloads/
emailb me --format json
emailb send --to "<addr>" --subject "Hi" --body "Hello" --dry-run --format json
emailb send --to "<addr>" --subject "Hi" --body "Hello" --yes --format json
emailb send --to <addr1> --to <addr2> --cc <addr3> --subject Report --body-file ./mail.txt --attach ./report.pdf --yes
```

## Related

- 完整命令参数、配置/凭据、信封与退出码见同目录 `references/`。
- Jira / Confluence / DB 查询走对应的 playbook。

## 本地场景（可选）

本 skill 的 `scenarios/` 目录用于存放使用者自己的场景，安装和更新都不会覆盖它。

处理请求前：

1. 若 `scenarios/INDEX.md` 存在，读取它并按「触发条件」匹配当前问题；
2. 读取匹配到的场景文件，按其中的约定执行；
3. 目录不存在、索引为空或无匹配时，忽略本节，按上面的通用流程处理。

场景文件与通用说明不一致时，以场景文件为准——它更贴近使用者的实际环境。

维护场景目录（不需要任何额外工具）：

在本 skill 所在目录新建 `scenarios/`，写 `INDEX.md` 登记触发条件与场景文件，再写对应场景文件即可。目录不存在时忽略本节。

注意：从官方 marketplace 安装的插件，其目录由工具托管，插件更新会整体替换。若需要定制内容跨更新保留，请将整个 skill 目录复制到你自己的位置，用 buddy-kit 管理（场景目录在 build/update 时原样保留）。

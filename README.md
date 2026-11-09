# emailBuddy

只读邮箱命令行工具 `emailb`，面向人和 AI agent。参考同构工具 jiraBuddy 的设计（只读命令、guard 限额、auto 输出格式、JSONL 审计、可注入测试）。

## 安装

Node.js >= 20.12。包**没有发布到 npm**，从源码装。

### A. `npm link`（开发用，推荐）

```powershell
npm install
npm run build        # 产出 dist/
npm link             # 注册全局命令 emailb
emailb --version     # emailb 0.1.0
```

全局是软链，指向源码目录。改完源码只需 `npm run build`，立即生效，不用重装。
卸载：`npm unlink -g email-buddy`。

### B. 装一份独立副本（只想用，不想带源码）

```powershell
npm install
npm run build
npm install -g .
```

也可以用 `npm pack` 生成 `email-buddy-0.1.0.tgz` 分发，再 `npm install -g ./email-buddy-0.1.0.tgz`。
副本不跟随源码，改代码后要重新执行 `npm install -g .`。
卸载：`npm uninstall -g email-buddy`。

### C. 不安装

```powershell
node dist/cli.js doctor
npm start -- doctor          # npm start 就是 node dist/cli.js
```

安装后先跑 `emailb doctor` 体检。若提示找不到 `emailb`，把 `npm prefix -g` 输出的目录加进 PATH（Windows 上该目录里应有 `emailb.cmd`）。

### 配置在哪 —— 装完最容易踩的坑

`emailb` 按 `--config` > `EMAILBUDDY_CONFIG` > `./emailb.config.json` > 用户配置的顺序找配置。
**在项目目录外运行会读不到项目里的 `emailb.config.json`**，直接报 `Missing IMAP host`。三选一：

把下面的 `<项目目录>` 换成 `emailBuddy` 的实际绝对路径（`git rev-parse --show-toplevel` 可查）：

```powershell
# 1. 每次显式指定
emailb --config "<项目目录>\emailb.config.json" doctor

# 2. 设成用户级环境变量（推荐，避免密码复制两份）
setx EMAILBUDDY_CONFIG "<项目目录>\emailb.config.json"

# 3. 复制配置到用户目录，之后任何目录都能直接跑
mkdir %APPDATA%\emailb
copy emailb.config.json %APPDATA%\emailb\config.json
```

`setx` 只对新开的终端生效。配置写法见「配置」一节。

## 构建与测试

```powershell
npm run build        # tsc -> dist/
npm run typecheck    # tsc 严格模式检查（含测试）
npm test             # jest + ts-jest
```

## 配置

发现顺序：`--config` > `$EMAILBUDDY_CONFIG` > `./emailb.config.json` > 用户配置
（Windows: `%APPDATA%\emailb\config.json`；其他: `~/.config/emailb/config.json`）。

示例见 `emailb.config.example.json`：

```json
{
  "host": "imap.example.com",
  "port": 993,
  "tls": true,
  "user": "you@example.com",
  "passwordEnv": "EMAILBUDDY_PASSWORD",
  "defaultFolder": "INBOX",
  "guard": { "defaultLimit": 20, "maxLimit": 100, "maxAttachmentBytes": 52428800, "maxBodyChars": 50000, "requestTimeoutMs": 30000 },
  "output": { "format": "auto", "maxColWidth": 60 },
  "audit": { "enabled": false, "path": "" }
}
```

## 凭据：三种写法

优先级从高到低。**环境变量始终压过配置文件**，改了明文不生效先查这个。

| 方式 | 写法 | 适用场景 |
|---|---|---|
| 环境变量 | `EMAILBUDDY_PASSWORD` / `EMAILBUDDY_TOKEN`（或 legacy `IMAP_*`） | 推荐，CI、临时会话 |
| 配置文件引用变量 | `"passwordEnv": "任意变量名"`，变量值由 shell 提供 | 自定义变量名 |
| **配置文件明文** | `"password": "你的密码"` | 本地单机、不想每次 export |

明文配置（把 `passwordEnv` 整行删掉，换成 `password`）：

```json
{
  "host": "imap.exmail.qq.com",
  "port": 993,
  "tls": true,
  "user": "you@yourcompany.com",
  "password": "16位客户端专用密码"
}
```

`emailb doctor` 的 `auth` 行会显示凭据来源（`env` 还是 `emailb.config.json`）。若环境里残留旧变量把明文盖掉了，会多出一条 `credential` 警告，直接告诉你该 unset 哪个变量。

- `EMAILBUDDY_HOST` / `EMAILBUDDY_PORT` / `EMAILBUDDY_USER` / `EMAILBUDDY_PASSWORD`
- `EMAILBUDDY_TOKEN`：XOAUTH2 访问令牌（如 Exchange Online 的 OAuth token）
- `EMAILBUDDY_FORMAT`、`EMAILBUDDY_CONFIG`、`EMAILBUDDY_AUDIT_LOG`
- 当前目录的 `.env` 会自动加载

安全提醒：明文会落盘。`emailb.config.json` 和 `.env` 已在 `.gitignore` 里，别手动改成跟踪；共享机器上把文件权限收紧。不要加 `--password` 命令行参数——密码会进进程列表和 shell 历史，比落盘更糟。

## 命令（全部只读）

```
emailb folders               列出邮箱文件夹
emailb list                  搜索邮件（别名 search）
emailb message <uid>         看单封邮件（别名 get）
emailb attachments <uid>     列附件
emailb attachment <uid> <n>  下载第 n 个附件
emailb me                    当前账号
emailb doctor                配置 / 连接 / 认证体检
emailb config path           生效的配置文件路径
```

常用选项：`--folder`（默认 INBOX 或 `defaultFolder`）、`--from/--to/--subject/--since/--before/--unseen/--seen/--flagged`（list）、`--limit/--start`、`--body-limit/--html`（message）、`--out/--force`（attachment）、`--format auto|table|json|csv|tsv`、`--audit-log <path>`。

输出格式 auto：终端进 table，管道/重定向进 json（AI agent 友好）。错误同样输出 json envelope（`ok:false, code, reason`）。

## 退出码

`0` ok | `1` IMAP 请求失败 | `2` 用法/配置 | `3` 连接/认证 | `4` 超时 | `130` 中断

## 常见邮箱参数

| 邮箱 | host | port |
|---|---|---|
| 腾讯企业邮箱 / 企业微信邮箱 | imap.exmail.qq.com | 993（海外节点 hwimap.exmail.qq.com；信创版 xcimap.exmail.qq.com） |
| Exchange / Microsoft 365 | outlook.office365.com | 993 |
| Gmail | imap.gmail.com | 993（需应用专用密码） |
| QQ 邮箱 | imap.qq.com | 993（需授权码） |
| 163 邮箱 | imap.163.com | 993（需授权码） |

首次使用建议：`emailb doctor` 验证配置与连通性。

## 对接企业微信邮箱

企业微信邮箱就是腾讯企业邮箱（同一个 exmail.qq.com 体系），走标准 IMAP，不需要企业微信 API、不需要 corpid/secret。但它的开关链路最长为 4 步，缺一步就登录失败，且失败现象基本一致。

1. **管理员**：企业微信管理端 →「协作 → 邮件 → 安全管理 → 客户端访问权限」，把 IMAP/SMTP 服务范围放开并包含你这个账号。这步不做，用户端所有开关都是灰的。
2. **成员**：网页版邮箱 →「设置 → 收发信设置」→ 勾选 **开启 IMAP/SMTP 服务** → 保存。
3. **成员**：网页版邮箱 →「设置 → 邮箱绑定」→ 启用 **安全登录**（企业可能已强制开启）。
4. **成员**：同一页面 → **客户端专用密码** → 生成新密码，复制那串 16 位密码。

配置用完整邮箱地址 + 第 4 步的专用密码：

```bash
export EMAILBUDDY_HOST=imap.exmail.qq.com
export EMAILBUDDY_USER=you@yourcompany.com
export EMAILBUDDY_PASSWORD='客户端专用密码'   # 不是登录密码
emailb doctor
```

连不上先换海外节点 `hwimap.exmail.qq.com`。国内节点被防火墙/代理干扰时常见。不想设环境变量，也可以把 `passwordEnv` 换成明文的 `"password": "客户端专用密码"`，写法见上文「凭据：三种写法」。

注意：

- 用登录密码登录会返回 `Login fail. Account is abnormal, service is not open, password is incorrect...`，一眼看不出是哪一步没做，所以按上面 4 步顺序排查。
- 服务器返回的这条错误信息现在会被原样透出，并按 `AUTH`（退出码 3）归类，同时附上排查清单。
- 文件夹是英文路径：`INBOX`、`Drafts`、`Sent Messages`、`Deleted Messages`、`Junk`。用 `emailb folders` 确认实际值，再喂给 `--folder`。
- 只拉最近 30 天？去网页版「收发信设置」把收取范围改成全部。
- 自定义文件夹不同步？同页面勾选「收取我的文件夹」，并确认文件夹没被加锁。


## 设计说明

- 依赖仅 3 个：`imapflow`（IMAP 客户端）、`mailparser`（MIME 解析）、`string-width`（表格对齐）。
- guard 限额防止失控输出：`maxLimit` 封顶分页大小，`maxBodyChars` 封顶正文长度，`maxAttachmentBytes` 封顶下载体积，`requestTimeoutMs` 覆盖连接与 socket 超时。
- 只读：没有注册任何写命令（不发送、不删除、不移动邮件）。
- 测试通过注入 fake MailClient 覆盖 CLI 全链路（`test/helpers/fake-mail.ts`）；真实 IMAP 交互用 `doctor` 验证。

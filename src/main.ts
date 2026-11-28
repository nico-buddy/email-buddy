import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { writeAuditLog, type AuditEntry } from "./audit";
import { runAttachmentCommand } from "./commands/attachment";
import { runAttachmentsCommand } from "./commands/attachments";
import { runConfigCommand } from "./commands/config";
import { runDoctorCommand } from "./commands/doctor";
import { runFoldersCommand } from "./commands/folders";
import { runListCommand } from "./commands/list";
import { runMeCommand } from "./commands/me";
import { runMessageCommand } from "./commands/message";
import { runSendCommand } from "./commands/send";
import type { CommandContext, CommandResult } from "./commands/types";
import {
  loadConfig,
  OUTPUT_FORMATS,
  type ConfigOverrides,
  type OutputFormat,
  type ResolvedConfig,
} from "./config/config";
import {
  ConfigError,
  UsageError,
  describeError,
  errorCodeFor,
  exitCodeFor,
} from "./errors";
import { createMailClient, type MailClient } from "./mail/client";
import { resolveFormat, type ErrorEnvelope, type ResolvedFormat, type SuccessEnvelope } from "./output/envelope";
import { renderOutput } from "./output/format";
import { VERSION } from "./version";

const COMMAND_ALIASES: Record<string, string> = { search: "list", get: "message" };

const COMMANDS = new Set([
  "folders",
  "list",
  "search",
  "message",
  "get",
  "attachments",
  "attachment",
  "send",
  "me",
  "doctor",
  "config",
]);

const LIST_COMMANDS = new Set(["folders", "list", "attachments"]);

/** Commands that operate inside a mailbox folder. */
const FOLDER_COMMANDS = new Set(["list", "message", "attachments", "attachment"]);

/** Commands that require a message uid argument. */
const UID_COMMANDS = new Set(["message", "attachments", "attachment"]);

interface CliValues {
  config?: string;
  folder?: string;
  format?: string;
  limit?: string;
  start?: string;
  from?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  since?: string;
  before?: string;
  unseen?: boolean;
  seen?: boolean;
  flagged?: boolean;
  "body-limit"?: string;
  body?: string;
  "body-file"?: string;
  html?: boolean;
  "html-body"?: string;
  "html-file"?: string;
  attach?: string[];
  yes?: boolean;
  "dry-run"?: boolean;
  out?: string;
  force?: boolean;
  "audit-log"?: string;
  verbose?: boolean;
  help?: boolean;
  version?: boolean;
}

export interface CliDeps {
  stdout?: NodeJS.WritableStream;
  stderr?: NodeJS.WritableStream;
  stdin?: NodeJS.ReadableStream;
  stdoutIsTTY?: boolean;
  stdinIsTTY?: boolean;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
  mailFactory?: (config: ResolvedConfig) => MailClient;
}

export async function runCli(argv: string[], deps: CliDeps = {}): Promise<number> {
  const started = Date.now();
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const cwd = deps.cwd ?? process.cwd();
  const env = deps.env ?? process.env;
  const stdoutIsTTY = deps.stdoutIsTTY ?? Boolean(process.stdout.isTTY);

  let values: CliValues = {};
  let command = "emailb";
  let config: ResolvedConfig | undefined;
  let mail: MailClient | undefined;
  let format: ResolvedFormat = stdoutIsTTY ? "table" : "json";
  let target: string | undefined;

  try {
    const parsed = parseCliArgs(argv);
    values = parsed.values;
    const positionals = parsed.positionals;

    if (values.format !== undefined && !isOutputFormat(values.format)) {
      throw new UsageError(`--format must be one of: ${OUTPUT_FORMATS.join(", ")}`);
    }
    format = resolveFormat(
      (values.format as OutputFormat | undefined) ?? envFormat(env) ?? "auto",
      stdoutIsTTY
    );

    if (values.version) {
      stdout.write(`emailb ${VERSION}\n`);
      return 0;
    }

    const requested = positionals[0];
    if (!requested || values.help || requested === "help") {
      stdout.write(`${HELP}\n`);
      return 0;
    }

    command = COMMAND_ALIASES[requested] ?? requested;
    if (!COMMANDS.has(requested)) {
      throw new UsageError(`Unknown command "${requested}"`);
    }

    const args = positionals.slice(1);
    validateCommandOptions(command, args, values);

    if (command === "config") {
      if (args.length > 1 || (args.length === 1 && args[0] !== "path")) {
        throw new UsageError('Usage: emailb config ["path"]');
      }
      if (format === "csv" || format === "tsv") {
        throw new UsageError(
          `--format ${format} is only valid for list commands: ${[...LIST_COMMANDS].join(", ")}`
        );
      }
      const result = runConfigCommand({
        configPath: values.config,
        env,
        cwd,
        homeDir: deps.homeDir,
        platform: deps.platform,
      });
      const durationMs = Date.now() - started;

      if (format === "json") {
        stdout.write(`${JSON.stringify({ configPath: result.configPath, source: result.source, durationMs }, null, 2)}\n`);
      } else {
        stdout.write(`${result.message}\n`);
      }
      return 0;
    }

    if (!deps.env) {
      loadDotEnv(cwd);
    }

    const overrides: ConfigOverrides = {
      configPath: values.config,
      format: values.format as OutputFormat | undefined,
      auditLog: values["audit-log"],
    };
    config = loadConfig(overrides, {
      env,
      cwd,
      homeDir: deps.homeDir,
      platform: deps.platform,
    });
    format = resolveFormat(config.output.format, stdoutIsTTY);

    if (!LIST_COMMANDS.has(command) && (format === "csv" || format === "tsv")) {
      throw new UsageError(`--format ${format} is only valid for list commands: ${[...LIST_COMMANDS].join(", ")}`);
    }

    const limit = limitOf(values.limit, config.guard.defaultLimit, config.guard.maxLimit, "--limit");
    const startAt = nonNegativeInteger(values.start, "--start") ?? 0;
    const uid = UID_COMMANDS.has(command) ? requireUid(args[0], "uid") : undefined;
    const folder = FOLDER_COMMANDS.has(command) ? values.folder ?? config.defaultFolder : undefined;

    if (values.since !== undefined) validateIsoDay(values.since, "--since");
    if (values.before !== undefined) validateIsoDay(values.before, "--before");

    target = auditTarget(command, folder, args, values);

    const factory = deps.mailFactory ?? createMailClient;
    mail = factory(config);

    const ctx: CommandContext = { config, mail };
    const result = await executeCommand(ctx, command, args, values, {
      folder: folder ?? config.defaultFolder,
      limit,
      startAt,
      uid: uid ?? 0,
      cwd,
    });

    for (const warning of result.warnings ?? []) {
      stderr.write(`warning: ${warning}\n`);
    }

    const durationMs = Date.now() - started;
    const envelope: SuccessEnvelope = {
      ok: true,
      command,
      host: config.host,
      data: result.data,
      warnings: result.warnings && result.warnings.length > 0 ? result.warnings : undefined,
      durationMs,
    };

    const text = renderOutput({
      envelope,
      format,
      table: result.table,
      detail: result.detail,
      maxColWidth: config.output.maxColWidth,
    });
    if (text.length > 0) stdout.write(`${text}\n`);

    await maybeAudit(
      config,
      {
        ts: new Date().toISOString(),
        host: config.host,
        user: config.auth.user,
        command,
        target,
        ok: true,
        count: result.table?.rows.length,
        durationMs,
      },
      stderr
    );

    return result.exitCode ?? 0;
  } catch (err) {
    const durationMs = Date.now() - started;
    const code = errorCodeFor(err);
    const reason = describeError(err);

    if (config) {
      await maybeAudit(
        config,
        {
          ts: new Date().toISOString(),
          host: config.host,
          user: config.auth.user,
          command,
          target,
          ok: false,
          code,
          reason: reason.slice(0, 500),
          durationMs,
        },
        stderr
      );
    }

    if (format === "json") {
      const envelope: ErrorEnvelope = { ok: false, command, code, reason, durationMs };
      stdout.write(`${JSON.stringify(envelope, null, 2)}\n`);
    } else {
      stderr.write(`emailb: ${reason}\n`);
      if (err instanceof UsageError) {
        stderr.write("Run 'emailb --help' for usage.\n");
      }
    }

    if (values.verbose && err instanceof Error && err.stack) {
      stderr.write(`${err.stack}\n`);
    }

    return exitCodeFor(err);
  } finally {
    if (mail) {
      await mail.close().catch(() => {});
    }
  }
}

function parseCliArgs(argv: string[]): { values: CliValues; positionals: string[] } {
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        config: { type: "string", short: "c" },
        folder: { type: "string" },
        format: { type: "string" },
        limit: { type: "string", short: "l" },
        start: { type: "string" },
        from: { type: "string" },
        to: { type: "string", multiple: true },
        cc: { type: "string", multiple: true },
        bcc: { type: "string", multiple: true },
        subject: { type: "string" },
        since: { type: "string" },
        before: { type: "string" },
        unseen: { type: "boolean" },
        seen: { type: "boolean" },
        flagged: { type: "boolean" },
        "body-limit": { type: "string" },
        body: { type: "string" },
        "body-file": { type: "string" },
        html: { type: "boolean" },
        "html-body": { type: "string" },
        "html-file": { type: "string" },
        attach: { type: "string", multiple: true },
        yes: { type: "boolean" },
        "dry-run": { type: "boolean" },
        out: { type: "string", short: "o" },
        force: { type: "boolean" },
        "audit-log": { type: "string" },
        verbose: { type: "boolean", short: "v" },
        help: { type: "boolean", short: "h" },
        version: { type: "boolean", short: "V" },
      },
    });

    return { values: parsed.values as CliValues, positionals: parsed.positionals };
  } catch (err) {
    throw new UsageError(err instanceof Error ? err.message : String(err));
  }
}

function validateCommandOptions(
  command: string,
  args: string[],
  values: CliValues
): void {
  const isList = command === "list";
  const isMessage = command === "message";
  const isAttachments = command === "attachments";
  const isAttachment = command === "attachment";
  const isSend = command === "send";

  if (values.folder !== undefined && !FOLDER_COMMANDS.has(command)) {
    throw new UsageError("--folder is only valid for list, message, attachments and attachment");
  }
  if (values.from !== undefined && !isList && !isSend) {
    throw new UsageError("--from is only valid for list and send");
  }
  if ((values.to !== undefined || values.subject !== undefined) && !isList && !isSend) {
    throw new UsageError("--to/--subject are only valid for list and send");
  }
  if ((values.since !== undefined || values.before !== undefined) && !isList) {
    throw new UsageError("--since/--before are only valid for list");
  }
  if ((values.unseen || values.seen) && !isList) {
    throw new UsageError("--unseen/--seen are only valid for list");
  }
  if (values.flagged !== undefined && !isList) {
    throw new UsageError("--flagged is only valid for list");
  }
  if (values.limit !== undefined && !isList) {
    throw new UsageError("--limit is only valid for list");
  }
  if (values.start !== undefined && !isList) {
    throw new UsageError("--start is only valid for list");
  }
  if ((values["body-limit"] !== undefined || values.html) && !isMessage) {
    throw new UsageError("--body-limit/--html are only valid for message");
  }
  if (
    !isSend &&
    (values.cc !== undefined ||
      values.bcc !== undefined ||
      values.body !== undefined ||
      values["body-file"] !== undefined ||
      values["html-body"] !== undefined ||
      values["html-file"] !== undefined ||
      values.attach !== undefined ||
      values.yes ||
      values["dry-run"])
  ) {
    throw new UsageError(
      "--cc/--bcc/--body/--body-file/--html-body/--html-file/--attach/--yes/--dry-run are only valid for send"
    );
  }
  if (values.out !== undefined && !isAttachment) {
    throw new UsageError("--out is only valid for attachment");
  }
  if (values.force && !isAttachment) {
    throw new UsageError("--force is only valid for attachment");
  }
  if (command === "config" && values["audit-log"] !== undefined) {
    throw new UsageError("--audit-log is not valid for config");
  }

  if (values.unseen && values.seen) {
    throw new UsageError("Use either --unseen or --seen, not both");
  }
  if (isList && (values.to?.length ?? 0) > 1) {
    throw new UsageError("--to accepts a single value for list; repeat --to only for send");
  }

  if (isMessage || isAttachments) {
    if (args.length !== 1) {
      throw new UsageError(`Usage: emailb ${command} <uid>`);
    }
  }
  if (isAttachment) {
    if (args.length !== 2) {
      throw new UsageError("Usage: emailb attachment <uid> <index>");
    }
  }
  if ((isList || isSend || command === "folders" || command === "me" || command === "doctor") && args.length > 0) {
    throw new UsageError(`Unexpected arguments: ${args.join(" ")}`);
  }
}

interface ExecuteOptions {
  folder: string;
  limit: number;
  startAt: number;
  uid: number;
  cwd: string;
}

async function executeCommand(
  ctx: CommandContext,
  command: string,
  args: string[],
  values: CliValues,
  options: ExecuteOptions
): Promise<CommandResult> {
  switch (command) {
    case "folders":
      return runFoldersCommand(ctx);
    case "list": {
      if (values.from !== undefined && values.from.trim() === "") {
        throw new UsageError("--from must not be empty");
      }
      if (values.subject !== undefined && values.subject.trim() === "") {
        throw new UsageError("--subject must not be empty");
      }
      return runListCommand(ctx, {
        folder: options.folder,
        from: values.from,
        to: values.to?.[0],
        subject: values.subject,
        since: values.since,
        before: values.before,
        seen: values.unseen ? false : values.seen ? true : undefined,
        flagged: values.flagged ? true : undefined,
        limit: options.limit,
        startAt: options.startAt,
      });
    }
    case "message": {
      const requested = positiveInteger(values["body-limit"], "--body-limit");
      const maxBodyChars = ctx.config.guard.maxBodyChars;
      const bodyLimit = requested === undefined ? maxBodyChars : Math.min(requested, maxBodyChars);
      return runMessageCommand(ctx, {
        folder: options.folder,
        uid: options.uid,
        bodyLimit,
        html: Boolean(values.html),
      });
    }
    case "attachments":
      return runAttachmentsCommand(ctx, { folder: options.folder, uid: options.uid });
    case "attachment": {
      const index = requireUid(args[1], "attachment index");
      return runAttachmentCommand(ctx, {
        folder: options.folder,
        uid: options.uid,
        index,
        out: values.out,
        force: Boolean(values.force),
        cwd: options.cwd,
      });
    }
    case "send":
      return runSendCommand(ctx, {
        from: values.from,
        to: values.to ?? [],
        cc: values.cc ?? [],
        bcc: values.bcc ?? [],
        subject: values.subject ?? "",
        body: values.body,
        bodyFile: values["body-file"],
        htmlBody: values["html-body"],
        htmlFile: values["html-file"],
        attachments: values.attach ?? [],
        cwd: options.cwd,
        confirmed: Boolean(values.yes),
        dryRun: Boolean(values["dry-run"]),
      });
    case "me":
      return runMeCommand(ctx);
    case "doctor":
      return runDoctorCommand(ctx);
    default:
      throw new UsageError(`Unknown command "${command}"`);
  }
}

function auditTarget(
  command: string,
  folder: string | undefined,
  args: string[],
  values: CliValues
): string | undefined {
  if (command === "list") {
    const parts = Object.entries({
      folder,
      from: values.from,
      to: values.to,
      subject: values.subject,
      since: values.since,
      before: values.before,
      unseen: values.unseen ? true : undefined,
      seen: values.seen ? true : undefined,
      flagged: values.flagged ? true : undefined,
    })
      .filter(([, value]) => value !== undefined && value !== "")
      .map(([key, value]) => `${key}=${value}`);
    return parts.join(" ") || undefined;
  }
  if (command === "message" || command === "attachments") {
    return `${folder} uid ${args[0]}`;
  }
  if (command === "attachment") {
    return `${folder} uid ${args[0]} #${args[1]}`;
  }
  if (command === "send") {
    const recipients = [...(values.to ?? []), ...(values.cc ?? []), ...(values.bcc ?? [])].join(",");
    return `to=${recipients} subject=${values.subject ?? ""}${values["dry-run"] ? " (dry-run)" : ""}`;
  }
  return undefined;
}

function loadDotEnv(cwd: string): void {
  const envPath = path.join(cwd, ".env");
  if (!fs.existsSync(envPath)) return;

  try {
    process.loadEnvFile(envPath);
  } catch (err) {
    throw new ConfigError(
      `Failed to load ${envPath}: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function limitOf(
  raw: string | undefined,
  fallback: number,
  max: number,
  flag: string
): number {
  const limit = positiveInteger(raw, flag) ?? fallback;
  if (limit > max) {
    throw new UsageError(`${flag} must be <= ${max}`);
  }
  return limit;
}

function positiveInteger(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value) || Number(value) <= 0) {
    throw new UsageError(`${flag} must be a positive integer`);
  }
  return Number(value);
}

function requireUid(value: string | undefined, flag: string): number {
  const parsed = positiveInteger(value, flag);
  if (parsed === undefined) {
    throw new UsageError(`${flag} must be a positive integer`);
  }
  return parsed;
}

function nonNegativeInteger(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) {
    throw new UsageError(`${flag} must be a non-negative integer`);
  }
  return Number(value);
}

function validateIsoDay(value: string, flag: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(new Date(`${value}T00:00:00.000Z`).getTime())) {
    throw new UsageError(`${flag} must be an ISO date in YYYY-MM-DD format (got "${value}")`);
  }
}

function envFormat(env: NodeJS.ProcessEnv): OutputFormat | undefined {
  const value = env.EMAILBUDDY_FORMAT;
  return value && isOutputFormat(value) ? (value as OutputFormat) : undefined;
}

function isOutputFormat(value: string): value is OutputFormat {
  return (OUTPUT_FORMATS as readonly string[]).includes(value);
}

async function maybeAudit(
  config: ResolvedConfig,
  entry: AuditEntry,
  stderr: NodeJS.WritableStream
): Promise<void> {
  if (!config.audit.enabled || !config.audit.path) return;
  const warning = await writeAuditLog(config.audit.path, entry);
  if (warning) stderr.write(`warning: ${warning}\n`);
}

const HELP = `emailb — email CLI for humans and AI agents (IMAP + SMTP)

Usage:
  emailb <command> [arguments] [options]

Commands:
  folders               List mailbox folders
  list                  Search messages in a folder (alias: search)
  message <uid>         Show one message (alias: get)
  attachments <uid>     List attachments of a message
  attachment <uid> <n>  Download the n-th attachment of a message
  send                  Send a message over SMTP (requires --yes)
  me                    Show the mailbox account in use
  doctor                Check config, connectivity and authentication
  config path           Print the config file in use

Search criteria (list):
      --from <text>       Sender contains text
      --to <text>         Recipient contains text
      --subject <text>    Subject contains text
      --since <date>      Internal date on or after YYYY-MM-DD
      --before <date>     Internal date before YYYY-MM-DD
      --unseen            Unread messages only
      --seen              Read messages only
      --flagged           Flagged messages only

Send options:
      --to <addr>           Recipient (repeatable; comma-separated also accepted)
      --cc <addr>           Cc recipient (repeatable)
      --bcc <addr>          Bcc recipient (repeatable)
      --subject <text>      Subject
      --from <addr>         Override the From address
      --body <text>         Plain-text body
      --body-file <path>    Read plain-text body from a file
      --html-body <html>    HTML body
      --html-file <path>    Read HTML body from a file
      --attach <path>       Attachment (repeatable)
      --yes                 Required to actually send
      --dry-run             Preview without connecting to SMTP

Options:
  -c, --config <path>       Config file
      --folder <path>       Mailbox folder (default: INBOX or defaultFolder)
  -l, --limit <n>           Max results (list)
      --start <n>           Pagination offset (list)
      --body-limit <n>      Max characters of body text (message)
      --html                Print the HTML part instead of text (message)
  -o, --out <path>          File to write, or a directory ending in / (attachment)
      --force               Overwrite an existing file (attachment)
      --format <fmt>        auto|table|json|csv|tsv (default: auto)
      --audit-log <path>    Append a JSONL audit record
  -v, --verbose             Print stack traces
  -h, --help                Show this help
  -V, --version             Show version

Exit codes:
  0 ok | 1 request | 2 usage/config | 3 connection/auth | 4 timeout | 5 send | 130 interrupted

Config discovery:
  --config > $EMAILBUDDY_CONFIG > ./emailb.config.json > user config
  User config: %APPDATA%\\emailb\\config.json (Windows) or ~/.config/emailb/config.json

Environment:
  EMAILBUDDY_HOST, EMAILBUDDY_PORT, EMAILBUDDY_USER, EMAILBUDDY_PASSWORD
  EMAILBUDDY_TOKEN (XOAUTH2), EMAILBUDDY_FORMAT, EMAILBUDDY_CONFIG
  SMTP: EMAILBUDDY_SMTP_HOST, EMAILBUDDY_SMTP_PORT, EMAILBUDDY_SMTP_SECURE,
        EMAILBUDDY_SMTP_FROM, EMAILBUDDY_SMTP_REJECT_UNAUTHORIZED
  Legacy: IMAP_HOST, IMAP_PORT, IMAP_USER, IMAP_PASSWORD, IMAP_TOKEN
  .env in the current directory is loaded automatically

Examples:
  emailb doctor
  emailb me
  emailb folders
  emailb list --from boss@example.com --since 2026-10-01 --limit 20
  emailb list --folder "Sent" --unseen
  emailb message 1042 --body-limit 4000
  emailb message 1042 --html
  emailb attachments 1042
  emailb attachment 1042 1 --out ./downloads/
  emailb send --to bob@example.com --subject Hi --body "Hello" --dry-run
  emailb send --to bob@example.com --subject Hi --body "Hello" --yes
  emailb send --to a@x.com --to b@x.com --subject Report --body-file ./mail.txt --attach ./report.pdf --yes
  emailb list --subject invoice --format csv`;

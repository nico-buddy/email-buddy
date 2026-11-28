import { describeError } from "../errors";
import { hintForHost } from "../mail/imap-errors";
import type { CommandContext, CommandResult } from "./types";

type CheckStatus = "ok" | "warn" | "fail";

interface CheckRow {
  check: string;
  status: CheckStatus;
  detail: string;
}

export async function runDoctorCommand(ctx: CommandContext): Promise<CommandResult> {
  const checks: CheckRow[] = [];

  checks.push({
    check: "config",
    status: "ok",
    detail: ctx.config.configPath ?? "environment only",
  });
  checks.push({
    check: "server",
    status: "ok",
    detail: `${ctx.config.host}:${ctx.config.port} (${ctx.config.tls ? "TLS" : "plain"})`,
  });
  checks.push({
    check: "auth",
    status: "ok",
    detail:
      ctx.config.auth.kind === "token"
        ? `XOAUTH2 token (${ctx.config.authSource})`
        : `password (${ctx.config.auth.user}, ${ctx.config.authSource})`,
  });
  checks.push({
    check: "smtp",
    status: "ok",
    detail: `${ctx.config.smtp.host}:${ctx.config.smtp.port} (${ctx.config.smtp.secure ? "TLS" : "STARTTLS"}), from ${ctx.config.smtp.from}`,
  });

  for (const warning of ctx.config.authWarnings) {
    checks.push({ check: "credential", status: "warn", detail: warning });
  }

  let folderCount = 0;
  try {
    const account = await ctx.mail.account();
    folderCount = account.folderCount;
    checks.push({
      check: "connect",
      status: "ok",
      detail: `IMAP ready, ${account.folderCount} folder(s)`,
    });
  } catch (err) {
    const detail = describeError(err);
    checks.push({ check: "connect", status: "fail", detail });
    // Auth errors already embed the provider checklist; other failures (folder lookup,
    // transport) still deserve it, so add a row only when it is not already there.
    const hint = hintForHost(ctx.config.host);
    if (hint && !detail.includes(hint)) {
      checks.push({ check: "hint", status: "warn", detail: hint });
    }
    return toResult(checks, 1, ctx);
  }

  try {
    const folders = await ctx.mail.folders();
    const defaultFolder = folders.find((folder) => folder.path === ctx.config.defaultFolder);
    if (defaultFolder) {
      checks.push({
        check: "default folder",
        status: "ok",
        detail: `${defaultFolder.path}${defaultFolder.specialUse ? ` (${defaultFolder.specialUse})` : ""}`,
      });
    } else {
      checks.push({
        check: "default folder",
        status: "warn",
        detail: `"${ctx.config.defaultFolder}" was not found among ${folders.length} folders; pass --folder or fix defaultFolder`,
      });
    }
  } catch (err) {
    checks.push({ check: "default folder", status: "warn", detail: describeError(err) });
  }

  checks.push({
    check: "mode",
    status: "ok",
    detail: "read + send (send requires --yes; --dry-run previews without network)",
  });
  void folderCount;

  return toResult(checks, 0, ctx);
}

function toResult(checks: CheckRow[], exitCode: number, ctx: CommandContext): CommandResult {
  return {
    data: {
      host: ctx.config.host,
      configPath: ctx.config.configPath,
      auth: ctx.config.auth.kind,
      healthy: exitCode === 0,
      checks,
    },
    table: {
      columns: [{ name: "CHECK" }, { name: "STATUS" }, { name: "DETAIL" }],
      rows: checks.map((check) => ({
        CHECK: check.check,
        STATUS: check.status,
        DETAIL: check.detail,
      })),
    },
    exitCode,
  };
}

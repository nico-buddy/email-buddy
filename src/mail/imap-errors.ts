import {
  MailAuthError,
  MailConnectionError,
  MailNotFoundError,
  MailTimeoutError,
  UsageError,
} from "../errors";

interface ImapErrorLike {
  message?: unknown;
  response?: unknown;
  responseText?: unknown;
  authenticationFailed?: unknown;
  executedCommand?: unknown;
  code?: unknown;
  text?: unknown;
  cause?: { code?: unknown; message?: unknown };
}

/** Servers whose "Login fail" needs provider-specific advice. */
const PROVIDER_HINTS: Array<{ test: RegExp; hint: string }> = [
  {
    test: /exmail\.qq\.com$/i,
    hint:
      "腾讯企业邮箱要求：①管理员在企业微信管理端「协作→邮件→安全管理→客户端访问权限」放开 IMAP/SMTP 范围；" +
      "②网页版邮箱「设置→收发信设置」勾选 IMAP/SMTP 服务；" +
      "③开启安全登录后必须用「设置→邮箱绑定」生成的客户端专用密码，不能用登录密码。",
  },
  {
    test: /(^|\.)gmail\.com$/i,
    hint: "Gmail 需要开启两步验证后生成 App Password，不能使用账号密码。",
  },
  {
    test: /(^|\.)qq\.com$/i,
    hint: "QQ 邮箱需要在网页版「设置→账户」开启 IMAP 服务并使用生成的授权码。",
  },
  {
    test: /(^|\.)163\.com$|(^|\.)126\.com$/i,
    hint: "网易邮箱需要开启 IMAP 服务并使用客户端授权码。",
  },
];

export function hintForHost(host: string): string | undefined {
  return PROVIDER_HINTS.find((entry) => entry.test.test(host))?.hint;
}

/**
 * imapflow puts the meaningful server reply in `responseText` / `response` and leaves
 * `message` as a generic "Command failed". Reading only `message` turns a bad password
 * into an indistinguishable connection error, so prefer the server reply.
 */
export function describeImapError(err: unknown): string {
  if (err instanceof Error && err.message) {
    const detail = responseDetail(err);
    if (detail) return detail;

    const cause = (err as ImapErrorLike).cause;
    if (cause) {
      if (typeof cause.code === "string" && cause.code) return cause.code;
      if (typeof cause.message === "string" && cause.message) return `${err.message} (${cause.message})`;
    }
    return err.message;
  }

  if (err && typeof err === "object") {
    const value = err as ImapErrorLike;
    const detail = responseDetail(err);
    if (detail) return detail;
    if (typeof value.text === "string" && value.text) return value.text;
    if (typeof value.message === "string" && value.message) return value.message;
    if (typeof value.code === "string" && value.code) return value.code;
  }

  return String(err);
}

function responseDetail(err: unknown): string | undefined {
  if (!err || typeof err !== "object") return undefined;
  const value = err as ImapErrorLike;
  if (typeof value.responseText === "string" && value.responseText.trim()) {
    return value.responseText.trim();
  }
  if (typeof value.response === "string" && value.response.trim()) {
    return value.response.trim();
  }
  return undefined;
}

/** imapflow sets this flag on AUTHENTICATE/LOGIN failures before it maps a class. */
export function isAuthFailure(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as ImapErrorLike).authenticationFailed === true);
}

function authHint(host: string): string {
  const hint = hintForHost(host);
  return hint ? ` ${hint}` : "";
}

export function mapConnectError(err: unknown, host: string, port: number): Error {
  if (
    err instanceof MailAuthError ||
    err instanceof MailConnectionError ||
    err instanceof MailTimeoutError
  ) {
    return err;
  }

  const message = describeImapError(err);
  if (isAuthFailure(err) || /auth|login|credential|password|authenticat/i.test(message)) {
    return new MailAuthError(
      `Authentication failed for ${host}:${port}: ${message}` + authHint(host),
      host
    );
  }
  if (/timed?\s?out/i.test(message)) {
    return new MailTimeoutError(`Connection to ${host}:${port} timed out: ${message}`, host);
  }
  return new MailConnectionError(`Failed to connect to ${host}:${port}: ${message}`, host);
}

export function mapOperationError(err: unknown, host: string, target: string): Error {
  if (
    err instanceof MailAuthError ||
    err instanceof MailConnectionError ||
    err instanceof MailTimeoutError ||
    err instanceof MailNotFoundError ||
    err instanceof UsageError
  ) {
    return err;
  }

  const message = describeImapError(err);
  if (/doesn't exist|does not exist|not found/i.test(message)) {
    return new MailNotFoundError(`Mailbox ${target} does not exist on ${host}: ${message}`);
  }
  if (/timed?\s?out/i.test(message)) {
    return new MailTimeoutError(`IMAP operation on ${target} timed out: ${message}`, host);
  }
  if (isAuthFailure(err) || /auth|login|credential|password|authenticat/i.test(message)) {
    return new MailAuthError(`Authentication failed for ${host}: ${message}` + authHint(host), host);
  }
  return new MailConnectionError(`IMAP operation on ${target} failed: ${message}`, host);
}

import {
  MailAuthError,
  MailConnectionError,
  MailSendError,
  MailTimeoutError,
} from "../errors";
import { hintForHost } from "./imap-errors";

interface SmtpErrorLike {
  code?: unknown;
  responseCode?: unknown;
  response?: unknown;
  message?: unknown;
  cause?: { code?: unknown; message?: unknown };
}

/** SMTP failures have different shapes from IMAP ones; normalize them here. */
export function mapSmtpError(err: unknown, host: string, port: number): Error {
  if (
    err instanceof MailAuthError ||
    err instanceof MailConnectionError ||
    err instanceof MailTimeoutError ||
    err instanceof MailSendError
  ) {
    return err;
  }

  const value = (err && typeof err === "object" ? err : {}) as SmtpErrorLike;
  const code = typeof value.code === "string" ? value.code : "";
  const responseCode = typeof value.responseCode === "number" ? value.responseCode : 0;
  const rawMessage = describeSmtpError(err);
  const message =
    responseCode && !rawMessage.includes(String(responseCode))
      ? `${responseCode} ${rawMessage}`
      : rawMessage;
  const hint = hintForHost(host);
  const suffix = hint ? ` ${hint}` : "";

  if ([530, 534, 535].includes(responseCode) || /authentication failed|invalid login|bad credentials/i.test(message)) {
    return new MailAuthError(
      `SMTP authentication failed for ${host}:${port}: ${message}${suffix}`,
      host
    );
  }

  if (/timed?\s?out/i.test(message) || /^(ETIMEDOUT|ESOCKETTIMEDOUT|ETIME)$/.test(code)) {
    return new MailTimeoutError(`SMTP connection to ${host}:${port} timed out: ${message}`, host);
  }

  if (/^(ECONN|ENOTFOUND|EAI_AGAIN|EPROTO|ESSL|ECONNREFUSED|ECONNRESET)/.test(code) || /socket|connect|certificate/i.test(message)) {
    return new MailConnectionError(`Failed to connect to SMTP ${host}:${port}: ${message}`, host);
  }

  return new MailSendError(`SMTP send failed on ${host}:${port}: ${message}`, host);
}

function describeSmtpError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object") {
    const value = err as SmtpErrorLike;
    if (typeof value.response === "string" && value.response.trim()) return value.response.trim();
    if (typeof value.message === "string" && value.message) return value.message;
    if (typeof value.code === "string" && value.code) return value.code;
  }
  return String(err);
}

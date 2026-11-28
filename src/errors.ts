export type ErrorCode =
  | "USAGE"
  | "CONFIG"
  | "AUTH"
  | "NOT_FOUND"
  | "CONNECTION"
  | "TIMEOUT"
  | "SEND"
  | "UNKNOWN";

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export class MailAuthError extends Error {
  constructor(
    message: string,
    public readonly host: string
  ) {
    super(message);
    this.name = "MailAuthError";
  }
}

export class MailConnectionError extends Error {
  constructor(
    message: string,
    public readonly host: string
  ) {
    super(message);
    this.name = "MailConnectionError";
  }
}

export class MailTimeoutError extends Error {
  constructor(
    message: string,
    public readonly host: string
  ) {
    super(message);
    this.name = "MailTimeoutError";
  }
}

export class MailNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MailNotFoundError";
  }
}

/** SMTP accepted the connection but refused the message itself. */
export class MailSendError extends Error {
  constructor(
    message: string,
    public readonly host: string
  ) {
    super(message);
    this.name = "MailSendError";
  }
}

export function describeError(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (err && typeof err === "object") {
    const value = err as { message?: unknown; code?: unknown };
    if (typeof value.message === "string" && value.message) return value.message;
    if (typeof value.code === "string" && value.code) return value.code;
  }
  return String(err);
}

export function errorCodeFor(err: unknown): ErrorCode {
  if (err instanceof UsageError) return "USAGE";
  if (err instanceof ConfigError) return "CONFIG";
  if (err instanceof MailAuthError) return "AUTH";
  if (err instanceof MailTimeoutError) return "TIMEOUT";
  if (err instanceof MailConnectionError) return "CONNECTION";
  if (err instanceof MailNotFoundError) return "NOT_FOUND";
  if (err instanceof MailSendError) return "SEND";

  if (err && typeof err === "object") {
    const cause = (err as { cause?: { code?: unknown } }).cause;
    const code = typeof cause?.code === "string" ? cause.code : undefined;
    if (code && /^(ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN)/.test(code)) return "CONNECTION";
  }

  return "UNKNOWN";
}

export function exitCodeFor(err: unknown): number {
  if (err instanceof UsageError || err instanceof ConfigError) return 2;
  if (err instanceof MailAuthError) return 3;
  if (err instanceof MailTimeoutError) return 4;
  if (err instanceof MailConnectionError) return 3;
  if (err instanceof MailSendError) return 5;
  return 1;
}

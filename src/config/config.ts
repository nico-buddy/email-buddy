import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ConfigError } from "../errors";

export type OutputFormat = "auto" | "table" | "json" | "csv" | "tsv";

export const OUTPUT_FORMATS: readonly OutputFormat[] = ["auto", "table", "json", "csv", "tsv"];

export interface GuardSettings {
  defaultLimit: number;
  maxLimit: number;
  maxAttachmentBytes: number;
  maxBodyChars: number;
  /** Max total recipients (to + cc + bcc) per send. */
  maxRecipients: number;
  requestTimeoutMs: number;
}

export interface OutputSettings {
  format: OutputFormat;
  maxColWidth: number;
}

export interface AuditSettings {
  enabled: boolean;
  path: string | null;
}

export interface SmtpSettings {
  host: string;
  port: number;
  /** True for implicit TLS (465); false for STARTTLS (587). */
  secure: boolean;
  /** Default From header; --from on the send command overrides it. */
  from: string;
  rejectUnauthorized: boolean;
}

export type MailAuth =
  | { kind: "password"; user: string; password: string }
  | { kind: "token"; user: string; accessToken: string };

export interface ResolvedConfig {
  host: string;
  port: number;
  tls: boolean;
  /** Allow self-signed certificates on private mail servers (use with care). */
  rejectUnauthorized: boolean;
  auth: MailAuth;
  /** Where the credentials came from: env, emailb.config.json. */
  authSource: string;
  /** Non-fatal notes about credential resolution, e.g. env shadowing a file value. */
  authWarnings: string[];
  defaultFolder: string;
  smtp: SmtpSettings;
  guard: GuardSettings;
  output: OutputSettings;
  audit: AuditSettings;
  configPath: string | null;
}

export interface ConfigOverrides {
  configPath?: string;
  format?: OutputFormat;
  auditLog?: string;
}

export interface LoadConfigOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
}

export interface ConfigPathOptions extends LoadConfigOptions {
  configPath?: string;
}

interface ConfigFile {
  host?: unknown;
  port?: unknown;
  tls?: unknown;
  rejectUnauthorized?: unknown;
  user?: unknown;
  userEnv?: unknown;
  password?: unknown;
  passwordEnv?: unknown;
  token?: unknown;
  tokenEnv?: unknown;
  defaultFolder?: unknown;
  smtp?: unknown;
  guard?: unknown;
  output?: unknown;
  audit?: unknown;
}

const DEFAULT_GUARD: GuardSettings = {
  defaultLimit: 20,
  maxLimit: 100,
  maxAttachmentBytes: 50 * 1024 * 1024,
  maxBodyChars: 50_000,
  maxRecipients: 50,
  requestTimeoutMs: 30000,
};

export function loadConfig(
  overrides: ConfigOverrides = {},
  options: LoadConfigOptions = {}
): ResolvedConfig {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;

  const configPath = resolveConfigPath({ configPath: overrides.configPath, env, cwd, homeDir, platform });
  const file = configPath ? readConfigFile(configPath) : {};

  const hostPick = pick<string>([
    ["env", envString(env, "EMAILBUDDY_HOST") ?? envString(env, "IMAP_HOST")],
    ["emailb.config.json", asString(file.host, "host")],
  ]);
  const host = normalizeHost(hostPick.value);

  const tlsPick = pick<boolean>([
    ["env", envBool(env, "EMAILBUDDY_TLS")],
    ["emailb.config.json", asBool(file.tls, "tls")],
  ]);
  // IMAP 默认走 TLS（993），明文 143 需要显式配置 tls: false
  const tls = tlsPick.value ?? true;

  const portPick = pick<number>([
    ["env", envPort(env, "EMAILBUDDY_PORT") ?? envPort(env, "IMAP_PORT")],
    ["emailb.config.json", asPort(file.port, "port")],
  ]);
  const port = portPick.value ?? (tls ? 993 : 143);

  const rejectUnauthorized =
    pick<boolean>([
      ["env", envBool(env, "EMAILBUDDY_REJECT_UNAUTHORIZED")],
      ["emailb.config.json", asBool(file.rejectUnauthorized, "rejectUnauthorized")],
    ]).value ?? true;

  const userPick = pick<string>([
    ["env", envString(env, "EMAILBUDDY_USER") ?? envString(env, "IMAP_USER")],
    ["emailb.config.json", asString(file.user, "user") ?? lookupEnv(env, file.userEnv, "userEnv")],
  ]);
  const passwordPick = pick<string>([
    ["env", envString(env, "EMAILBUDDY_PASSWORD") ?? envString(env, "IMAP_PASSWORD")],
    ["emailb.config.json", asString(file.password, "password") ?? lookupEnv(env, file.passwordEnv, "passwordEnv")],
  ]);
  const tokenPick = pick<string>([
    ["env", envString(env, "EMAILBUDDY_TOKEN") ?? envString(env, "IMAP_TOKEN")],
    ["emailb.config.json", asString(file.token, "token") ?? lookupEnv(env, file.tokenEnv, "tokenEnv")],
  ]);

  const user = requireUser(userPick.value);
  const auth = resolveAuth(user, tokenPick.value, passwordPick.value, env, file);
  const authSource = tokenPick.source ?? passwordPick.source ?? "unknown";
  const authWarnings = credentialWarnings(file, tokenPick, passwordPick, env);

  const defaultFolderPick = pick<string>([
    ["env", envString(env, "EMAILBUDDY_FOLDER")],
    ["emailb.config.json", asString(file.defaultFolder, "defaultFolder")],
  ]);

  const smtp = resolveSmtpSettings(
    host,
    file.smtp,
    env,
    auth.user,
    rejectUnauthorized
  );

  return {
    host,
    port,
    tls,
    rejectUnauthorized,
    auth,
    authSource,
    authWarnings,
    defaultFolder: defaultFolderPick.value ?? "INBOX",
    smtp,
    guard: resolveGuardSettings(file.guard, env),
    output: resolveOutputSettings(file.output, env, overrides),
    audit: resolveAuditSettings(file.audit, env, overrides),
    configPath,
  };
}

/** Locate the config file without requiring credentials. */
export function resolveConfigPath(options: ConfigPathOptions = {}): string | null {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;

  if (options.configPath) {
    const resolved = path.resolve(cwd, options.configPath);
    if (!fs.existsSync(resolved)) {
      throw new ConfigError(`Config file not found: ${resolved}`);
    }
    return resolved;
  }

  if (env.EMAILBUDDY_CONFIG) {
    const resolved = path.resolve(cwd, env.EMAILBUDDY_CONFIG);
    if (!fs.existsSync(resolved)) {
      throw new ConfigError(`Config file from EMAILBUDDY_CONFIG not found: ${resolved}`);
    }
    return resolved;
  }

  const local = path.join(cwd, "emailb.config.json");
  if (fs.existsSync(local)) return local;

  const userConfig =
    platform === "win32"
      ? path.join(env.APPDATA ?? path.join(homeDir, "AppData", "Roaming"), "emailb", "config.json")
      : path.join(env.XDG_CONFIG_HOME ?? path.join(homeDir, ".config"), "emailb", "config.json");

  return fs.existsSync(userConfig) ? userConfig : null;
}

function readConfigFile(filePath: string): ConfigFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new ConfigError(`Failed to parse config file ${filePath}: ${message}`);
  }

  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ConfigError(`Config file ${filePath} must contain a single JSON object`);
  }

  return parsed as ConfigFile;
}

function normalizeHost(value: string | undefined): string {
  if (!value) {
    throw new ConfigError(
      "Missing IMAP host. Set EMAILBUDDY_HOST, add host to the config file, " +
        "or run 'emailb config path' to see where the config file should live."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(`imap://${value.replace(/^\w+:\/\//, "")}`);
  } catch {
    throw new ConfigError(`host must be a hostname or IP (got "${value}")`);
  }
  if (!parsed.hostname) {
    throw new ConfigError(`host must be a hostname or IP (got "${value}")`);
  }
  return value.replace(/^\w+:\/\//, "").replace(/\/+$/, "");
}

function requireUser(value: string | undefined): string {
  if (!value) {
    throw new ConfigError(
      "Missing mailbox user. Set EMAILBUDDY_USER, add user to the config file, " +
        "or reference one via userEnv."
    );
  }
  return value;
}

/**
 * A stale EMAILBUDDY_* variable silently wins over a plaintext password in the
 * config file. Say so explicitly instead of letting the user chase a ghost.
 */
function credentialWarnings(
  file: ConfigFile,
  tokenPick: { value?: string; source?: string },
  passwordPick: { value?: string; source?: string },
  env: NodeJS.ProcessEnv
): string[] {
  const fileDeclaresCredential =
    file.password !== undefined ||
    file.passwordEnv !== undefined ||
    file.token !== undefined ||
    file.tokenEnv !== undefined;
  const envWon = tokenPick.source === "env" || passwordPick.source === "env";
  if (!fileDeclaresCredential || !envWon) return [];

  const candidates =
    tokenPick.source === "env"
      ? ["EMAILBUDDY_TOKEN", "IMAP_TOKEN"]
      : ["EMAILBUDDY_PASSWORD", "IMAP_PASSWORD"];
  const envName = candidates.find((name) => envString(env, name) !== undefined) ?? candidates[0];

  return [
    `${envName} overrides the credential in the config file; unset it if you intend to use ` +
      "the plaintext value in emailb.config.json.",
  ];
}

function resolveAuth(
  user: string,
  token: string | undefined,
  password: string | undefined,
  env: NodeJS.ProcessEnv,
  file: ConfigFile
): MailAuth {
  if (token) return { kind: "token", user, accessToken: token };

  if (password) return { kind: "password", user, password };

  if (file.passwordEnv !== undefined) {
    const name = asString(file.passwordEnv, "passwordEnv");
    if (name && env[name] === undefined) {
      throw new ConfigError(
        `Environment variable ${name} referenced by passwordEnv is not set. ` +
          "Either set that variable, or replace passwordEnv with a plaintext \"password\" field " +
          "in emailb.config.json."
      );
    }
  }

  throw new ConfigError(
    "Missing mailbox credentials. Set EMAILBUDDY_PASSWORD (or EMAILBUDDY_TOKEN for XOAUTH2), " +
      "or set a plaintext \"password\" in the config file, or reference one via passwordEnv."
  );
}

/**
 * SMTP uses the same credentials as IMAP but a different endpoint. Derive the
 * common hostnames so `send` works after the read-only setup; explicit config
 * always wins for providers with unusual endpoints.
 */
function deriveSmtpHost(imapHost: string): string {
  if (/^imap\./i.test(imapHost)) return `smtp.${imapHost.slice(5)}`;
  if (/^outlook\.(office365|office)\.com$/i.test(imapHost)) return "smtp.office365.com";
  return imapHost;
}

function normalizeSmtpHost(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(`smtp://${value.replace(/^\w+:\/\//, "")}`);
  } catch {
    throw new ConfigError(`smtp.host must be a hostname or IP (got "${value}")`);
  }
  if (!parsed.hostname) {
    throw new ConfigError(`smtp.host must be a hostname or IP (got "${value}")`);
  }
  return value.replace(/^\w+:\/\//, "").replace(/\/+$/, "");
}

function resolveSmtpSettings(
  imapHost: string,
  value: unknown,
  env: NodeJS.ProcessEnv,
  user: string,
  fallbackRejectUnauthorized: boolean
): SmtpSettings {
  const smtp = asObject(value, "smtp") ?? {};

  const hostPick = pick<string>([
    ["env", envString(env, "EMAILBUDDY_SMTP_HOST")],
    ["emailb.config.json", asString(smtp.host, "smtp.host")],
  ]);
  const host = normalizeSmtpHost(hostPick.value ?? deriveSmtpHost(imapHost));

  const portPick = pick<number>([
    ["env", envPort(env, "EMAILBUDDY_SMTP_PORT")],
    ["emailb.config.json", asPort(smtp.port, "smtp.port")],
  ]);
  const port = portPick.value ?? 465;

  const securePick = pick<boolean>([
    ["env", envBool(env, "EMAILBUDDY_SMTP_SECURE")],
    ["emailb.config.json", asBool(smtp.secure, "smtp.secure")],
  ]);
  const secure = securePick.value ?? port === 465;

  const fromPick = pick<string>([
    ["env", envString(env, "EMAILBUDDY_SMTP_FROM")],
    ["emailb.config.json", asString(smtp.from, "smtp.from")],
  ]);

  const rejectPick = pick<boolean>([
    ["env", envBool(env, "EMAILBUDDY_SMTP_REJECT_UNAUTHORIZED")],
    ["emailb.config.json", asBool(smtp.rejectUnauthorized, "smtp.rejectUnauthorized")],
  ]);

  return {
    host,
    port,
    secure,
    from: fromPick.value ?? user,
    rejectUnauthorized: rejectPick.value ?? fallbackRejectUnauthorized,
  };
}

function resolveGuardSettings(value: unknown, env: NodeJS.ProcessEnv): GuardSettings {
  const guard = asObject(value, "guard") ?? {};

  const settings: GuardSettings = {
    defaultLimit: toInteger(
      env.EMAILBUDDY_DEFAULT_LIMIT ?? guard.defaultLimit ?? DEFAULT_GUARD.defaultLimit,
      "guard.defaultLimit"
    ),
    maxLimit: toInteger(
      env.EMAILBUDDY_MAX_LIMIT ?? guard.maxLimit ?? DEFAULT_GUARD.maxLimit,
      "guard.maxLimit"
    ),
    maxAttachmentBytes: toInteger(
      env.EMAILBUDDY_MAX_ATTACHMENT_BYTES ??
        guard.maxAttachmentBytes ??
        DEFAULT_GUARD.maxAttachmentBytes,
      "guard.maxAttachmentBytes"
    ),
    maxBodyChars: toInteger(
      env.EMAILBUDDY_MAX_BODY_CHARS ?? guard.maxBodyChars ?? DEFAULT_GUARD.maxBodyChars,
      "guard.maxBodyChars"
    ),
    maxRecipients: toInteger(
      env.EMAILBUDDY_MAX_RECIPIENTS ?? guard.maxRecipients ?? DEFAULT_GUARD.maxRecipients,
      "guard.maxRecipients"
    ),
    requestTimeoutMs: toInteger(
      env.EMAILBUDDY_REQUEST_TIMEOUT_MS ?? guard.requestTimeoutMs ?? DEFAULT_GUARD.requestTimeoutMs,
      "guard.requestTimeoutMs"
    ),
  };

  if (settings.defaultLimit < 1) throw new ConfigError("guard.defaultLimit must be >= 1");
  if (settings.maxLimit < settings.defaultLimit) {
    throw new ConfigError("guard.maxLimit must be >= guard.defaultLimit");
  }
  if (settings.maxAttachmentBytes < 1) {
    throw new ConfigError("guard.maxAttachmentBytes must be >= 1");
  }
  if (settings.maxBodyChars < 1) {
    throw new ConfigError("guard.maxBodyChars must be >= 1");
  }
  if (settings.maxRecipients < 1) {
    throw new ConfigError("guard.maxRecipients must be >= 1");
  }
  if (settings.requestTimeoutMs < 1) {
    throw new ConfigError("guard.requestTimeoutMs must be >= 1");
  }

  return settings;
}

function resolveOutputSettings(
  value: unknown,
  env: NodeJS.ProcessEnv,
  overrides: ConfigOverrides
): OutputSettings {
  const output = asObject(value, "output") ?? {};
  const rawFormat = overrides.format ?? env.EMAILBUDDY_FORMAT ?? output.format ?? "auto";

  if (typeof rawFormat !== "string" || !OUTPUT_FORMATS.includes(rawFormat as OutputFormat)) {
    throw new ConfigError(`output.format must be one of: ${OUTPUT_FORMATS.join(", ")}`);
  }

  const maxColWidth = toInteger(env.EMAILBUDDY_MAX_COL_WIDTH ?? output.maxColWidth ?? 60, "output.maxColWidth");
  if (maxColWidth < 4) {
    throw new ConfigError("output.maxColWidth must be >= 4");
  }

  return { format: rawFormat as OutputFormat, maxColWidth };
}

function resolveAuditSettings(
  value: unknown,
  env: NodeJS.ProcessEnv,
  overrides: ConfigOverrides
): AuditSettings {
  const audit = asObject(value, "audit") ?? {};

  const overridePath = overrides.auditLog ?? envString(env, "EMAILBUDDY_AUDIT_LOG");
  const configuredPath = asString(audit.path, "audit.path") ?? null;
  const pathValue = overridePath ?? configuredPath;

  const explicitEnabled = audit.enabled;
  if (explicitEnabled !== undefined && typeof explicitEnabled !== "boolean") {
    throw new ConfigError("audit.enabled must be a boolean");
  }
  if (explicitEnabled === true && !pathValue) {
    throw new ConfigError("audit.enabled is true but audit.path is not set");
  }

  const enabled = overridePath ? true : explicitEnabled === false ? false : Boolean(pathValue);

  return { enabled: enabled && Boolean(pathValue), path: pathValue };
}

function lookupEnv(
  env: NodeJS.ProcessEnv,
  name: unknown,
  field: string
): string | undefined {
  const key = asString(name, field);
  if (!key) return undefined;
  const value = env[key];
  return value === undefined || value === "" ? undefined : stripQuotes(value);
}

function stripQuotes(value: string): string {
  if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
    return value.slice(1, -1);
  }
  return value;
}

function pick<T>(entries: Array<[string, T | undefined]>): {
  value?: T;
  source?: string;
} {
  for (const [source, value] of entries) {
    if (value !== undefined && value !== "") return { value, source };
  }
  return {};
}

function envString(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key];
  return value === undefined || value === "" ? undefined : stripQuotes(value);
}

function envBool(env: NodeJS.ProcessEnv, key: string): boolean | undefined {
  const value = envString(env, key);
  if (value === undefined) return undefined;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  throw new ConfigError(`${key} must be a boolean value (got "${value}")`);
}

function envPort(env: NodeJS.ProcessEnv, key: string): number | undefined {
  const value = envString(env, key);
  return value === undefined ? undefined : asPort(value, key);
}

function asBool(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") {
    throw new ConfigError(`${field} must be a boolean`);
  }
  return value;
}

function asPort(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new ConfigError(`${field} must be a port number between 1 and 65535`);
  }
  return parsed;
}

function asObject(value: unknown, field: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new ConfigError(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new ConfigError(`${field} must be a string`);
  }
  return value;
}

function toInteger(value: unknown, field: string): number {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isInteger(parsed)) {
    throw new ConfigError(`${field} must be an integer (got ${JSON.stringify(value)})`);
  }
  return parsed;
}

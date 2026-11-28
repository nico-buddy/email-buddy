import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  loadConfig,
  resolveConfigPath,
} from "../../src/config/config";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "emailb-config-"));
}

function withEnv(env: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return env as NodeJS.ProcessEnv;
}

describe("loadConfig", () => {
  it("builds a config from environment variables", () => {
    const config = loadConfig(
      {},
      {
        env: withEnv({
          EMAILBUDDY_HOST: "imap.example.com",
          EMAILBUDDY_USER: "you@example.com",
          EMAILBUDDY_PASSWORD: "secret",
        }),
        cwd: tempDir(),
      }
    );

    expect(config.host).toBe("imap.example.com");
    expect(config.port).toBe(993);
    expect(config.tls).toBe(true);
    expect(config.auth).toEqual({ kind: "password", user: "you@example.com", password: "secret" });
    expect(config.authSource).toBe("env");
    expect(config.defaultFolder).toBe("INBOX");
  });

  it("accepts legacy IMAP_* environment variables", () => {
    const config = loadConfig(
      {},
      {
        env: withEnv({
          IMAP_HOST: "mail.corp.internal",
          IMAP_PORT: "143",
          IMAP_USER: "legacy@corp.internal",
          IMAP_PASSWORD: "pw",
        }),
        cwd: tempDir(),
      }
    );

    expect(config.host).toBe("mail.corp.internal");
    expect(config.port).toBe(143);
    expect(config.tls).toBe(true);
  });

  it("prefers EMAILBUDDY_* over legacy IMAP_* variables", () => {
    const config = loadConfig(
      {},
      {
        env: withEnv({
          EMAILBUDDY_HOST: "new.example.com",
          IMAP_HOST: "old.example.com",
          EMAILBUDDY_USER: "you@example.com",
          EMAILBUDDY_PASSWORD: "secret",
        }),
        cwd: tempDir(),
      }
    );

    expect(config.host).toBe("new.example.com");
  });

  it("uses XOAUTH2 token auth when a token is present", () => {
    const config = loadConfig(
      {},
      {
        env: withEnv({
          EMAILBUDDY_HOST: "outlook.office365.com",
          EMAILBUDDY_USER: "you@example.com",
          EMAILBUDDY_TOKEN: "eyJhbGciOi...",
        }),
        cwd: tempDir(),
      }
    );

    expect(config.auth).toEqual({ kind: "token", user: "you@example.com", accessToken: "eyJhbGciOi..." });
  });

  it("reads host, user and passwordEnv from the config file", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({ host: "imap.corp.com", user: "you@corp.com", passwordEnv: "CORP_MAIL_PW" })
    );

    const config = loadConfig(
      {},
      {
        env: withEnv({ CORP_MAIL_PW: "file-secret" }),
        cwd: dir,
      }
    );

    expect(config.host).toBe("imap.corp.com");
    expect(config.auth).toEqual({ kind: "password", user: "you@corp.com", password: "file-secret" });
    expect(config.authSource).toBe("emailb.config.json");
    expect(config.configPath).toBe(path.join(dir, "emailb.config.json"));
  });

  it("reads credentials from explicit config fields with env taking precedence", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({ host: "imap.corp.com", user: "file@corp.com", password: "file-pw" })
    );

    const config = loadConfig(
      {},
      {
        env: withEnv({ EMAILBUDDY_USER: "env@corp.com", EMAILBUDDY_PASSWORD: "env-pw" }),
        cwd: dir,
      }
    );

    expect(config.auth.user).toBe("env@corp.com");
    expect(config.authSource).toBe("env");
  });

  it("applies tls:false and derives the plain port", () => {
    const config = loadConfig(
      {},
      {
        env: withEnv({
          EMAILBUDDY_HOST: "mail.local",
          EMAILBUDDY_USER: "u",
          EMAILBUDDY_PASSWORD: "p",
        }),
        cwd: tempDir(),
      }
    );

    expect(config.port).toBe(993);

    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({ host: "mail.local", user: "u", password: "p", tls: false })
    );
    const plain = loadConfig({}, { cwd: dir });
    expect(plain.port).toBe(143);
    expect(plain.tls).toBe(false);
  });

  it("respects rejectUnauthorized from the config file", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({ host: "mail.local", user: "u", password: "p", rejectUnauthorized: false })
    );

    const config = loadConfig({}, { cwd: dir });
    expect(config.rejectUnauthorized).toBe(false);
  });

  it("applies guard overrides and validates ordering", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({
        host: "mail.local",
        user: "u",
        password: "p",
        guard: { defaultLimit: 5, maxLimit: 50, maxBodyChars: 2000, requestTimeoutMs: 5000 },
      })
    );

    const config = loadConfig({}, { cwd: dir });
    expect(config.guard.defaultLimit).toBe(5);
    expect(config.guard.maxLimit).toBe(50);
    expect(config.guard.maxBodyChars).toBe(2000);
    expect(config.guard.requestTimeoutMs).toBe(5000);

    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({
        host: "mail.local",
        user: "u",
        password: "p",
        guard: { defaultLimit: 50, maxLimit: 10 },
      })
    );
    expect(() => loadConfig({}, { cwd: dir })).toThrow("guard.maxLimit must be >= guard.defaultLimit");
  });

  it("reads defaultFolder from the config file", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({ host: "mail.local", user: "u", password: "p", defaultFolder: "Archive/2026" })
    );

    const config = loadConfig({}, { cwd: dir });
    expect(config.defaultFolder).toBe("Archive/2026");
  });

  // homeDir must be isolated: otherwise the developer's real
  // %APPDATA%/emailb/config.json leaks credentials into these negative cases.
  it("throws a helpful error when the host is missing", () => {
    expect(() =>
      loadConfig(
        {},
        { env: withEnv({ EMAILBUDDY_USER: "u", EMAILBUDDY_PASSWORD: "p" }), cwd: tempDir(), homeDir: tempDir() }
      )
    ).toThrow(/Missing IMAP host/);
  });

  it("throws when the user is missing", () => {
    expect(() =>
      loadConfig(
        {},
        { env: withEnv({ EMAILBUDDY_HOST: "mail.local", EMAILBUDDY_PASSWORD: "p" }), cwd: tempDir(), homeDir: tempDir() }
      )
    ).toThrow(/Missing mailbox user/);
  });

  it("throws when no credentials are available", () => {
    expect(() =>
      loadConfig(
        {},
        { env: withEnv({ EMAILBUDDY_HOST: "mail.local", EMAILBUDDY_USER: "u" }), cwd: tempDir(), homeDir: tempDir() }
      )
    ).toThrow(/EMAILBUDDY_PASSWORD/);
  });

  it("accepts a plaintext password in the config file without any env var", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({ host: "imap.exmail.qq.com", user: "you@corp.com", password: "client-secret-16" })
    );

    const config = loadConfig({}, { env: withEnv({}), cwd: dir });

    expect(config.auth).toEqual({
      kind: "password",
      user: "you@corp.com",
      password: "client-secret-16",
    });
    expect(config.authSource).toBe("emailb.config.json");
    expect(config.authWarnings).toEqual([]);
  });

  it("prefers a plaintext password over passwordEnv when both are present", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({
        host: "mail.local",
        user: "u",
        password: "plain-pw",
        passwordEnv: "MISSING_VAR",
      })
    );

    const config = loadConfig({}, { env: withEnv({}), cwd: dir });
    expect(config.auth).toEqual({ kind: "password", user: "u", password: "plain-pw" });
  });

  it("warns when an env credential shadows the plaintext config password", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({ host: "mail.local", user: "u", password: "plain-pw" })
    );

    const config = loadConfig(
      {},
      { env: withEnv({ EMAILBUDDY_PASSWORD: "stale-env-pw" }), cwd: dir }
    );

    expect(config.auth).toEqual({ kind: "password", user: "u", password: "stale-env-pw" });
    expect(config.authWarnings).toHaveLength(1);
    expect(config.authWarnings[0]).toContain("EMAILBUDDY_PASSWORD");
    expect(config.authWarnings[0]).toContain("unset");
  });

  it("warns for a shadowing XOAUTH2 token too", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({ host: "mail.local", user: "u", password: "plain-pw" })
    );

    const config = loadConfig(
      {},
      { env: withEnv({ EMAILBUDDY_TOKEN: "oauth-token" }), cwd: dir }
    );

    expect(config.auth.kind).toBe("token");
    expect(config.authWarnings[0]).toContain("EMAILBUDDY_TOKEN");
  });

  it("throws when a passwordEnv variable is not set", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({ host: "mail.local", user: "u", passwordEnv: "MISSING_VAR" })
    );

    expect(() => loadConfig({}, { cwd: dir })).toThrow(
      "Environment variable MISSING_VAR referenced by passwordEnv is not set"
    );
    expect(() => loadConfig({}, { cwd: dir })).toThrow(/plaintext "password"/);
  });

  it("rejects a non-integer port and an invalid format", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({ host: "mail.local", port: "not-a-port", user: "u", password: "p" })
    );
    expect(() => loadConfig({}, { cwd: dir })).toThrow(/port/);

    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({ host: "mail.local", user: "u", password: "p", output: { format: "xml" } })
    );
    expect(() => loadConfig({}, { cwd: dir })).toThrow(/output.format must be one of/);
  });

  it("rejects audit.enabled without audit.path", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({ host: "mail.local", user: "u", password: "p", audit: { enabled: true } })
    );

    expect(() => loadConfig({}, { cwd: dir })).toThrow(
      "audit.enabled is true but audit.path is not set"
    );
  });

  it("derives SMTP settings from the IMAP host and user", () => {
    const config = loadConfig(
      {},
      {
        env: withEnv({
          EMAILBUDDY_HOST: "imap.exmail.qq.com",
          EMAILBUDDY_USER: "you@example.com",
          EMAILBUDDY_PASSWORD: "secret",
        }),
        cwd: tempDir(),
      }
    );

    expect(config.smtp).toEqual({
      host: "smtp.exmail.qq.com",
      port: 465,
      secure: true,
      from: "you@example.com",
      rejectUnauthorized: true,
    });
    expect(config.guard.maxRecipients).toBe(50);
  });

  it("maps Outlook IMAP hosts and reads smtp settings from the config file", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "emailb.config.json"),
      JSON.stringify({
        host: "outlook.office365.com",
        user: "you@example.com",
        password: "secret",
        smtp: { host: "smtp.custom.example", port: 587, secure: false, from: "sender@example.com" },
      })
    );

    const config = loadConfig({}, { cwd: dir, env: withEnv({}) });
    expect(config.smtp).toEqual({
      host: "smtp.custom.example",
      port: 587,
      secure: false,
      from: "sender@example.com",
      rejectUnauthorized: true,
    });

    const overridden = loadConfig(
      {},
      {
        cwd: dir,
        env: withEnv({ EMAILBUDDY_SMTP_HOST: "env.smtp.example", EMAILBUDDY_SMTP_PORT: "2525", EMAILBUDDY_SMTP_SECURE: "true" }),
      }
    );
    expect(overridden.smtp.host).toBe("env.smtp.example");
    expect(overridden.smtp.port).toBe(2525);
    expect(overridden.smtp.secure).toBe(true);
  });
});

describe("resolveConfigPath", () => {
  it("prefers --config over everything else", () => {
    const dir = tempDir();
    const filePath = path.join(dir, "custom.json");
    fs.writeFileSync(filePath, "{}");

    expect(resolveConfigPath({ configPath: filePath, cwd: tempDir() })).toBe(filePath);
    expect(() => resolveConfigPath({ configPath: path.join(dir, "missing.json"), cwd: dir })).toThrow(
      /Config file not found/
    );
  });

  it("uses EMAILBUDDY_CONFIG when set", () => {
    const dir = tempDir();
    const filePath = path.join(dir, "via-env.json");
    fs.writeFileSync(filePath, "{}");

    expect(
      resolveConfigPath({ env: withEnv({ EMAILBUDDY_CONFIG: filePath }), cwd: tempDir() })
    ).toBe(filePath);
  });

  it("falls back to ./emailb.config.json and then to no config", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "emailb.config.json"), "{}");
    expect(resolveConfigPath({ cwd: dir })).toBe(path.join(dir, "emailb.config.json"));

    expect(resolveConfigPath({ cwd: tempDir(), platform: "linux" })).toBeNull();
  });
});

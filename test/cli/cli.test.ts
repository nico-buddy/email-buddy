import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { runCli, type CliDeps } from "../../src/main";
import { MailConnectionError, MailSendError } from "../../src/errors";
import { createFakeMail, type FakeMail } from "../helpers/fake-mail";

interface Captured {
  code: number;
  out: string;
  err: string;
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "emailb-cli-"));
}

function baseEnv(): Record<string, string> {
  return {
    EMAILBUDDY_HOST: "imap.example.com",
    EMAILBUDDY_USER: "you@example.com",
    EMAILBUDDY_PASSWORD: "secret",
  };
}

async function run(argv: string[], overrides: Partial<CliDeps> = {}, mail?: FakeMail): Promise<{ captured: Captured; mail: FakeMail }> {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  const client = mail ?? createFakeMail();

  const code = await runCli(argv, {
    stdout: { write: (chunk: string) => (outChunks.push(chunk), true) } as unknown as NodeJS.WritableStream,
    stderr: { write: (chunk: string) => (errChunks.push(chunk), true) } as unknown as NodeJS.WritableStream,
    stdoutIsTTY: false,
    env: baseEnv() as unknown as NodeJS.ProcessEnv,
    cwd: tempDir(),
    mailFactory: () => client,
    ...overrides,
  });

  return {
    captured: { code, out: outChunks.join(""), err: errChunks.join("") },
    mail: client,
  };
}

function jsonOut(captured: Captured): any {
  return JSON.parse(captured.out);
}

describe("runCli", () => {
  it("prints the version", async () => {
    const { captured } = await run(["--version"]);
    expect(captured.code).toBe(0);
    expect(captured.out).toBe("emailb 0.1.0\n");
  });

  it("prints help for no command and for --help", async () => {
    for (const argv of [[], ["--help"], ["help"]]) {
      const { captured } = await run(argv);
      expect(captured.code).toBe(0);
      expect(captured.out).toContain("emailb — email CLI");
    }
  });

  it("rejects unknown commands with a USAGE envelope and exit code 2", async () => {
    const { captured } = await run(["explode"]);
    expect(captured.code).toBe(2);
    const parsed = jsonOut(captured);
    expect(parsed.ok).toBe(false);
    expect(parsed.code).toBe("USAGE");
    expect(parsed.reason).toContain('Unknown command "explode"');
  });

  it("lists messages as json by default when piped", async () => {
    const { captured, mail } = await run(["list"]);
    expect(captured.code).toBe(0);
    const parsed = jsonOut(captured);
    expect(parsed.ok).toBe(true);
    expect(parsed.host).toBe("imap.example.com");
    expect(parsed.command).toBe("list");
    expect(parsed.data.folder).toBe("INBOX");
    expect(parsed.data.count).toBe(20);
    expect(parsed.data.total).toBe(25);
    expect(parsed.data.messages[0].uid).toBe(25);
    expect(mail.calls).toContain("close");
  });

  it("warns and pages when there are more matches", async () => {
    const { captured } = await run(["list", "--limit", "5"]);
    const parsed = jsonOut(captured);
    expect(parsed.data.count).toBe(5);
    expect(parsed.warnings[0]).toContain("showing 5 of 25 messages");
    expect(captured.err).toContain("warning: showing 5 of 25 messages");
  });

  it("applies --start and --from filters", async () => {
    const { captured } = await run(["list", "--from", "alice", "--limit", "3", "--start", "2"]);
    const parsed = jsonOut(captured);
    expect(parsed.data.criteria.from).toBe("alice");
    expect(parsed.data.count).toBe(3);
  });

  it("filters unseen messages", async () => {
    const { captured } = await run(["list", "--unseen"]);
    const parsed = jsonOut(captured);
    expect(parsed.data.total).toBe(9);
    expect(parsed.data.messages.every((m: any) => !m.seen)).toBe(true);
  });

  it("maps search to list and get to message", async () => {
    const { captured } = await run(["search", "--limit", "1"]);
    expect(jsonOut(captured).command).toBe("list");

    const { captured: capturedGet } = await run(["get", "1042"]);
    expect(jsonOut(capturedGet).command).toBe("message");
  });

  it("rejects conflicting flag criteria and bad dates", async () => {
    const both = await run(["list", "--unseen", "--seen"]);
    expect(both.captured.code).toBe(2);
    expect(jsonOut(both.captured).reason).toContain("not both");

    const badDate = await run(["list", "--since", "2026/10/01"]);
    expect(badDate.captured.code).toBe(2);
    expect(jsonOut(badDate.captured).reason).toContain("--since");
  });

  it("rejects criteria flags on non-list commands", async () => {
    const { captured } = await run(["message", "1042", "--from", "x"]);
    expect(captured.code).toBe(2);
    expect(jsonOut(captured).reason).toContain("--from");
  });

  it("shows one message as a detail view with truncation", async () => {
    const { captured } = await run(["message", "1042"]);
    expect(captured.code).toBe(0);
    const parsed = jsonOut(captured);
    expect(parsed.data.message.uid).toBe(1042);
    expect(parsed.data.message.textBody).toBe("Hello body");
    expect(parsed.data.message.htmlBody).toBeNull();

    const limited = await run(["message", "1042", "--body-limit", "5"]);
    expect(jsonOut(limited.captured).data.message.truncated).toBe(true);
    expect(jsonOut(limited.captured).data.message.textBody).toContain("truncated at 5 characters");
  });

  it("serves the html part when requested", async () => {
    const { captured } = await run(["message", "1042", "--html"]);
    expect(jsonOut(captured).data.message.htmlBody).toBe("<p>Hello body</p>");
  });

  it("rejects a non-numeric uid", async () => {
    const { captured } = await run(["message", "abc"]);
    expect(captured.code).toBe(2);
    expect(jsonOut(captured).reason).toContain("uid must be a positive integer");
  });

  it("lists attachments", async () => {
    const { captured } = await run(["attachments", "1042"]);
    const parsed = jsonOut(captured);
    expect(parsed.data.count).toBe(2);
    expect(parsed.data.attachments[0].filename).toBe("report-q3.xlsx");
  });

  it("downloads an attachment into a directory and refuses to overwrite without --force", async () => {
    const cwd = tempDir();
    const first = await run(["attachment", "1042", "2", "--out", "downloads/"], { cwd });
    expect(first.captured.code).toBe(0);
    const saved = path.join(cwd, "downloads", "chart.png");
    expect(fs.existsSync(saved)).toBe(true);
    expect(jsonOut(first.captured).data.bytes).toBeGreaterThan(0);

    const second = await run(["attachment", "1042", "2", "--out", "downloads/"], { cwd });
    expect(second.captured.code).toBe(2);
    expect(jsonOut(second.captured).reason).toContain("File already exists");

    const forced = await run(["attachment", "1042", "2", "--out", "downloads/", "--force"], { cwd });
    expect(forced.captured.code).toBe(0);
  });

  it("rejects an out-of-range attachment index", async () => {
    const { captured } = await run(["attachment", "1042", "9", "--out", "x.bin"]);
    expect(captured.code).toBe(1);
    expect(jsonOut(captured).reason).toContain("Attachment 9 does not exist");
  });

  it("requires --out for attachment", async () => {
    const { captured } = await run(["attachment", "1042", "1"]);
    expect(captured.code).toBe(2);
    expect(jsonOut(captured).reason).toContain("Missing --out");
  });

  it("runs doctor and reports a healthy check list", async () => {
    const { captured } = await run(["doctor"]);
    expect(captured.code).toBe(0);
    const parsed = jsonOut(captured);
    expect(parsed.data.healthy).toBe(true);
    const checks = parsed.data.checks.map((c: any) => c.check);
    expect(checks).toEqual(expect.arrayContaining(["config", "server", "auth", "connect"]));
  });

  it("runs me with account details", async () => {
    const { captured } = await run(["me"]);
    const parsed = jsonOut(captured);
    expect(parsed.data.account.user).toBe("you@example.com");
    expect(parsed.data.account.authKind).toBe("password");
  });

  it("lists folders in table format", async () => {
    const { captured } = await run(["folders", "--format", "table"]);
    expect(captured.code).toBe(0);
    expect(captured.out.split("\n")[0]).toContain("PATH");
    expect(captured.out).toContain("INBOX");
  });

  it("prints the config path without needing credentials", async () => {
    const dir = tempDir();
    const configPath = path.join(dir, "emailb.config.json");
    fs.writeFileSync(configPath, "{}");

    const { captured } = await run(["config", "path"], {
      env: {} as unknown as NodeJS.ProcessEnv,
    }, createFakeMail());
    void captured;

    const withFlag = await run(["config", "path", "--config", configPath], {
      env: {} as unknown as NodeJS.ProcessEnv,
    });
    expect(withFlag.captured.code).toBe(0);
    expect(jsonOut(withFlag.captured).configPath).toBe(configPath);

    const missing = await run(["config", "path", "--config", path.join(dir, "nope.json")], {
      env: {} as unknown as NodeJS.ProcessEnv,
    });
    expect(missing.captured.code).toBe(2);
  });

  it("maps connection errors to exit code 3 and json code CONNECTION", async () => {
    const failing = createFakeMail({ listError: new MailConnectionError("connection refused", "imap.example.com") });
    const { captured } = await run(["list"], {}, failing);
    expect(captured.code).toBe(3);
    const parsed = jsonOut(captured);
    expect(parsed.ok).toBe(false);
    expect(parsed.code).toBe("CONNECTION");
    expect(failing.calls).toContain("close");
  });

  it("appends a jsonl audit record when --audit-log is given", async () => {
    const cwd = tempDir();
    const logPath = path.join(cwd, "audit.jsonl");
    const { captured } = await run(["list", "--limit", "1", "--audit-log", logPath], { cwd });
    expect(captured.code).toBe(0);

    const line = fs.readFileSync(logPath, "utf8").trim().split("\n")[0];
    const entry = JSON.parse(line);
    expect(entry.ok).toBe(true);
    expect(entry.command).toBe("list");
    expect(entry.host).toBe("imap.example.com");
    expect(entry.user).toBe("you@example.com");
  });

  it("renders list as csv for list commands", async () => {
    const { captured } = await run(["list", "--limit", "2", "--format", "csv"]);
    const lines = captured.out.trim().split("\n");
    expect(lines[0]).toBe("UID,DATE,FROM,SUBJECT,ATT");
    expect(lines.length).toBe(3);
  });

  it("rejects csv for non-list commands", async () => {
    // Non-json formats report errors on stderr, mirroring jirab's behavior.
    const { captured } = await run(["message", "1042", "--format", "csv"]);
    expect(captured.code).toBe(2);
    expect(captured.err).toContain("only valid for list commands");
  });

  it("refuses to send without --yes", async () => {
    const { captured, mail } = await run([
      "send", "--to", "bob@example.com", "--subject", "Hi", "--body", "Hello",
    ]);
    expect(captured.code).toBe(2);
    expect(jsonOut(captured).reason).toContain("Refusing to send without --yes");
    expect(mail.sendCalls).toHaveLength(0);
  });

  it("previews a message with --dry-run without sending", async () => {
    const { captured, mail } = await run([
      "send", "--to", "bob@example.com", "--subject", "Hi", "--body", "Hello", "--dry-run",
    ]);
    expect(captured.code).toBe(0);
    const parsed = jsonOut(captured);
    expect(parsed.command).toBe("send");
    expect(parsed.data.dryRun).toBe(true);
    expect(parsed.data.sent).toBe(false);
    expect(parsed.data.bodyChars).toBe(5);
    expect(mail.sendCalls).toHaveLength(0);
  });

  it("sends with cc, bcc, a body file and an attachment after --yes", async () => {
    const cwd = tempDir();
    fs.writeFileSync(path.join(cwd, "mail.txt"), "Hello from file");
    fs.writeFileSync(path.join(cwd, "report.csv"), "a,b\n1,2\n");

    const { captured, mail } = await run([
      "send", "--to", "bob@example.com", "--to", "carol@example.com",
      "--cc", "dave@example.com", "--bcc", "erin@example.com",
      "--from", "sender@example.com", "--subject", "Report",
      "--body-file", "mail.txt", "--attach", "report.csv", "--yes",
    ], { cwd });

    expect(captured.code).toBe(0);
    const parsed = jsonOut(captured);
    expect(parsed.data.sent).toBe(true);
    expect(parsed.data.messageId).toBe("<fake@example.com>");
    expect(mail.sendCalls).toHaveLength(1);
    const sent = mail.sendCalls[0];
    expect(sent.to).toEqual(["bob@example.com", "carol@example.com"]);
    expect(sent.cc).toEqual(["dave@example.com"]);
    expect(sent.bcc).toEqual(["erin@example.com"]);
    expect(sent.from).toBe("sender@example.com");
    expect(sent.text).toBe("Hello from file");
    expect(sent.attachments?.[0].filename).toBe("report.csv");
    expect(parsed.data.attachments[0].bytes).toBe(8);
  });

  it("supports HTML bodies and rejects conflicting body flags", async () => {
    const { captured, mail } = await run([
      "send", "--to", "bob@example.com", "--subject", "HTML",
      "--html-body", "<p>Hi</p>", "--yes",
    ]);
    expect(captured.code).toBe(0);
    expect(mail.sendCalls[0].html).toBe("<p>Hi</p>");

    const conflict = await run([
      "send", "--to", "bob@example.com", "--subject", "HTML",
      "--body", "x", "--body-file", "x.txt", "--dry-run",
    ]);
    expect(conflict.captured.code).toBe(2);
    expect(jsonOut(conflict.captured).reason).toContain("not both");
  });

  it("validates recipients and guard limits before sending", async () => {
    const invalid = await run([
      "send", "--to", "not-an-address", "--subject", "Hi", "--body", "Hello", "--dry-run",
    ]);
    expect(invalid.captured.code).toBe(2);
    expect(jsonOut(invalid.captured).reason).toContain("Invalid email address");

    const tooLong = await run([
      "send", "--to", "bob@example.com", "--subject", "Hi",
      "--body", "x".repeat(101), "--dry-run",
    ], {
      env: { ...baseEnv(), EMAILBUDDY_MAX_BODY_CHARS: "100" } as unknown as NodeJS.ProcessEnv,
    });
    expect(tooLong.captured.code).toBe(2);
    expect(jsonOut(tooLong.captured).reason).toContain("guard.maxBodyChars");
    expect(invalid.mail.sendCalls).toHaveLength(0);
    expect(tooLong.mail.sendCalls).toHaveLength(0);
  });

  it("maps SMTP send failures to SEND with exit code 5", async () => {
    const failing = createFakeMail({
      sendError: new MailSendError("550 mailbox unavailable", "smtp.example.com"),
    });
    const { captured, mail } = await run([
      "send", "--to", "bob@example.com", "--subject", "Hi", "--body", "Hello", "--yes",
    ], {}, failing);
    expect(captured.code).toBe(5);
    const parsed = jsonOut(captured);
    expect(parsed.ok).toBe(false);
    expect(parsed.code).toBe("SEND");
    expect(parsed.reason).toContain("550 mailbox unavailable");
    expect(mail.calls).toContain("close");
  });
});

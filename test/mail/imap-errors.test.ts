import {
  describeImapError,
  hintForHost,
  isAuthFailure,
  mapConnectError,
  mapOperationError,
} from "../../src/mail/imap-errors";
import { MailAuthError, MailConnectionError, MailTimeoutError } from "../../src/errors";

/** Shape of a real imapflow AUTHENTICATE failure against imap.exmail.qq.com. */
function exmailAuthError(): Error {
  const err = new Error("Command failed") as Error & Record<string, unknown>;
  err.response =
    "2 NO Login fail. Account is abnormal, service is not open, password is incorrect, " +
    "login frequency limited, or system is busy.";
  err.responseStatus = "NO";
  err.executedCommand = "2 AUTHENTICATE PLAIN";
  err.responseText =
    "Login fail. Account is abnormal, service is not open, password is incorrect, " +
    "login frequency limited, or system is busy.";
  err.authenticationFailed = true;
  return err;
}

describe("describeImapError", () => {
  it("surfaces the server reply instead of imapflow's generic message", () => {
    const detail = describeImapError(exmailAuthError());
    expect(detail).toContain("Login fail");
    expect(detail).not.toBe("Command failed");
  });

  it("falls back to the plain message when no server reply exists", () => {
    expect(describeImapError(new Error("boom"))).toBe("boom");
  });

  it("reports the underlying socket code from cause", () => {
    const err = new Error("connect ECONNREFUSED") as Error & { cause?: { code: string } };
    err.cause = { code: "ECONNREFUSED" };
    expect(describeImapError(err)).toBe("ECONNREFUSED");
  });
});

describe("isAuthFailure", () => {
  it("detects imapflow's authenticationFailed flag", () => {
    expect(isAuthFailure(exmailAuthError())).toBe(true);
    expect(isAuthFailure(new Error("boom"))).toBe(false);
    expect(isAuthFailure(null)).toBe(false);
  });
});

describe("mapConnectError", () => {
  it("maps a failed exmail login to AUTH even though message says Command failed", () => {
    const mapped = mapConnectError(exmailAuthError(), "imap.exmail.qq.com", 993);
    expect(mapped).toBeInstanceOf(MailAuthError);
    expect((mapped as MailAuthError).host).toBe("imap.exmail.qq.com");
  });

  it("appends the Tencent setup checklist for exmail hosts", () => {
    const mapped = mapConnectError(exmailAuthError(), "imap.exmail.qq.com", 993);
    expect(mapped.message).toContain("客户端访问权限");
    expect(mapped.message).toContain("客户端专用密码");
  });

  it("keeps other providers free of the Tencent checklist", () => {
    const mapped = mapConnectError(exmailAuthError(), "imap.example.com", 993);
    expect(mapped).toBeInstanceOf(MailAuthError);
    expect(mapped.message).not.toContain("客户端专用密码");
  });

  it("still maps timeouts and transport failures", () => {
    const timeout = new Error("Connection timed out") as Error & Record<string, unknown>;
    expect(mapConnectError(timeout, "imap.example.com", 993)).toBeInstanceOf(MailTimeoutError);

    const refused = new Error("read ECONNRESET") as Error & { cause?: { code: string } };
    refused.cause = { code: "ECONNRESET" };
    expect(mapConnectError(refused, "imap.example.com", 993)).toBeInstanceOf(MailConnectionError);
  });

  it("passes through errors that are already typed", () => {
    const original = new MailAuthError("already mapped", "imap.example.com");
    expect(mapConnectError(original, "imap.example.com", 993)).toBe(original);
  });
});

describe("mapOperationError", () => {
  it("maps a mid-session auth error to AUTH", () => {
    const mapped = mapOperationError(exmailAuthError(), "imap.exmail.qq.com", 'folder "INBOX"');
    expect(mapped).toBeInstanceOf(MailAuthError);
  });
});

describe("hintForHost", () => {
  it("matches exmail and its overseas node", () => {
    expect(hintForHost("imap.exmail.qq.com")).toContain("腾讯企业邮箱");
    expect(hintForHost("hwimap.exmail.qq.com")).toContain("腾讯企业邮箱");
  });

  it("does not confuse qq.com with exmail.qq.com", () => {
    expect(hintForHost("imap.qq.com")).toContain("授权码");
    expect(hintForHost("imap.qq.com")).not.toContain("客户端专用密码");
  });

  it("returns undefined for unknown hosts", () => {
    expect(hintForHost("imap.example.com")).toBeUndefined();
  });
});

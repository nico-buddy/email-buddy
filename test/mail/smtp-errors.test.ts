import {
  MailAuthError,
  MailConnectionError,
  MailSendError,
  MailTimeoutError,
} from "../../src/errors";
import { mapSmtpError } from "../../src/mail/smtp-errors";

describe("mapSmtpError", () => {
  it("classifies SMTP authentication failures", () => {
    const err = mapSmtpError({ responseCode: 535, message: "5.7.8 Authentication failed" }, "smtp.example.com", 465);
    expect(err).toBeInstanceOf(MailAuthError);
    expect(err.message).toContain("Authentication failed");
  });

  it("classifies timeouts and connection failures", () => {
    expect(mapSmtpError({ code: "ETIMEDOUT", message: "timeout" }, "smtp.example.com", 465)).toBeInstanceOf(
      MailTimeoutError
    );
    expect(mapSmtpError({ code: "ENOTFOUND", message: "getaddrinfo failed" }, "smtp.example.com", 465)).toBeInstanceOf(
      MailConnectionError
    );
  });

  it("keeps message-level rejections as send errors", () => {
    const err = mapSmtpError({ responseCode: 550, message: "5.1.1 Mailbox unavailable" }, "smtp.example.com", 465);
    expect(err).toBeInstanceOf(MailSendError);
    expect(err.message).toContain("550");
  });

  it("passes through already-classified errors", () => {
    const original = new MailSendError("already mapped", "smtp.example.com");
    expect(mapSmtpError(original, "smtp.example.com", 465)).toBe(original);
  });
});

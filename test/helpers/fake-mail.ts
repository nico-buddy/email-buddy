import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type {
  AccountInfo,
  DownloadedAttachment,
  ListMessagesParams,
  ListMessagesResult,
  MailAttachment,
  MailClient,
  MailFolder,
  MailMessage,
  MailSummary,
  MessageOptions,
  SendMailParams,
  SentMessage,
} from "../../src/mail/types";

export function fakeSummary(overrides: Partial<MailSummary> = {}): MailSummary {
  return {
    uid: 1,
    subject: "Test message",
    from: "Alice <alice@example.com>",
    fromAddress: "alice@example.com",
    to: "bob@example.com",
    date: "2026-10-30T08:00:00.000Z",
    seen: true,
    flagged: false,
    attachmentCount: 0,
    sizeBytes: 1024,
    ...overrides,
  };
}

export function fakeMessage(overrides: Partial<MailMessage> = {}): MailMessage {
  return {
    uid: 1,
    folder: "INBOX",
    subject: "Test message",
    from: "Alice <alice@example.com>",
    to: "bob@example.com",
    cc: "",
    date: "2026-10-30T08:00:00.000Z",
    messageId: "<test@example.com>",
    seen: true,
    textBody: "Hello body",
    htmlBody: null,
    truncated: false,
    attachments: [],
    sizeBytes: 1024,
    ...overrides,
  };
}

export interface FakeMailOptions {
  folders?: MailFolder[];
  messages?: MailSummary[];
  message?: MailMessage;
  attachments?: MailAttachment[];
  account?: Partial<AccountInfo>;
  listError?: Error;
  accountError?: Error;
  sendError?: Error;
  sendResult?: Partial<SentMessage>;
}

export interface FakeMail extends MailClient {
  calls: string[];
  sendCalls: SendMailParams[];
}

export function createFakeMail(options: FakeMailOptions = {}): FakeMail {
  const calls: string[] = [];
  const sendCalls: SendMailParams[] = [];

  const folders: MailFolder[] = options.folders ?? [
    { path: "INBOX", name: "INBOX", delimiter: "/", specialUse: "\\Inbox", subscribed: true },
    { path: "Sent", name: "Sent", delimiter: "/", specialUse: undefined, subscribed: true },
  ];

  const summaries: MailSummary[] =
    options.messages ??
    Array.from({ length: 25 }, (_, index) =>
      fakeSummary({
        uid: index + 1,
        subject: `Message ${index + 1}`,
        date: new Date(Date.UTC(2026, 9, 1 + (index % 28), 8)).toISOString(),
        seen: index % 3 !== 0,
        attachmentCount: index === 4 ? 2 : 0,
      })
    );

  const message: MailMessage =
    options.message ?? fakeMessage({ uid: 1042, folder: "INBOX", subject: "Quarterly report" });

  const attachments: MailAttachment[] = options.attachments ?? [
    { index: 1, filename: "report-q3.xlsx", contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", sizeBytes: 20480, contentId: "" },
    { index: 2, filename: "chart.png", contentType: "image/png", sizeBytes: 51200, contentId: "<img1@example.com>" },
  ];

  const account: AccountInfo = {
    host: "imap.example.com",
    port: 993,
    tls: true,
    user: "you@example.com",
    authKind: "password",
    folderCount: folders.length,
    capabilities: ["IMAP4rev1", "UIDPLUS", "IDLE"],
    ...options.account,
  };

  return {
    calls,
    sendCalls,

    async account(): Promise<AccountInfo> {
      calls.push("account");
      if (options.accountError) throw options.accountError;
      return account;
    },

    async folders(): Promise<MailFolder[]> {
      calls.push("folders");
      return folders;
    },

    async listMessages(params: ListMessagesParams): Promise<ListMessagesResult> {
      calls.push(`list:${params.folder}`);
      if (options.listError) throw options.listError;

      let filtered = [...summaries];
      if (params.from !== undefined) {
        filtered = filtered.filter((message) => message.from.toLowerCase().includes(params.from!.toLowerCase()));
      }
      if (params.subject !== undefined) {
        filtered = filtered.filter((message) => message.subject.toLowerCase().includes(params.subject!.toLowerCase()));
      }
      if (params.seen === false) {
        filtered = filtered.filter((message) => !message.seen);
      }
      if (params.seen === true) {
        filtered = filtered.filter((message) => message.seen);
      }
      if (params.since !== undefined) {
        filtered = filtered.filter((message) => message.date.slice(0, 10) >= params.since!);
      }

      const total = filtered.length;
      const messages = filtered
        .sort((a, b) => b.uid - a.uid)
        .slice(params.startAt, params.startAt + params.limit);
      return { messages, total };
    },

    async message(folder: string, uid: number, opts: MessageOptions): Promise<MailMessage> {
      calls.push(`message:${folder}:${uid}`);
      if (uid !== message.uid) {
        throw new Error(`Message uid ${uid} not found in folder "${folder}"`);
      }
      const truncated = message.textBody.length > opts.bodyLimit;
      return {
        ...message,
        textBody: truncated
          ? `${message.textBody.slice(0, opts.bodyLimit)}\n[truncated at ${opts.bodyLimit} characters]`
          : message.textBody,
        truncated,
        htmlBody: opts.includeHtml ? (message.htmlBody ?? "<p>Hello body</p>") : null,
      };
    },

    async attachments(folder: string, uid: number): Promise<MailAttachment[]> {
      calls.push(`attachments:${folder}:${uid}`);
      if (uid !== message.uid) {
        throw new Error(`Message uid ${uid} not found in folder "${folder}"`);
      }
      return attachments;
    },

    async downloadAttachment(
      folder: string,
      uid: number,
      index: number,
      destination: string
    ): Promise<DownloadedAttachment> {
      calls.push(`download:${folder}:${uid}:${index}`);
      if (uid !== message.uid) {
        throw new Error(`Message uid ${uid} not found in folder "${folder}"`);
      }
      const target = attachments[index - 1];
      if (!target) {
        throw new Error(`Attachment ${index} does not exist on message uid ${uid}`);
      }
      const content = Buffer.from(`bytes-of-${target.filename}`);
      await mkdir(path.dirname(destination), { recursive: true });
      await writeFile(destination, content);
      return {
        path: destination,
        bytes: content.byteLength,
        filename: target.filename,
        contentType: target.contentType,
      };
    },

    async sendMail(params: SendMailParams): Promise<SentMessage> {
      calls.push("send");
      sendCalls.push(params);
      if (options.sendError) throw options.sendError;
      return {
        messageId: "<fake@example.com>",
        accepted: params.to,
        rejected: [],
        response: "250 OK",
        ...options.sendResult,
      };
    },

    async close(): Promise<void> {
      calls.push("close");
    },
  };
}

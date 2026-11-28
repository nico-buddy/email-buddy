import type { ResolvedConfig } from "../../src/config/config";
import type { ListMessagesParams } from "../../src/mail/types";

// The fake deliberately behaves like imap.exmail.qq.com: search() ignores any
// string criteria and returns ALL uids.
const state: {
  search: jest.Mock;
  fetch: jest.Mock;
  messages: any[];
  uids: number[];
} = {
  search: jest.fn(),
  fetch: jest.fn(),
  messages: [],
  uids: [],
};

jest.mock("imapflow", () => ({
  ImapFlow: jest.fn().mockImplementation(() => ({
    connect: jest.fn().mockResolvedValue(undefined),
    getMailboxLock: jest.fn().mockResolvedValue({ release: jest.fn() }),
    search: (...args: any[]) => state.search(...args),
    fetch: (...args: any[]) => state.fetch(...args),
    close: jest.fn(),
    logout: jest.fn().mockResolvedValue(undefined),
    capabilities: new Map(),
    list: jest.fn().mockResolvedValue([]),
  })),
}));

import { createMailClient } from "../../src/mail/client";

const config: ResolvedConfig = {
  host: "imap.example.com",
  port: 993,
  tls: true,
  rejectUnauthorized: true,
  auth: { kind: "password", user: "you@example.com", password: "secret" },
  authSource: "test",
  authWarnings: [],
  defaultFolder: "INBOX",
  smtp: {
    host: "smtp.example.com",
    port: 465,
    secure: true,
    from: "you@example.com",
    rejectUnauthorized: true,
  },
  guard: {
    defaultLimit: 20,
    maxLimit: 100,
    maxAttachmentBytes: 52428800,
    maxBodyChars: 50000,
    maxRecipients: 50,
    requestTimeoutMs: 30000,
  },
  output: { format: "json", maxColWidth: 60 },
  audit: { enabled: false, path: null },
  configPath: null,
};

function message(
  uid: number,
  subject: string,
  fromName: string,
  fromAddress: string,
  toAddress = "you@example.com"
): any {
  return {
    uid,
    envelope: {
      subject,
      from: [{ name: fromName, address: fromAddress }],
      to: [{ address: toAddress }],
      date: new Date("2026-11-02T09:14:31.000Z"),
    },
    internalDate: new Date("2026-11-02T09:14:31.000Z"),
    flags: new Set(["\\Seen"]),
    size: 1024,
  };
}

function params(overrides: Partial<ListMessagesParams> = {}): ListMessagesParams {
  return { folder: "INBOX", limit: 20, startAt: 0, ...overrides };
}

beforeEach(() => {
  state.messages = [
    message(101, "项目 2611 冒烟用例", "张三", "zhangsan@example.com"),
    message(102, "项目 2610 冒烟用例", "张三", "zhangsan@example.com"),
    message(103, "项目第三期周报", "李四", "lisi@example.com"),
  ];
  state.uids = state.messages.map((m) => m.uid);
  state.search.mockReset().mockImplementation(async () => state.uids);
  state.fetch.mockReset().mockImplementation(async function* (range: number[]) {
    const wanted = Array.isArray(range) ? range : [range];
    for (const m of state.messages) {
      if (wanted.includes(m.uid)) yield m;
    }
  });
});

describe("listMessages text criteria", () => {
  it("does not send text criteria to IMAP SEARCH", async () => {
    const client = createMailClient(config);
    await client.listMessages(params({ subject: "冒烟", from: "张三", to: "example" }));
    const query = state.search.mock.calls[0][0];
    expect(query).not.toHaveProperty("subject");
    expect(query).not.toHaveProperty("from");
    expect(query).not.toHaveProperty("to");
    await client.close();
  });

  it("filters locally even when the server returns ALL uids for a nonsense subject", async () => {
    const client = createMailClient(config);
    const result = await client.listMessages(params({ subject: "zzz-no-such-mail-9999" }));
    expect(result.total).toBe(0);
    expect(result.messages).toEqual([]);
    await client.close();
  });

  it("matches Chinese subjects and reports a correct total", async () => {
    const client = createMailClient(config);
    const result = await client.listMessages(params({ subject: "冒烟用例" }));
    expect(result.total).toBe(2);
    expect(result.messages.map((m) => m.uid)).toEqual([102, 101]); // newest first
    await client.close();
  });

  it("is case-insensitive and matches display name or bare address for --from", async () => {
    const client = createMailClient(config);
    const byName = await client.listMessages(params({ from: "张三" }));
    expect(byName.total).toBe(2);
    const byAddress = await client.listMessages(params({ from: "LISI@EXAMPLE.COM" }));
    expect(byAddress.messages.map((m) => m.uid)).toEqual([103]);
    await client.close();
  });

  it("ANDs multiple text filters", async () => {
    const client = createMailClient(config);
    const result = await client.listMessages(
      params({ subject: "2611", from: "zhangsan", to: "example" })
    );
    expect(result.messages.map((m) => m.uid)).toEqual([101]);
    await client.close();
  });

  it("still pushes date/flag criteria down to SEARCH and combines with local text filter", async () => {
    const client = createMailClient(config);
    state.search.mockImplementation(async () => [101, 102]); // server honours --since
    const result = await client.listMessages(params({ since: "2026-11-01", subject: "冒烟" }));
    expect(state.search.mock.calls[0][0]).toHaveProperty("since");
    expect(result.total).toBe(2);
    expect(result.messages.map((m) => m.uid)).toEqual([102, 101]);
    await client.close();
  });

  it("keeps the fast path (page-only fetch) when there are no text filters", async () => {
    const client = createMailClient(config);
    const result = await client.listMessages(params({ limit: 2 }));
    expect(result.total).toBe(3);
    expect(state.fetch).toHaveBeenCalledTimes(1);
    expect(state.fetch.mock.calls[0][0]).toEqual([103, 102]);
    await client.close();
  });

  it("returns an empty result without fetching when SEARCH finds nothing", async () => {
    const client = createMailClient(config);
    state.search.mockResolvedValue([]);
    const result = await client.listMessages(params({ subject: "冒烟" }));
    expect(result).toEqual({ messages: [], total: 0 });
    expect(state.fetch).not.toHaveBeenCalled();
    await client.close();
  });
});

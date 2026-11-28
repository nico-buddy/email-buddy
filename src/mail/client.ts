import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { ImapFlow } from "imapflow";
import nodemailer from "nodemailer";
import type {
  FetchMessageObject,
  ListResponse,
  MessageEnvelopeObject,
  MessageStructureObject,
  SearchObject,
} from "imapflow";
import { simpleParser } from "mailparser";

import type { ResolvedConfig } from "../config/config";
import { MailConnectionError, MailNotFoundError, UsageError } from "../errors";
import { mapConnectError, mapOperationError } from "./imap-errors";
import { mapSmtpError } from "./smtp-errors";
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
} from "./types";

export type { MailClient } from "./types";

const MAX_GREETING_TIMEOUT_MS = 15000;

interface ParsedAttachmentLike {
  filename?: string;
  contentType?: string;
  size?: number;
  contentId?: string;
  content?: Buffer | string;
}

export function createMailClient(config: ResolvedConfig): MailClient {
  const host = config.host;
  const timeoutMs = config.guard.requestTimeoutMs;

  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.tls,
    auth:
      config.auth.kind === "token"
        ? { user: config.auth.user, accessToken: config.auth.accessToken }
        : { user: config.auth.user, pass: config.auth.password },
    logger: false,
    tls: { rejectUnauthorized: config.rejectUnauthorized },
    connectionTimeout: timeoutMs,
    greetingTimeout: Math.min(timeoutMs, MAX_GREETING_TIMEOUT_MS),
    socketTimeout: timeoutMs,
  });

  const smtp = config.smtp;
  const transporter = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    auth:
      config.auth.kind === "token"
        ? {
            type: "OAuth2",
            user: config.auth.user,
            accessToken: config.auth.accessToken,
          }
        : { user: config.auth.user, pass: config.auth.password },
    connectionTimeout: timeoutMs,
    greetingTimeout: Math.min(timeoutMs, MAX_GREETING_TIMEOUT_MS),
    socketTimeout: timeoutMs,
    tls: { rejectUnauthorized: smtp.rejectUnauthorized },
  });

  let connected: Promise<void> | null = null;

  async function ensureConnected(): Promise<void> {
    if (!connected) {
      connected = client
        .connect()
        .catch((err: unknown) => {
          connected = null;
          client.close();
          throw mapConnectError(err, host, config.port);
        });
    }
    return connected;
  }

  async function withMailbox<T>(folder: string, run: () => Promise<T>): Promise<T> {
    await ensureConnected();
    const lock = await client.getMailboxLock(folder).catch((err: unknown) => {
      throw mapOperationError(err, host, `folder "${folder}"`);
    });
    try {
      return await run();
    } catch (err) {
      throw mapOperationError(err, host, `folder "${folder}"`);
    } finally {
      lock.release();
    }
  }

  return {
    async account(): Promise<AccountInfo> {
      await ensureConnected();
      let folderCount = 0;
      try {
        const list = await client.list();
        folderCount = list.filter((entry) => !entry.flags.has("\\Noselect")).length;
      } catch {
        folderCount = 0;
      }
      return {
        host: config.host,
        port: config.port,
        tls: config.tls,
        user: config.auth.user,
        authKind: config.auth.kind,
        folderCount,
        capabilities: [...client.capabilities.keys()],
      };
    },

    async folders(): Promise<MailFolder[]> {
      await ensureConnected();
      let responses: ListResponse[];
      try {
        responses = await client.list();
      } catch (err) {
        throw mapOperationError(err, host, "folder list");
      }
      return responses.map((entry) => ({
        path: entry.path,
        name: entry.name,
        delimiter: entry.delimiter ?? "",
        specialUse: entry.specialUse,
        subscribed: Boolean(entry.subscribed),
      }));
    },

    async listMessages(params: ListMessagesParams): Promise<ListMessagesResult> {
      const textFilters = textFiltersOf(params);
      const query = searchQueryOf(params);
      return withMailbox(params.folder, async () => {
        const found = await client.search(query, { uid: true });
        const uids = Array.isArray(found) ? found : [];
        if (uids.length === 0) {
          return { messages: [], total: 0 };
        }

        // IMAP search returns ascending UIDs (oldest first); list newest first.
        let ordered = [...uids].sort((a, b) => b - a);

        // Text criteria are matched locally, never by the server. Some IMAP
        // servers (imap.exmail.qq.com among them) silently ignore SEARCH keys
        // carrying strings -- SUBJECT, FROM, TO, HEADER, even with CHARSET UTF-8
        // -- and answer with ALL messages. Trusting that answer makes the CLI
        // report every message as a match. Fetch envelopes (cheap, no bodies)
        // for the date/flag-filtered candidates and filter them ourselves.
        if (textFilters.length > 0) {
          const matching: number[] = [];
          for await (const message of client.fetch(
            uids,
            { uid: true, envelope: true },
            { uid: true }
          )) {
            if (matchesTextFilters(message.envelope, textFilters)) {
              matching.push(message.uid);
            }
          }
          ordered = matching.sort((a, b) => b - a);
        }

        const total = ordered.length;
        const page = ordered.slice(params.startAt, params.startAt + params.limit);
        if (page.length === 0) {
          return { messages: [], total };
        }

        const byUid = new Map<number, MailSummary>();
        for await (const message of client.fetch(
          page,
          { uid: true, flags: true, envelope: true, bodyStructure: true, size: true },
          { uid: true }
        )) {
          byUid.set(message.uid, summaryOf(message));
        }

        const messages = page
          .map((uid) => byUid.get(uid))
          .filter((summary): summary is MailSummary => summary !== undefined);
        return { messages, total };
      });
    },

    async message(folder: string, uid: number, options: MessageOptions): Promise<MailMessage> {
      return withMailbox(folder, async () => {
        const raw = await client.fetchOne(
          uid,
          { uid: true, flags: true, envelope: true, bodyStructure: true, size: true, source: true },
          { uid: true }
        );
        if (!raw || !raw.source) {
          throw new MailNotFoundError(`Message uid ${uid} not found in folder "${folder}"`);
        }
        return parseSourceAsync(raw, folder, options);
      });
    },

    async attachments(folder: string, uid: number): Promise<MailAttachment[]> {
      return withMailbox(folder, async () => {
        const raw = await client.fetchOne(
          uid,
          { uid: true, bodyStructure: true },
          { uid: true }
        );
        if (!raw) {
          throw new MailNotFoundError(`Message uid ${uid} not found in folder "${folder}"`);
        }
        const found: MailAttachment[] = [];
        walkAttachments(raw.bodyStructure, found);
        return found;
      });
    },

    async downloadAttachment(
      folder: string,
      uid: number,
      index: number,
      destination: string
    ): Promise<DownloadedAttachment> {
      return withMailbox(folder, async () => {
        const raw = await client.fetchOne(uid, { uid: true, source: true }, { uid: true });
        if (!raw || !raw.source) {
          throw new MailNotFoundError(`Message uid ${uid} not found in folder "${folder}"`);
        }

        const parsed = await simpleParser(raw.source);
        const parsedAttachments = (parsed.attachments ?? []) as ParsedAttachmentLike[];
        if (index < 1 || index > parsedAttachments.length) {
          throw new MailNotFoundError(
            `Attachment ${index} does not exist on message uid ${uid}; ` +
              `it has ${parsedAttachments.length} attachment(s)`
          );
        }

        const attachment = parsedAttachments[index - 1];
        const content =
          typeof attachment.content === "string"
            ? Buffer.from(attachment.content, "utf8")
            : attachment.content ?? Buffer.alloc(0);
        const maxBytes = config.guard.maxAttachmentBytes;
        if (content.byteLength > maxBytes) {
          throw new MailConnectionError(
            `attachment is ${content.byteLength} bytes, above the ${maxBytes} byte limit ` +
              "(raise guard.maxAttachmentBytes to allow it)",
            host
          );
        }

        await mkdir(path.dirname(destination), { recursive: true });
        await writeFile(destination, content);

        return {
          path: destination,
          bytes: content.byteLength,
          filename: attachment.filename ?? `attachment-${index}`,
          contentType: attachment.contentType ?? "application/octet-stream",
        };
      });
    },

    async sendMail(params: SendMailParams): Promise<SentMessage> {
      try {
        const info = await transporter.sendMail({
          from: params.from ?? smtp.from ?? config.auth.user,
          to: params.to,
          cc: params.cc,
          bcc: params.bcc,
          subject: params.subject,
          text: params.text,
          html: params.html,
          attachments: params.attachments?.map((attachment) => ({
            filename: attachment.filename,
            content: attachment.content,
            contentType: attachment.contentType,
          })),
        });
        return {
          messageId: typeof info.messageId === "string" ? info.messageId : "",
          accepted: addressStrings(info.accepted),
          rejected: addressStrings(info.rejected),
          response: typeof info.response === "string" ? info.response : "",
        };
      } catch (err) {
        throw mapSmtpError(err, smtp.host, smtp.port);
      }
    },

    async close(): Promise<void> {
      transporter.close();
      if (!connected) {
        client.close();
        return;
      }
      try {
        await connected;
        await client.logout();
      } catch {
        client.close();
      } finally {
        connected = null;
      }
    },
  };
}

function addressStrings(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((entry) =>
      typeof entry === "string"
        ? entry
        : String(
            (entry && typeof entry === "object" && (entry as { address?: string }).address) || entry
          )
    );
  }
  return typeof value === "string" && value ? [value] : [];
}

function toIso(value: string | Date | undefined): string {
  if (value === undefined) return "";
  return value instanceof Date ? value.toISOString() : value;
}

/**
 * Only date and flag criteria go to IMAP SEARCH. Text criteria are applied in
 * listMessages() after fetching envelopes -- see the note there.
 */
function searchQueryOf(params: ListMessagesParams): SearchObject {
  const query: SearchObject = {};

  if (params.since !== undefined) query.since = isoDayToDate(params.since, "--since");
  if (params.before !== undefined) query.before = isoDayToDate(params.before, "--before");
  if (params.seen !== undefined) query.seen = params.seen;
  if (params.flagged !== undefined) query.flagged = params.flagged;

  return query;
}

type TextField = "from" | "to" | "subject";
interface TextFilter {
  field: TextField;
  needle: string;
}

function textFiltersOf(params: ListMessagesParams): TextFilter[] {
  const filters: TextFilter[] = [];
  for (const field of ["from", "to", "subject"] as const) {
    const value = params[field];
    if (value !== undefined && value.trim() !== "") {
      filters.push({ field, needle: value.trim().toLowerCase() });
    }
  }
  return filters;
}

function matchesTextFilters(
  envelope: MessageEnvelopeObject | undefined,
  filters: TextFilter[]
): boolean {
  const env = envelope ?? {};
  const haystack: Record<TextField, string> = {
    subject: (env.subject ?? "").toLowerCase(),
    // Include both the display name and the bare address so --from matches
    // either "张三" or "zhangsan@example.com".
    from: `${formatAddresses(env.from)} ${firstAddress(env.from)}`.toLowerCase(),
    to: formatAddresses(env.to).toLowerCase(),
  };
  return filters.every((filter) => haystack[filter.field].includes(filter.needle));
}

function isoDayToDate(value: string, flag: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new UsageError(`${flag} must be an ISO date in YYYY-MM-DD format (got "${value}")`);
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) {
    throw new UsageError(`${flag} is not a valid date (got "${value}")`);
  }
  return date;
}

function summaryOf(message: FetchMessageObject): MailSummary {
  const envelope = message.envelope ?? {};
  const attachments: MailAttachment[] = [];
  walkAttachments(message.bodyStructure, attachments);

  const date = envelope.date ?? message.internalDate;
  return {
    uid: message.uid,
    subject: envelope.subject ?? "",
    from: formatAddresses(envelope.from),
    fromAddress: firstAddress(envelope.from),
    to: formatAddresses(envelope.to),
    date: toIso(date),
    seen: message.flags?.has("\\Seen") ?? false,
    flagged: message.flags?.has("\\Flagged") ?? false,
    attachmentCount: attachments.length,
    sizeBytes: message.size ?? null,
  };
}

/** mailparser is async; keep the sync signature boundary inside one promise. */
function parseSourceAsync(
  message: FetchMessageObject,
  folder: string,
  options: MessageOptions
): Promise<MailMessage> {
  return (async () => {
    const parsed = await simpleParser(message.source as Buffer);
    const parsedAttachments = (parsed.attachments ?? []) as ParsedAttachmentLike[];

    const attachments: MailAttachment[] = parsedAttachments.map((attachment, position) => ({
      index: position + 1,
      filename: attachment.filename ?? `attachment-${position + 1}`,
      contentType: attachment.contentType ?? "application/octet-stream",
      sizeBytes: attachment.size ?? null,
      contentId: attachment.contentId ?? "",
    }));

    const text = parsed.text ?? "";
    const limit = Math.max(0, options.bodyLimit);
    const truncated = text.length > limit;
    const html = parsed.html;

    const envelopeDate = parsed.date ?? message.internalDate;

    return {
      uid: message.uid,
      folder,
      subject: parsed.subject ?? message.envelope?.subject ?? "",
      from: parsed.from ? formatMailparserAddresses(parsed.from.value) : formatAddresses(message.envelope?.from),
      to: parsed.to
        ? addressGroupText(parsed.to)
        : formatAddresses(message.envelope?.to),
      cc: parsed.cc ? addressGroupText(parsed.cc) : "",
      date: toIso(envelopeDate),
      messageId: parsed.messageId ?? message.envelope?.messageId ?? "",
      seen: message.flags?.has("\\Seen") ?? false,
      textBody: truncated ? `${text.slice(0, limit)}\n[truncated at ${limit} characters]` : text,
      htmlBody: options.includeHtml ? (typeof html === "string" ? html : null) : null,
      truncated,
      attachments,
      sizeBytes: message.size ?? null,
    };
  })();
}

function walkAttachments(node: MessageStructureObject | undefined, into: MailAttachment[]): void {
  if (!node) return;

  const filename = node.dispositionParameters?.filename ?? node.parameters?.name;
  const isAttachment =
    node.disposition === "attachment" || (node.disposition === undefined && filename !== undefined && !node.type.startsWith("multipart/"));

  if (isAttachment) {
    into.push({
      index: into.length + 1,
      filename: filename ?? `part-${node.part ?? "unknown"}`,
      contentType: node.type,
      sizeBytes: node.size ?? null,
      contentId: node.id ?? "",
    });
    return;
  }

  for (const child of node.childNodes ?? []) {
    walkAttachments(child, into);
  }
}

function formatAddresses(addresses: MessageEnvelopeObject["from"] | undefined): string {
  if (!addresses || addresses.length === 0) return "";
  return addresses
    .map((address) =>
      address.name ? `${address.name} <${address.address ?? ""}>` : address.address ?? ""
    )
    .filter(Boolean)
    .join(", ");
}

function firstAddress(addresses: MessageEnvelopeObject["from"] | undefined): string {
  return addresses?.find((address) => address.address)?.address ?? "";
}

function formatMailparserAddresses(
  addresses: Array<{ name?: string; address?: string }>
): string {
  return addresses
    .map((address) =>
      address.name ? `${address.name} <${address.address ?? ""}>` : address.address ?? ""
    )
    .filter(Boolean)
    .join(", ");
}

interface AddressGroupLike {
  value: Array<{ name?: string; address?: string }>;
}

function addressGroupText(value: unknown): string {
  if (Array.isArray(value)) {
    return formatMailparserAddresses(value as AddressGroupLike["value"]);
  }
  if (value && typeof value === "object" && Array.isArray((value as AddressGroupLike).value)) {
    return formatMailparserAddresses((value as AddressGroupLike).value);
  }
  return "";
}

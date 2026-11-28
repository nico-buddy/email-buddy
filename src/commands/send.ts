import { readFile } from "node:fs/promises";
import path from "node:path";

import { describeError, UsageError } from "../errors";
import type { SendAttachment } from "../mail/types";
import type { CommandContext, CommandResult } from "./types";

export interface SendCommandOptions {
  from?: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body?: string;
  bodyFile?: string;
  htmlBody?: string;
  htmlFile?: string;
  attachments: string[];
  cwd: string;
  confirmed: boolean;
  dryRun: boolean;
}

interface PreparedAttachment {
  mail: SendAttachment;
  filename: string;
  bytes: number;
}

export async function runSendCommand(
  ctx: CommandContext,
  options: SendCommandOptions
): Promise<CommandResult> {
  if (!options.confirmed && !options.dryRun) {
    throw new UsageError(
      "Refusing to send without --yes. Use --dry-run to preview the message first."
    );
  }

  const to = parseAddresses(options.to, "--to");
  const cc = parseAddresses(options.cc, "--cc");
  const bcc = parseAddresses(options.bcc, "--bcc");
  if (to.length === 0) {
    throw new UsageError("--to is required and must contain at least one email address");
  }
  const subject = options.subject.trim();
  if (!subject) {
    throw new UsageError("--subject is required and must not be empty");
  }

  const guard = ctx.config.guard;
  const recipients = to.length + cc.length + bcc.length;
  if (recipients > guard.maxRecipients) {
    throw new UsageError(
      `${recipients} recipients exceed guard.maxRecipients (${guard.maxRecipients})`
    );
  }

  const text = await readBody(options.body, options.bodyFile, "--body", "--body-file", options.cwd);
  const html = await readBody(
    options.htmlBody,
    options.htmlFile,
    "--html-body",
    "--html-file",
    options.cwd
  );
  if (text === undefined && html === undefined) {
    throw new UsageError("Provide a body with --body/--body-file or --html-body/--html-file");
  }
  if ((text?.length ?? 0) + (html?.length ?? 0) > guard.maxBodyChars) {
    throw new UsageError(
      `Body exceeds guard.maxBodyChars (${guard.maxBodyChars}); shorten it or raise the limit`
    );
  }

  const prepared = await readAttachments(options.attachments, options.cwd, guard.maxAttachmentBytes);
  const from = options.from?.trim() || ctx.config.smtp.from || ctx.config.auth.user;

  const details = {
    from,
    to,
    cc,
    bcc,
    subject,
    bodyChars: text?.length ?? 0,
    htmlChars: html?.length ?? 0,
    attachments: prepared.map(({ filename, bytes }) => ({ filename, bytes })),
    dryRun: options.dryRun,
    sent: !options.dryRun,
  };

  if (options.dryRun) {
    return {
      data: { ...details, messageId: "", accepted: [], rejected: [], response: "" },
      detail: detailRows(details, ""),
    };
  }

  const sent = await ctx.mail.sendMail({
    from,
    to,
    cc,
    bcc,
    subject,
    text,
    html,
    attachments: prepared.map((attachment) => attachment.mail),
  });

  return {
    data: {
      ...details,
      messageId: sent.messageId,
      accepted: sent.accepted,
      rejected: sent.rejected,
      response: sent.response,
    },
    detail: detailRows(details, sent.messageId),
    warnings: sent.rejected.length > 0 ? [`Rejected recipients: ${sent.rejected.join(", ")}`] : undefined,
  };
}

function detailRows(
  details: {
    from: string;
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    bodyChars: number;
    htmlChars: number;
    attachments: Array<{ filename: string; bytes: number }>;
    dryRun: boolean;
    sent: boolean;
  },
  messageId: string
): Array<{ label: string; value: string }> {
  return [
    { label: "Mode", value: details.dryRun ? "dry run (not sent)" : "sent" },
    { label: "From", value: details.from },
    { label: "To", value: details.to.join(", ") },
    { label: "Cc", value: details.cc.join(", ") },
    { label: "Bcc", value: details.bcc.join(", ") },
    { label: "Subject", value: details.subject },
    { label: "Text chars", value: String(details.bodyChars) },
    { label: "HTML chars", value: String(details.htmlChars) },
    {
      label: "Attachments",
      value:
        details.attachments
          .map((attachment) => `${attachment.filename} (${attachment.bytes} bytes)`)
          .join(", ") || "-",
    },
    { label: "Message-ID", value: messageId || "-" },
  ];
}

async function readBody(
  inline: string | undefined,
  file: string | undefined,
  inlineFlag: string,
  fileFlag: string,
  cwd: string
): Promise<string | undefined> {
  if (inline !== undefined && file !== undefined) {
    throw new UsageError(`Use either ${inlineFlag} or ${fileFlag}, not both`);
  }
  if (inline !== undefined) return inline;
  if (file === undefined) return undefined;

  const absolute = path.resolve(cwd, file);
  try {
    return await readFile(absolute, "utf8");
  } catch (err) {
    throw new UsageError(`Cannot read ${fileFlag} "${file}": ${describeError(err)}`);
  }
}

function parseAddresses(values: string[], flag: string): string[] {
  const addresses: string[] = [];
  for (const value of values) {
    for (const part of value.split(/[;,]/)) {
      const address = part.trim();
      if (!address) continue;
      if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address)) {
        throw new UsageError(`Invalid email address for ${flag}: "${address}"`);
      }
      if (!addresses.includes(address)) addresses.push(address);
    }
  }
  return addresses;
}

async function readAttachments(
  paths: string[],
  cwd: string,
  maxBytes: number
): Promise<PreparedAttachment[]> {
  const prepared: PreparedAttachment[] = [];
  let total = 0;

  for (const raw of paths) {
    const absolute = path.resolve(cwd, raw);
    let content: Buffer;
    try {
      content = await readFile(absolute);
    } catch (err) {
      throw new UsageError(`Cannot read attachment "${raw}": ${describeError(err)}`);
    }
    total += content.byteLength;
    if (total > maxBytes) {
      throw new UsageError(
        `Attachments total ${total} bytes, above guard.maxAttachmentBytes (${maxBytes})`
      );
    }
    prepared.push({
      mail: { filename: path.basename(raw), content },
      filename: path.basename(raw),
      bytes: content.byteLength,
    });
  }

  return prepared;
}

import type { CommandContext, CommandResult } from "./types";

export interface MessageCommandOptions {
  folder: string;
  uid: number;
  bodyLimit: number;
  html: boolean;
}

export async function runMessageCommand(
  ctx: CommandContext,
  options: MessageCommandOptions
): Promise<CommandResult> {
  const message = await ctx.mail.message(options.folder, options.uid, {
    bodyLimit: options.bodyLimit,
    includeHtml: options.html,
  });

  const sizeText =
    message.sizeBytes === null
      ? ""
      : `${message.sizeBytes} bytes`;

  return {
    data: { message },
    detail: [
      { label: "UID", value: String(message.uid) },
      { label: "Folder", value: message.folder },
      { label: "Date", value: message.date },
      { label: "From", value: message.from },
      { label: "To", value: message.to },
      { label: "Cc", value: message.cc },
      { label: "Subject", value: message.subject },
      { label: "Message-ID", value: message.messageId },
      { label: "Attachments", value: String(message.attachments.length) },
      { label: "Size", value: sizeText },
      { label: "Seen", value: message.seen ? "yes" : "no" },
      ...(message.truncated ? [{ label: "Note", value: "body was truncated (see --body-limit)" }] : []),
      ...(options.html
        ? [{ label: "HTML", value: message.htmlBody ?? "(no HTML part)" }]
        : [{ label: "Body", value: message.textBody || "(empty)" }]),
    ],
  };
}

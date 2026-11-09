import { MailNotFoundError } from "../errors";
import type { CommandContext, CommandResult } from "./types";

export interface AttachmentsCommandOptions {
  folder: string;
  uid: number;
}

export async function runAttachmentsCommand(
  ctx: CommandContext,
  options: AttachmentsCommandOptions
): Promise<CommandResult> {
  const attachments = await ctx.mail.attachments(options.folder, options.uid);

  return {
    data: {
      folder: options.folder,
      uid: options.uid,
      count: attachments.length,
      attachments,
    },
    table: {
      columns: [
        { name: "INDEX", numeric: true },
        { name: "FILENAME" },
        { name: "TYPE" },
        { name: "SIZE", numeric: true },
      ],
      rows: attachments.map((attachment) => ({
        INDEX: String(attachment.index),
        FILENAME: attachment.filename,
        TYPE: attachment.contentType,
        SIZE: attachment.sizeBytes === null ? "" : String(attachment.sizeBytes),
      })),
    },
    warnings:
      attachments.length === 0
        ? [`message uid ${options.uid} has no attachments`]
        : undefined,
  };
}

/** Resolve the 1-based attachment index to a filename, validating the range. */
export function attachmentFilenameOrThrow(
  attachments: Array<{ index: number; filename: string }>,
  index: number,
  folder: string,
  uid: number
): string {
  const found = attachments.find((attachment) => attachment.index === index);
  if (!found) {
    throw new MailNotFoundError(
      `Attachment ${index} does not exist on message uid ${uid} in folder "${folder}"; ` +
        `it has ${attachments.length} attachment(s)`
    );
  }
  // Attachment names are untrusted: never let them escape the download directory.
  return found.filename.replace(/[/\\]/g, "_");
}

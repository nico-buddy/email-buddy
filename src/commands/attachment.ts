import { existsSync } from "node:fs";
import path from "node:path";

import { UsageError } from "../errors";
import { attachmentFilenameOrThrow } from "./attachments";
import type { CommandContext, CommandResult } from "./types";

export interface AttachmentCommandOptions {
  folder: string;
  uid: number;
  index: number;
  out: string | undefined;
  force: boolean;
  cwd: string;
}

export async function runAttachmentCommand(
  ctx: CommandContext,
  options: AttachmentCommandOptions
): Promise<CommandResult> {
  if (options.out === undefined) {
    throw new UsageError(
      "Missing --out. Pass a file path, or a directory ending in / to use the attachment name."
    );
  }

  const attachments = await ctx.mail.attachments(options.folder, options.uid);
  const filename = attachmentFilenameOrThrow(
    attachments,
    options.index,
    options.folder,
    options.uid
  );

  const isDirectory = /[\\/]$/.test(options.out);
  const destination = isDirectory
    ? path.resolve(options.cwd, options.out, filename)
    : path.resolve(options.cwd, options.out);

  if (existsSync(destination) && !options.force) {
    throw new UsageError(`File already exists: ${destination} (use --force to overwrite)`);
  }

  const downloaded = await ctx.mail.downloadAttachment(
    options.folder,
    options.uid,
    options.index,
    destination
  );

  return {
    data: {
      folder: options.folder,
      uid: options.uid,
      index: options.index,
      filename: downloaded.filename,
      contentType: downloaded.contentType,
      bytes: downloaded.bytes,
      path: downloaded.path,
    },
    detail: [
      { label: "UID", value: String(options.uid) },
      { label: "Attachment", value: String(options.index) },
      { label: "Filename", value: downloaded.filename },
      { label: "Type", value: downloaded.contentType },
      { label: "Bytes", value: String(downloaded.bytes) },
      { label: "Saved to", value: downloaded.path },
    ],
  };
}

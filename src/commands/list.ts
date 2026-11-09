import type { CommandContext, CommandResult } from "./types";

export interface ListOptions {
  folder: string;
  from?: string;
  to?: string;
  subject?: string;
  since?: string;
  before?: string;
  seen?: boolean;
  flagged?: boolean;
  limit: number;
  startAt: number;
}

export async function runListCommand(
  ctx: CommandContext,
  options: ListOptions
): Promise<CommandResult> {
  const result = await ctx.mail.listMessages({
    folder: options.folder,
    from: options.from,
    to: options.to,
    subject: options.subject,
    since: options.since,
    before: options.before,
    seen: options.seen,
    flagged: options.flagged,
    limit: options.limit,
    startAt: options.startAt,
  });

  const warnings: string[] = [];
  if (result.total > options.startAt + result.messages.length) {
    warnings.push(
      `showing ${result.messages.length} of ${result.total} messages; ` +
        `use --start ${options.startAt + result.messages.length} to page`
    );
  }

  return {
    data: {
      folder: options.folder,
      criteria: criteriaOf(options),
      startAt: options.startAt,
      limit: options.limit,
      total: result.total,
      count: result.messages.length,
      messages: result.messages,
    },
    table: {
      columns: [
        { name: "UID", numeric: true },
        { name: "DATE" },
        { name: "FROM" },
        { name: "SUBJECT" },
        { name: "ATT", numeric: true },
      ],
      rows: result.messages.map((message) => ({
        UID: message.uid,
        DATE: message.date.slice(0, 10),
        FROM: message.from,
        SUBJECT: message.subject,
        ATT: message.attachmentCount > 0 ? String(message.attachmentCount) : "",
      })),
    },
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}

function criteriaOf(options: ListOptions): Record<string, unknown> {
  const criteria: Record<string, unknown> = {};
  if (options.from !== undefined) criteria.from = options.from;
  if (options.to !== undefined) criteria.to = options.to;
  if (options.subject !== undefined) criteria.subject = options.subject;
  if (options.since !== undefined) criteria.since = options.since;
  if (options.before !== undefined) criteria.before = options.before;
  if (options.seen === false) criteria.unseen = true;
  if (options.seen === true) criteria.seen = true;
  if (options.flagged !== undefined) criteria.flagged = options.flagged;
  return criteria;
}

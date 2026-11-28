export interface MailFolder {
  path: string;
  name: string;
  delimiter: string;
  specialUse?: string;
  subscribed: boolean;
}

export interface MailSummary {
  uid: number;
  subject: string;
  from: string;
  fromAddress: string;
  to: string;
  /** ISO 8601 date of the message Date header, or internal date. */
  date: string;
  seen: boolean;
  flagged: boolean;
  attachmentCount: number;
  sizeBytes: number | null;
}

export interface MailAttachment {
  /** 1-based position among the message's attachments. */
  index: number;
  filename: string;
  contentType: string;
  sizeBytes: number | null;
  contentId: string;
}

export interface MailMessage {
  uid: number;
  folder: string;
  subject: string;
  from: string;
  to: string;
  cc: string;
  date: string;
  messageId: string;
  seen: boolean;
  textBody: string;
  /** Present when requested; null when the message has no HTML part. */
  htmlBody: string | null;
  truncated: boolean;
  attachments: MailAttachment[];
  sizeBytes: number | null;
}

export interface ListMessagesParams {
  folder: string;
  from?: string;
  to?: string;
  subject?: string;
  /** ISO date (YYYY-MM-DD); internal date on or after this day. */
  since?: string;
  /** ISO date (YYYY-MM-DD); internal date before this day. */
  before?: string;
  /** true = seen only, false = unseen only. */
  seen?: boolean;
  flagged?: boolean;
  limit: number;
  startAt: number;
}

export interface ListMessagesResult {
  messages: MailSummary[];
  total: number;
}

export interface MessageOptions {
  /** Max characters of body text returned; content is truncated beyond it. */
  bodyLimit: number;
  includeHtml: boolean;
}

export interface AccountInfo {
  host: string;
  port: number;
  tls: boolean;
  user: string;
  authKind: string;
  folderCount: number;
  capabilities: string[];
}

export interface DownloadedAttachment {
  path: string;
  bytes: number;
  filename: string;
  contentType: string;
}

export interface SendAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

export interface SendMailParams {
  from?: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text?: string;
  html?: string;
  attachments?: SendAttachment[];
}

export interface SentMessage {
  messageId: string;
  accepted: string[];
  rejected: string[];
  response: string;
}

export interface MailClient {
  account(): Promise<AccountInfo>;
  folders(): Promise<MailFolder[]>;
  listMessages(params: ListMessagesParams): Promise<ListMessagesResult>;
  message(folder: string, uid: number, options: MessageOptions): Promise<MailMessage>;
  attachments(folder: string, uid: number): Promise<MailAttachment[]>;
  downloadAttachment(
    folder: string,
    uid: number,
    index: number,
    destination: string
  ): Promise<DownloadedAttachment>;
  sendMail(params: SendMailParams): Promise<SentMessage>;
  close(): Promise<void>;
}

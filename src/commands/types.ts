import type { ResolvedConfig } from "../config/config";
import type { MailClient } from "../mail/client";
import type { DetailRow, TableData } from "../output/format";

export interface CommandContext {
  config: ResolvedConfig;
  mail: MailClient;
}

export interface CommandResult {
  data: unknown;
  table?: TableData;
  detail?: DetailRow[];
  warnings?: string[];
  exitCode?: number;
}

import type { OutputFormat } from "../config/config";

export interface SuccessEnvelope {
  ok: true;
  command: string;
  host: string;
  data: unknown;
  warnings?: string[];
  durationMs: number;
}

export interface ErrorEnvelope {
  ok: false;
  command: string;
  code: string;
  reason: string;
  durationMs: number;
}

export type ResolvedFormat = Exclude<OutputFormat, "auto">;

export function resolveFormat(requested: OutputFormat, stdoutIsTTY: boolean): ResolvedFormat {
  if (requested === "auto") return stdoutIsTTY ? "table" : "json";
  return requested;
}

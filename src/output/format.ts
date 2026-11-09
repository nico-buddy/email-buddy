import stringWidth from "string-width";
import type { ResolvedFormat, SuccessEnvelope } from "./envelope";

export interface ColumnMeta {
  name: string;
  numeric?: boolean;
}

export interface TableData {
  columns: ColumnMeta[];
  rows: Record<string, unknown>[];
}

export interface DetailRow {
  label: string;
  value: string;
}

export interface RenderInput {
  envelope: SuccessEnvelope;
  format: ResolvedFormat;
  table?: TableData;
  detail?: DetailRow[];
  maxColWidth: number;
}

export function renderOutput(input: RenderInput): string {
  switch (input.format) {
    case "json":
      return JSON.stringify(input.envelope, null, 2);
    case "csv":
      return input.table ? renderDelimited(input.table, ",") : renderFallback(input);
    case "tsv":
      return input.table ? renderDelimited(input.table, "\t") : renderFallback(input);
    case "table":
      if (input.table) return renderTable(input.table, input.maxColWidth);
      if (input.detail) return renderDetail(input.detail);
      return renderFallback(input);
  }
}

function renderFallback(input: RenderInput): string {
  return JSON.stringify(input.envelope.data, null, 2);
}

function renderTable(table: TableData, maxColWidth: number): string {
  const headers = table.columns.map((column) => column.name);
  const body = table.rows.map((row) =>
    table.columns.map((column) => tableCell(row[column.name]))
  );

  const widths = table.columns.map((column, index) => {
    const contentWidth = Math.max(
      displayWidth(headers[index]),
      ...body.map((row) => displayWidth(row[index]))
    );
    return Math.max(1, Math.min(contentWidth, maxColWidth));
  });
  const numeric = table.columns.map((column) => Boolean(column.numeric));

  const lines: string[] = [];
  lines.push(formatRow(headers, widths, numeric.map(() => false)));
  lines.push(widths.map((width) => "-".repeat(width)).join("  "));

  if (body.length === 0) {
    lines.push("(no rows)");
    return lines.join("\n");
  }

  for (const row of body) {
    lines.push(formatRow(row, widths, numeric));
  }

  return lines.join("\n");
}

function renderDetail(rows: DetailRow[]): string {
  const width = Math.max(0, ...rows.map((row) => displayWidth(row.label)));
  const lines: string[] = [];

  for (const row of rows) {
    const raw: unknown = row.value;
    const value = raw === undefined || raw === null || raw === "" ? "-" : String(raw);
    const parts = value.split(/\r?\n/);
    lines.push(`${pad(row.label, width, false)}  ${parts[0]}`);
    for (const part of parts.slice(1)) {
      lines.push(`${" ".repeat(width)}  ${part}`);
    }
  }

  return lines.join("\n");
}

function renderDelimited(table: TableData, delimiter: "," | "\t"): string {
  const escape = delimiter === "," ? csvCell : tsvCell;
  const lines: string[] = [table.columns.map((column) => escape(column.name)).join(delimiter)];

  for (const row of table.rows) {
    lines.push(
      table.columns.map((column) => escape(machineCell(row[column.name]))).join(delimiter)
    );
  }

  return lines.join("\n");
}

function formatRow(cells: string[], widths: number[], numeric: boolean[]): string {
  return cells
    .map((cell, index) => pad(fit(cell, widths[index], numeric[index]), widths[index], numeric[index]))
    .join("  ")
    .replace(/\s+$/, "");
}

function tableCell(value: unknown): string {
  return machineCell(value)
    .replace(/\r\n/g, "\\n")
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
}

function machineCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value) ?? "";
  return String(value);
}

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function tsvCell(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\t/g, "\\t")
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
}

function displayWidth(text: string): number {
  return stringWidth(text);
}

function fit(text: string, width: number, rightAlign: boolean): string {
  if (displayWidth(text) <= width) return text;

  const target = Math.max(0, width - 1);
  const chars = Array.from(text);

  if (rightAlign) {
    let result = "";
    let used = 0;
    for (let index = chars.length - 1; index >= 0; index--) {
      const charWidth = displayWidth(chars[index]);
      if (used + charWidth > target) break;
      result = chars[index] + result;
      used += charWidth;
    }
    return `…${result}`;
  }

  let result = "";
  let used = 0;
  for (const char of chars) {
    const charWidth = displayWidth(char);
    if (used + charWidth > target) break;
    result += char;
    used += charWidth;
  }
  return `${result}…`;
}

function pad(text: string, width: number, rightAlign: boolean): string {
  const padding = Math.max(0, width - displayWidth(text));
  return rightAlign ? " ".repeat(padding) + text : text + " ".repeat(padding);
}

import type { SuccessEnvelope } from "../../src/output/envelope";
import { renderOutput } from "../../src/output/format";

function envelope(data: unknown): SuccessEnvelope {
  return { ok: true, command: "list", host: "imap.example.com", data, durationMs: 5 };
}

describe("renderOutput", () => {
  it("renders json from the envelope", () => {
    const text = renderOutput({
      envelope: envelope({ count: 1 }),
      format: "json",
      maxColWidth: 60,
    });
    const parsed = JSON.parse(text);
    expect(parsed.ok).toBe(true);
    expect(parsed.host).toBe("imap.example.com");
    expect(parsed.data.count).toBe(1);
  });

  it("renders an aligned table with a separator row", () => {
    const text = renderOutput({
      envelope: envelope([]),
      format: "table",
      maxColWidth: 60,
      table: {
        columns: [{ name: "UID", numeric: true }, { name: "SUBJECT" }],
        rows: [
          { UID: "12", SUBJECT: "hello" },
          { UID: "7", SUBJECT: "second message" },
        ],
      },
    });

    const lines = text.split("\n");
    expect(lines[0]).toBe("UID  SUBJECT");
    expect(lines[1]).toBe("---  --------------");
    expect(lines[2]).toBe(" 12  hello");
    expect(lines[3]).toBe("  7  second message");
  });

  it("marks an empty table", () => {
    const text = renderOutput({
      envelope: envelope([]),
      format: "table",
      maxColWidth: 60,
      table: { columns: [{ name: "UID" }], rows: [] },
    });
    expect(text).toContain("(no rows)");
  });

  it("truncates long cells with an ellipsis", () => {
    const text = renderOutput({
      envelope: envelope([]),
      format: "table",
      maxColWidth: 10,
      table: {
        columns: [{ name: "SUBJECT" }],
        rows: [{ SUBJECT: "this subject is much longer than ten characters" }],
      },
    });
    expect(text).toContain("…");
  });

  it("escapes csv cells", () => {
    const text = renderOutput({
      envelope: envelope([]),
      format: "csv",
      maxColWidth: 60,
      table: {
        columns: [{ name: "SUBJECT" }, { name: "FROM" }],
        rows: [{ SUBJECT: 'Quarterly "Q3", final', FROM: "a@b.c" }],
      },
    });
    expect(text).toBe('SUBJECT,FROM\n"Quarterly ""Q3"", final",a@b.c');
  });

  it("escapes tsv cells", () => {
    const text = renderOutput({
      envelope: envelope([]),
      format: "tsv",
      maxColWidth: 60,
      table: {
        columns: [{ name: "SUBJECT" }],
        rows: [{ SUBJECT: "line1\tline2" }],
      },
    });
    expect(text).toBe("SUBJECT\nline1\\tline2");
  });

  it("renders detail rows and keeps multiline values aligned", () => {
    const text = renderOutput({
      envelope: envelope({}),
      format: "table",
      maxColWidth: 60,
      detail: [
        { label: "Subject", value: "Report" },
        { label: "Body", value: "line one\nline two" },
      ],
    });

    const lines = text.split("\n");
    expect(lines[0]).toBe("Subject  Report");
    expect(lines[1]).toBe("Body     line one");
    expect(lines[2]).toBe("         line two");
  });

  it("falls back to pretty json when no table or detail is given", () => {
    const text = renderOutput({
      envelope: envelope({ fallback: true }),
      format: "csv",
      maxColWidth: 60,
    });
    expect(JSON.parse(text)).toEqual({ fallback: true });
  });
});

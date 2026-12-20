import { DOC_META, type DocType, type ExtractedField } from "./docParsers";
import type { LineResult, TableResult } from "./ocrClient";
import { escapeMarkdownCell, toMarkdownTable } from "./table";

export interface ExportJsonInput {
  file: string | null;
  page: number;
  pageCount: number;
  documentType: DocType;
  fields: ExtractedField[];
  tables: TableResult[];
  lines: LineResult[];
}

export interface ExportJsonPayload {
  file: string | null;
  page: number;
  pageCount: number;
  documentType: DocType;
  fields: Record<string, { nepali: string; english: string }>;
  tables: Array<{
    box: TableResult["box"];
    rows: number;
    cols: number;
    grid: string[][];
    cells: Array<{
      row: number;
      col: number;
      rowSpan: number;
      colSpan: number;
      text: string;
    }>;
    markdown: string;
  }>;
  lines: Array<{
    text: string;
    confidence: number;
    box: LineResult["box"];
    isTableCell: boolean;
    review?: true;
  }>;
}

/** Formats extracted fields, detected tables, and raw OCR lines into clean GitHub-Flavored Markdown. */
export function buildMarkdown(
  docName: string,
  pageNum: number,
  docType: DocType,
  fields: ExtractedField[],
  lines: LineResult[],
  tables: TableResult[] = []
): string {
  const filled = fields.filter((f) => f.english.trim() || f.nepali.trim());
  const tableRows = filled
    .map((f) => {
      const label = escapeMarkdownCell(f.label);
      const nepali = escapeMarkdownCell(f.nepali) || "—";
      const english = escapeMarkdownCell(f.english) || "—";
      return `| ${label} | ${nepali} | ${english} |`;
    })
    .join("\n");
  const rawLines = lines
    .filter((l) => !l.isTableCell)
    .map((l) => `- ${l.text}${l.review ? " _(review)_" : ""}`)
    .join("\n");

  const sections: string[] = [
    `# ${DOC_META[docType].title} — ${docName} (Page ${pageNum})`,
    "",
    "| Field | Nepali | English |",
    "| :--- | :--- | :--- |",
    tableRows || "| — | — | — |",
  ];

  const renderedTables = tables
    .map((t) => (t.markdown && t.markdown.trim() ? t.markdown.trim() : toMarkdownTable(t.grid)))
    .filter(Boolean);
  if (renderedTables.length > 0) {
    sections.push("", "## Detected Tables", "", renderedTables.join("\n\n"));
  }

  sections.push("", "## Raw OCR Lines", rawLines || "_No text detected._");
  return sections.join("\n");
}

/** Builds the structured JSON export payload for an OCR page. */
export function buildExportPayload(input: ExportJsonInput): ExportJsonPayload {
  return {
    file: input.file,
    page: input.page,
    pageCount: input.pageCount,
    documentType: input.documentType,
    fields: Object.fromEntries(
      input.fields.map((f) => [f.key, { nepali: f.nepali, english: f.english }])
    ),
    tables: input.tables.map((t) => ({
      box: t.box,
      rows: t.rows,
      cols: t.cols,
      grid: t.grid,
      cells: t.cells.map((c) => ({
        row: c.row,
        col: c.col,
        rowSpan: c.rowSpan,
        colSpan: c.colSpan,
        text: c.text,
      })),
      markdown: t.markdown,
    })),
    lines: input.lines.map((l) => ({
      text: l.text,
      confidence: +l.confidence.toFixed(3),
      box: l.box,
      isTableCell: Boolean(l.isTableCell),
      ...(l.review ? { review: true as const } : {}),
    })),
  };
}

/** Serializes an OCR page export payload as pretty-printed JSON. */
export function buildExportJson(input: ExportJsonInput): string {
  return JSON.stringify(buildExportPayload(input), null, 2);
}

/** Backwards-compatible alias for buildExportJson. */
export const buildJsonExport = buildExportJson;

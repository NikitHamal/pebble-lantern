import { DOC_META, type DocType, type ExtractedField } from "./docParsers";
import type { LineResult, TableResult } from "./ocrClient";
import { escapeMarkdownCell, stripMarkdownTables, toMarkdownTable } from "./table";

export interface ExportJsonInput {
  file: string | null;
  page: number;
  pageCount: number;
  documentType: DocType;
  fields: ExtractedField[];
  tables: TableResult[];
  lines: LineResult[];
  translationProvider?: string;
  translatedText?: string;
}

export interface ExportJsonPayload {
  file: string | null;
  page: number;
  pageCount: number;
  documentType: DocType;
  translationProvider?: string;
  fields: Record<string, { nepali: string; english: string }>;
  translatedText?: string;
  tables: Array<{
    box: TableResult["box"];
    rows: number;
    cols: number;
    grid: string[][];
    englishGrid?: string[][];
    cells: Array<{
      row: number;
      col: number;
      rowSpan: number;
      colSpan: number;
      text: string;
      english?: string;
      englishOverridden?: boolean;
    }>;
    markdown: string;
    englishMarkdown?: string;
  }>;
  lines: Array<{
    text: string;
    confidence: number;
    box: LineResult["box"];
    isTableCell: boolean;
    review?: true;
  }>;
}

function getPreferredEnglishMarkdown(t: TableResult): string {
  if (t.englishMarkdown && t.englishMarkdown.trim()) {
    return t.englishMarkdown.trim();
  }
  if (t.englishGrid && t.englishGrid.length > 0) {
    const md = toMarkdownTable(t.englishGrid);
    if (md) return md;
  }
  if (t.cells && t.cells.some((c) => c.english && c.english.trim())) {
    const rows = Math.max(t.rows || 0, t.grid.length);
    const cols = Math.max(
      t.cols || 0,
      t.grid.reduce((m, r) => Math.max(m, r.length), 0)
    );
    const grid: string[][] = Array.from({ length: rows }, () => Array(cols).fill(""));
    for (const c of t.cells) {
      if (c.row >= 0 && c.row < rows && c.col >= 0 && c.col < cols) {
        grid[c.row][c.col] = c.english?.trim() || c.text?.trim() || "";
      }
    }
    const md = toMarkdownTable(grid);
    if (md) return md;
  }
  return t.markdown && t.markdown.trim() ? t.markdown.trim() : toMarkdownTable(t.grid);
}

/** Formats extracted fields, translated text, detected tables, and raw OCR lines into clean GitHub-Flavored Markdown. */
export function buildMarkdown(
  docName: string,
  pageNum: number,
  docType: DocType,
  fields: ExtractedField[],
  lines: LineResult[],
  tables: TableResult[] = [],
  translatedText = ""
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

  const renderedTables = tables.map((t) => getPreferredEnglishMarkdown(t)).filter(Boolean);
  const cleanTranslatedProse =
    renderedTables.length > 0 ? stripMarkdownTables(translatedText) : translatedText.trim();

  if (cleanTranslatedProse) {
    sections.push("", "## Translated Text", "", cleanTranslatedProse);
  }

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
    ...(input.translationProvider !== undefined
      ? { translationProvider: input.translationProvider }
      : {}),
    fields: Object.fromEntries(
      input.fields.map((f) => [f.key, { nepali: f.nepali, english: f.english }])
    ),
    ...(input.translatedText !== undefined ? { translatedText: input.translatedText } : {}),
    tables: input.tables.map((t) => ({
      box: t.box,
      rows: t.rows,
      cols: t.cols,
      grid: t.grid,
      ...(t.englishGrid !== undefined ? { englishGrid: t.englishGrid } : {}),
      cells: t.cells.map((c) => ({
        row: c.row,
        col: c.col,
        rowSpan: c.rowSpan,
        colSpan: c.colSpan,
        text: c.text,
        ...(c.english !== undefined ? { english: c.english } : {}),
        ...(c.englishOverridden ? { englishOverridden: true } : {}),
      })),
      markdown: t.markdown,
      ...(t.englishMarkdown !== undefined ? { englishMarkdown: t.englishMarkdown } : {}),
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

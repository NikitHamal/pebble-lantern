import { DOC_META, type DocType, type ExtractedField } from "./docMeta";
import { mergePageFields, resolveDocumentType, type CertificatePageInput } from "./fieldMerge";
import type { LineResult, TableResult } from "./ocrClient";
import {
  escapeMarkdownCell,
  getPreferredEnglishTableMarkdown,
  stripMarkdownTables,
} from "./table";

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

export interface ExportJsonField {
  nepali: string;
  english: string;
  confirmed?: true;
  userEdited?: true;
  englishUserEdited?: true;
}

export interface ExportJsonPayload {
  file: string | null;
  page: number;
  pageCount: number;
  documentType: DocType;
  translationProvider?: string;
  fields: Record<string, ExportJsonField>;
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

export function getPreferredEnglishMarkdown(t: TableResult): string {
  return getPreferredEnglishTableMarkdown(t);
}

export type ExportScope = "all" | "current";

export interface ExportPageData {
  page: number;
  documentType: DocType;
  fields: ExtractedField[];
  tables: TableResult[];
  lines: LineResult[];
  plainText?: string;
  translationProvider?: string;
  translatedText?: string;
}

export interface MultiPageExportInput {
  file: string | null;
  pageCount: number;
  pages: ExportPageData[];
  translationProvider?: string;
}

export interface MultiPageExportPayload {
  file: string | null;
  pageCount: number;
  scannedPages: number;
  documentType: DocType;
  translationProvider?: string;
  fields?: Record<string, ExportJsonField>;
  pages: ExportJsonPayload[];
}

function toCertificatePages(pages: readonly ExportPageData[]): CertificatePageInput[] {
  return pages.map((p) => ({
    page: p.page,
    docType: p.documentType,
    fields: p.fields,
    tables: p.tables,
    lines: p.lines,
  }));
}

function serializeExportFields(
  fields: readonly ExtractedField[]
): Record<string, ExportJsonField> {
  return Object.fromEntries(
    fields.map((f) => [
      f.key,
      {
        nepali: f.nepali,
        english: f.english,
        ...(f.confirmed ? { confirmed: true as const } : {}),
        ...(f.userEdited ? { userEdited: true as const } : {}),
        ...(f.englishUserEdited ? { englishUserEdited: true as const } : {}),
      },
    ])
  );
}

function buildFieldsMarkdownTable(fields: readonly ExtractedField[]): string[] {
  const filled = fields.filter((f) => f.english.trim() || f.nepali.trim());
  const tableRows = filled
    .map((f) => {
      const label = escapeMarkdownCell(f.label);
      const nepali = escapeMarkdownCell(f.nepali) || "—";
      const english = escapeMarkdownCell(f.english) || "—";
      return `| ${label} | ${nepali} | ${english} |`;
    })
    .join("\n");

  return [
    "| Field | Nepali | English |",
    "| :--- | :--- | :--- |",
    tableRows || "| — | — | — |",
  ];
}

function buildPageEvidenceMarkdownSections(
  page: ExportPageData,
  headingLevel: "##" | "###"
): string[] {
  const rawLines = page.lines
    .filter((l) => !l.isTableCell)
    .map((l) => `- ${l.text}${l.review ? " _(review)_" : ""}`)
    .join("\n");

  const sections: string[] = [];

  const renderedTables = page.tables.map((t) => getPreferredEnglishMarkdown(t)).filter(Boolean);
  const cleanTranslatedProse =
    renderedTables.length > 0
      ? stripMarkdownTables(page.translatedText ?? "")
      : (page.translatedText ?? "").trim();

  if (cleanTranslatedProse) {
    sections.push(`${headingLevel} Translated Text`, "", cleanTranslatedProse);
  }

  if (renderedTables.length > 0) {
    if (sections.length > 0) sections.push("");
    sections.push(`${headingLevel} Detected Tables`, "", renderedTables.join("\n\n"));
  }

  if (sections.length > 0) sections.push("");
  sections.push(`${headingLevel} Raw OCR Lines`, rawLines || "_No text detected._");
  return sections;
}

function buildPageMarkdownSections(
  page: ExportPageData,
  headingLevel: "##" | "###"
): string[] {
  return [
    ...buildFieldsMarkdownTable(page.fields),
    "",
    ...buildPageEvidenceMarkdownSections(page, headingLevel),
  ];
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
  const sections: string[] = [
    `# ${DOC_META[docType].title} — ${docName} (Page ${pageNum})`,
    "",
    ...buildPageMarkdownSections(
      {
        page: pageNum,
        documentType: docType,
        fields,
        lines,
        tables,
        translatedText,
      },
      "##"
    ),
  ];
  return sections.join("\n");
}

/** Formats a single page's translated prose together with any detected tables as Markdown. */
export function formatTranslatedPageText(
  translatedText: string | undefined,
  tables: readonly TableResult[] = []
): string {
  const renderedTables = tables.map((t) => getPreferredEnglishMarkdown(t)).filter(Boolean);
  const cleanProse =
    renderedTables.length > 0
      ? stripMarkdownTables(translatedText ?? "").trim()
      : (translatedText ?? "").trim();

  if (cleanProse && renderedTables.length > 0) {
    return `${cleanProse}\n\n${renderedTables.join("\n\n")}`;
  }
  if (renderedTables.length > 0) {
    return renderedTables.join("\n\n");
  }
  return cleanProse;
}

/** Formats multiple scanned pages into a single ordered plain-text or translated-text document. */
export function buildMultiPageText(
  pages: readonly ExportPageData[],
  mode: "translated" | "raw" = "translated"
): string {
  if (pages.length === 0) return "";
  const sorted = [...pages].sort((a, b) => a.page - b.page);
  const pageText = (p: ExportPageData): string => {
    const raw = (p.plainText ?? "").trim() || p.lines.map((l) => l.text).join("\n").trim();
    if (mode === "translated") {
      const translated = formatTranslatedPageText(p.translatedText, p.tables);
      if (translated) return translated;
    }
    return raw;
  };

  if (sorted.length === 1) {
    return pageText(sorted[0]);
  }

  return sorted
    .map((p) => {
      const body = pageText(p);
      return `=== Page ${p.page} ===\n${body || "(No text detected)"}`;
    })
    .join("\n\n");
}

/** Formats multiple scanned pages into one ordered GitHub-Flavored Markdown document. */
export function buildMultiPageMarkdown(
  docName: string,
  pageCount: number,
  pages: readonly ExportPageData[]
): string {
  if (pages.length === 0) return "";
  const sorted = [...pages].sort((a, b) => a.page - b.page);
  if (sorted.length === 1 && pageCount <= 1) {
    const p = sorted[0];
    return buildMarkdown(
      docName,
      p.page,
      p.documentType,
      p.fields,
      p.lines,
      p.tables,
      p.translatedText ?? ""
    );
  }

  const certPages = toCertificatePages(sorted);
  const primaryDocType = resolveDocumentType(certPages, sorted[0].documentType);
  const pageSummary =
    sorted.length === pageCount
      ? `${pageCount} pages`
      : `${sorted.length} of ${pageCount} pages`;

  if (primaryDocType === "citizenship") {
    const mergedFields = mergePageFields(certPages);
    const blocks = sorted.map((p) =>
      [
        `## Page ${p.page} — ${DOC_META[p.documentType].title}`,
        "",
        ...buildPageEvidenceMarkdownSections(p, "###"),
      ].join("\n")
    );

    return [
      `# ${DOC_META[primaryDocType].title} — ${docName} (${pageSummary})`,
      "",
      ...buildFieldsMarkdownTable(mergedFields),
      "",
      "---",
      "",
      blocks.join("\n\n---\n\n"),
    ].join("\n");
  }

  const blocks = sorted.map((p) =>
    [
      `## Page ${p.page} — ${DOC_META[p.documentType].title}`,
      "",
      ...buildPageMarkdownSections(p, "###"),
    ].join("\n")
  );

  return [
    `# ${DOC_META[primaryDocType].title} — ${docName} (${pageSummary})`,
    "",
    blocks.join("\n\n---\n\n"),
  ].join("\n");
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
    fields: serializeExportFields(input.fields),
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

/** Builds a document-level JSON export payload containing an ordered `pages` array. */
export function buildMultiPageExportPayload(
  input: MultiPageExportInput
): MultiPageExportPayload {
  const sorted = [...input.pages].sort((a, b) => a.page - b.page);
  const certPages = toCertificatePages(sorted);
  const primaryDocType: DocType =
    sorted.length > 0 ? resolveDocumentType(certPages, sorted[0].documentType) : "citizenship";
  const mergedFields =
    sorted.length > 0 && primaryDocType === "citizenship"
      ? serializeExportFields(mergePageFields(certPages))
      : undefined;

  return {
    file: input.file,
    pageCount: input.pageCount,
    scannedPages: sorted.length,
    documentType: primaryDocType,
    ...(input.translationProvider !== undefined
      ? { translationProvider: input.translationProvider }
      : {}),
    ...(mergedFields !== undefined ? { fields: mergedFields } : {}),
    pages: sorted.map((p) =>
      buildExportPayload({
        file: input.file,
        page: p.page,
        pageCount: input.pageCount,
        documentType: p.documentType,
        fields: p.fields,
        tables: p.tables,
        lines: p.lines,
        translationProvider: p.translationProvider ?? input.translationProvider,
        translatedText: p.translatedText,
      })
    ),
  };
}

/** Serializes an OCR page export payload as pretty-printed JSON. */
export function buildExportJson(input: ExportJsonInput): string {
  return JSON.stringify(buildExportPayload(input), null, 2);
}

/** Serializes a multi-page OCR export payload as pretty-printed JSON. */
export function buildMultiPageExportJson(input: MultiPageExportInput): string {
  return JSON.stringify(buildMultiPageExportPayload(input), null, 2);
}

/** Returns `${baseName}.${ext}` for full-document downloads and `${baseName}-p${currentPage}.${ext}` for single-page downloads. */
export function buildExportFilename(
  docName: string | null | undefined,
  ext: string,
  scope: ExportScope,
  currentPage: number
): string {
  const baseName = (docName || "ocr").replace(/\.[^.]+$/, "");
  return scope === "all" ? `${baseName}.${ext}` : `${baseName}-p${currentPage}.${ext}`;
}

/** Backwards-compatible alias for buildExportJson. */
export const buildJsonExport = buildExportJson;

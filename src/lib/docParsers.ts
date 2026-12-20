/* Facade over the Modular Document Registry (src/lib/docRegistry.ts).
   Preserves backward-compatible exports for parsers, classifier, Markdown builder,
   and demo samples across all 7 commercial document types + generic fallback. */

import type { LineResult, TableResult } from "./ocrClient";
import { toMarkdownTable } from "./table";
import {
  applyNormalizedFieldEdit,
  classifyDocument,
  detectDocType,
  DOC_CATEGORY_GROUPS,
  DOC_META,
  DOC_REGISTRY,
  getDocModule,
  normalizeFieldValue,
  REGISTERED_DOC_TYPES,
  type ClassificationResult,
  type DocCategory,
  type DocCategoryGroup,
  type DocMeta,
  type DocModule,
  type DocType,
  type ExtractedField,
  type FieldGroup,
  type NormalizerKind,
  type ParsedDocument,
  type StructuredTable,
  type StructuredTableColumn,
} from "./docRegistry";

export {
  applyNormalizedFieldEdit,
  classifyDocument,
  detectDocType,
  DOC_CATEGORY_GROUPS,
  DOC_META,
  DOC_REGISTRY,
  getDocModule,
  normalizeFieldValue,
  REGISTERED_DOC_TYPES,
};
export type {
  ClassificationResult,
  DocCategory,
  DocCategoryGroup,
  DocMeta,
  DocModule,
  DocType,
  ExtractedField,
  FieldGroup,
  NormalizerKind,
  ParsedDocument,
  StructuredTable,
  StructuredTableColumn,
};

export function parseDocument(
  lines: LineResult[],
  forcedType?: DocType,
  tables: TableResult[] = []
): ParsedDocument {
  const sorted = [...lines].sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
  const autoType = detectDocType(sorted);
  const docType = forcedType || autoType;
  const avgConfidence = sorted.length
    ? Math.round((sorted.reduce((acc, l) => acc + l.confidence, 0) / sorted.length) * 100)
    : 0;

  const mod = getDocModule(docType);
  const result = mod.parse(sorted, tables);
  const snappedCount = result.fields.filter((f) => f.snapped).length;

  return {
    docType,
    detectedAuto: !forcedType,
    fields: result.fields,
    ...(result.tables && result.tables.length ? { tables: result.tables } : {}),
    snappedCount,
    avgConfidence,
  };
}

/** Formats extracted fields, detected/structured tables, and raw OCR lines into clean GitHub-Flavored Markdown. */
export function buildMarkdown(
  docName: string,
  pageNum: number,
  docType: DocType,
  fields: ExtractedField[],
  lines: LineResult[],
  tables: TableResult[] = [],
  structuredTables: StructuredTable[] = []
): string {
  const filled = fields.filter((f) => f.english.trim() || f.nepali.trim());
  const tableRows = filled
    .map((f) => `| ${f.label} | ${f.nepali || "—"} | ${f.english || "—"} |`)
    .join("\n");
  const rawLines = lines
    .map((l) => `- ${l.text}${l.review ? " _(review)_" : ""}`)
    .join("\n");

  const sections: string[] = [
    `# ${DOC_META[docType].title} — ${docName} (Page ${pageNum})`,
    "",
    "| Field | Nepali | English |",
    "| :--- | :--- | :--- |",
    tableRows || "| — | — | — |",
  ];

  const renderedRawTables = tables
    .map((t) => (t.markdown && t.markdown.trim() ? t.markdown.trim() : toMarkdownTable(t.grid)))
    .filter(Boolean);

  if (renderedRawTables.length > 0) {
    sections.push("", "## Detected Tables", "", renderedRawTables.join("\n\n"));
  } else if (structuredTables.length > 0) {
    const renderedStructured = structuredTables
      .filter((st) => st.rows.length > 0)
      .map((st) => {
        const grid = [
          st.columns.map((c) => c.label),
          ...st.rows.map((row) => st.columns.map((c) => row[c.key] ?? "—")),
        ];
        return `### ${st.title}\n\n${toMarkdownTable(grid)}`;
      });
    if (renderedStructured.length > 0) {
      sections.push("", "## Structured Schedules", "", renderedStructured.join("\n\n"));
    }
  }

  sections.push("", "## Raw OCR Lines", rawLines || "_No text detected._");
  return sections.join("\n");
}

/** Realistic instant demo samples for all 8 registered document types. */
export function getDemoSample(docType: DocType): ParsedDocument {
  const mod = getDocModule(docType);
  const fakeLines: LineResult[] = mod.demoSample.lines.map((text, idx) => ({
    box: [24, 24 + idx * 34, 420, 26],
    text,
    confidence: 0.94 + (idx % 5) * 0.01,
    ms: 8,
  }));

  return parseDocument(fakeLines, docType, mod.demoSample.tables ?? []);
}

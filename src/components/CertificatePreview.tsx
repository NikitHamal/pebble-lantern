import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { DOC_META, type DocType, type ExtractedField } from "../lib/docMeta";
import type { TableResult } from "../lib/ocrClient";
import { ensureTableCells, resolveCellEnglishText } from "../lib/table";
import type { ExportScope } from "../lib/export";
import {
  mergePageFields,
  resolveDocumentType,
  type CertificatePageInput,
} from "../lib/fieldMerge";
import { findDoubts } from "../lib/fieldDoubts";
import { BS_UNAMBIGUOUS_YEAR_MIN } from "../lib/nepaliGazetteer";

export { mergePageFields, resolveDocumentType, type CertificatePageInput };

interface CertificatePreviewProps {
  docType: DocType;
  fields: ExtractedField[];
  tables?: TableResult[];
  pages?: CertificatePageInput[];
  pageCount?: number;
  exportScope?: ExportScope;
  /** Opens a doubtful field, on the page that has it when that is known. */
  onOpenField?: (key: string, page?: number) => void;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export interface DateParts {
  year: string;
  month: string;
  day: string;
}

const EMPTY_DATE_PARTS: DateParts = { year: "—", month: "—", day: "—" };

function extractDateParts(segment: string): DateParts {
  const s = segment.trim();
  if (!s) return EMPTY_DATE_PARTS;
  const iso = s.match(/(\d{4})[-/.](\d{1,2}|[A-Za-z]{3,})[-/.](\d{1,2})/);
  if (iso) {
    const month = /^\d+$/.test(iso[2]) ? iso[2].padStart(2, "0") : iso[2];
    return { year: iso[1], month, day: iso[3].padStart(2, "0") };
  }
  const ymdNamed = s.match(/(\d{4})\s+([A-Za-z]{3,})\s+(\d{1,2})\b/);
  if (ymdNamed) {
    return { year: ymdNamed[1], month: ymdNamed[2], day: ymdNamed[3].padStart(2, "0") };
  }
  const named = s.match(/([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})/);
  if (named) {
    return { year: named[3], month: named[1], day: named[2].padStart(2, "0") };
  }
  return EMPTY_DATE_PARTS;
}

const AD_MARKER_RE = /\bA\.?\s*D\.?\b/i;
const BS_MARKER_RE = /\bB\.?\s*S\.?\b/i;

function detectExplicitCalendar(segment: string): "bs" | "ad" | null {
  const hasBs = BS_MARKER_RE.test(segment);
  const hasAd = AD_MARKER_RE.test(segment);
  if (hasBs && !hasAd) return "bs";
  if (hasAd && !hasBs) return "ad";
  return null;
}

export function splitDualDateParts(raw: string): { bs: DateParts; ad: DateParts } {
  const text = raw.trim();
  if (!text) return { bs: EMPTY_DATE_PARTS, ad: EMPTY_DATE_PARTS };

  const parenMatch = text.match(/\(([^)]+)\)/);
  if (parenMatch) {
    const before = text.slice(0, parenMatch.index).trim();
    const inside = parenMatch[1].trim();
    const beforeParts = extractDateParts(before);
    const insideParts = extractDateParts(inside);

    const beforeCal = detectExplicitCalendar(before);
    const insideCal = detectExplicitCalendar(inside);

    if (
      (beforeCal === "ad" && insideCal !== "ad") ||
      (insideCal === "bs" && beforeCal !== "bs")
    ) {
      return { bs: insideParts, ad: beforeParts };
    }
    if (beforeCal === "bs" || insideCal === "ad") {
      return { bs: beforeParts, ad: insideParts };
    }

    const beforeYr = parseInt(beforeParts.year, 10);
    const insideYr = parseInt(insideParts.year, 10);
    const beforeIsBs = Number.isFinite(beforeYr) && beforeYr >= BS_UNAMBIGUOUS_YEAR_MIN;
    const insideIsBs = Number.isFinite(insideYr) && insideYr >= BS_UNAMBIGUOUS_YEAR_MIN;
    if (insideIsBs && !beforeIsBs) {
      return { bs: insideParts, ad: beforeParts };
    }

    return {
      bs: beforeParts,
      ad: insideParts,
    };
  }

  if (AD_MARKER_RE.test(text)) {
    return { bs: EMPTY_DATE_PARTS, ad: extractDateParts(text) };
  }
  if (BS_MARKER_RE.test(text)) {
    return { bs: extractDateParts(text), ad: EMPTY_DATE_PARTS };
  }

  const parts = extractDateParts(text);
  const yr = parseInt(parts.year, 10);
  if (Number.isFinite(yr) && yr >= BS_UNAMBIGUOUS_YEAR_MIN) {
    return { bs: parts, ad: EMPTY_DATE_PARTS };
  }
  return { bs: EMPTY_DATE_PARTS, ad: parts };
}

function getTranslatedCellText(cell: {
  text: string;
  english?: string;
  englishOverridden?: boolean;
}): string {
  return resolveCellEnglishText(cell).trim();
}

function getScheduleHeading(docType: DocType, index: number, total: number): string {
  const base =
    docType === "lalpurja"
      ? "Land Ownership Schedule"
      : docType === "tax_clearance"
      ? "Tax Assessment Schedule"
      : docType === "tax_receipt"
      ? "Tax Payment Schedule"
      : "Detected Schedule";
  return total > 1 ? `${base} (${index + 1})` : base;
}

function tableHasContent(tbl: TableResult): boolean {
  const cells = ensureTableCells(tbl);
  return cells.some((c) => Boolean(getTranslatedCellText(c)));
}

function renderDocTablesHtml(docType: DocType, tables: TableResult[]): string {
  const nonEmpty = tables.filter(tableHasContent);
  if (!nonEmpty.length) return "";
  return nonEmpty
    .map((tbl, idx) => {
      const cells = ensureTableCells(tbl);
      const rowCount = Math.max(tbl.rows || 0, tbl.grid.length);
      const rowsHtml: string[] = [];
      for (let r = 0; r < rowCount; r++) {
        const isHeader = r === 0;
        const rowCells = cells.filter((c) => c.row === r).sort((a, b) => a.col - b.col);
        if (!rowCells.length) continue;
        const cellsHtml = rowCells
          .map((cell) => {
            const tag = isHeader ? "th" : "td";
            const attrs: string[] = [];
            if (cell.rowSpan > 1) attrs.push(`rowspan="${cell.rowSpan}"`);
            if (cell.colSpan > 1) attrs.push(`colspan="${cell.colSpan}"`);
            const attrStr = attrs.length ? ` ${attrs.join(" ")}` : "";
            const style = isHeader
              ? "padding:5px 8px;border:1px solid #000;font-weight:bold;background:#f3f3f3;text-align:left;vertical-align:top;"
              : "padding:5px 8px;border:1px solid #000;text-align:left;vertical-align:top;";
            const text = getTranslatedCellText(cell);
            return `<${tag}${attrStr} style="${style}">${escapeHtml(text || "—")}</${tag}>`;
          })
          .join("");
        rowsHtml.push(`<tr>${cellsHtml}</tr>`);
      }
      const heading = getScheduleHeading(docType, idx, nonEmpty.length);
      return `<div style="margin-top:16px;"><div style="font-weight:bold;font-size:11pt;margin-bottom:6px;">${escapeHtml(heading)}</div><table style="width:100%;border-collapse:collapse;font-size:10pt;">${rowsHtml.join("")}</table></div>`;
    })
    .join("");
}

function formatSingleCertificatePlainText(
  docType: DocType,
  fields: ExtractedField[],
  tables: readonly TableResult[] = []
): string {
  const meta = DOC_META[docType];
  const lines: string[] = [
    meta.headerTop,
    meta.headerSub,
    meta.certTitle,
    "",
    ...fields.filter((f) => f.english.trim()).map((f) => `${f.label}: ${f.english}`),
  ];

  const nonEmpty = tables.filter(tableHasContent);
  nonEmpty.forEach((tbl, idx) => {
    const cells = ensureTableCells(tbl);
    const rowCount = Math.max(tbl.rows || 0, tbl.grid.length);
    lines.push("", getScheduleHeading(docType, idx, nonEmpty.length));
    for (let r = 0; r < rowCount; r++) {
      const rowCells = cells.filter((c) => c.row === r).sort((a, b) => a.col - b.col);
      if (!rowCells.length) continue;
      lines.push(rowCells.map((c) => getTranslatedCellText(c) || "—").join(" | "));
    }
  });

  return lines.join("\n");
}

export function buildCertificateDocHtml(
  docType: DocType,
  fields: ExtractedField[],
  tables: TableResult[] = []
): string {
  const meta = DOC_META[docType];
  const getVal = (key: string, fallback = "") =>
    fields.find((f) => f.key === key)?.english?.trim() || fallback;
  const { bs: dobBsParts, ad: dobAdParts } = splitDualDateParts(getVal("dateOfBirth"));
  const permAddr = [
    getVal("municipality") && getVal("wardNo")
      ? `${getVal("municipality")}-${getVal("wardNo")}`
      : getVal("municipality"),
    getVal("district"),
  ]
    .filter(Boolean)
    .join(", ");
  const tablesHtml = renderDocTablesHtml(docType, tables);

  return docType === "citizenship"
    ? `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Nepali Citizenship Certificate</title></head>
          <body style="font-family:'Times New Roman',Georgia,serif;max-width:720px;margin:28px auto;color:#000;font-size:11pt;line-height:1.45;">
            <table style="width:100%;border-collapse:collapse;margin-bottom:14px;">
              <tr>
                <td style="width:95px;vertical-align:middle;text-align:center;">
                  <div style="width:74px;height:74px;border:1px solid #000;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:9pt;line-height:1.2;text-align:center;">Coat of<br/>Arms of<br/>Nepal</div>
                </td>
                <td style="text-align:center;vertical-align:middle;padding-right:95px;">
                  <div style="font-weight:bold;font-size:12pt;">Government of Nepal</div>
                  <div style="font-weight:bold;font-size:11.5pt;">Ministry of Home Affairs</div>
                  <div style="font-weight:bold;font-size:11.5pt;">${escapeHtml(getVal("issuingOffice", "District Administration Office"))}</div>
                  <div style="font-style:italic;font-size:10.5pt;">(Office seal)</div>
                  <div style="font-weight:bold;font-size:12.5pt;text-decoration:underline;margin-top:6px;">Nepali Citizenship Certificate</div>
                </td>
              </tr>
            </table>
            <div style="font-weight:bold;margin-bottom:8px;">C.C. No.: ${escapeHtml(getVal("citizenshipNo"))}</div>
            <table style="width:100%;border-collapse:collapse;margin-bottom:14px;">
              <tr>
                <td style="width:95px;vertical-align:middle;padding-right:10px;">
                  <div style="width:82px;height:102px;border:1px solid #000;text-align:center;padding-top:26px;font-size:10pt;">Photograph<br/><br/>Sd.</div>
                </td>
                <td style="vertical-align:top;">
                  <table style="width:100%;border-collapse:collapse;font-size:10.5pt;line-height:1.45;">
                    <tr><td style="width:36%;">Name, Surname:</td><td style="width:40%;">${escapeHtml(getVal("fullName"))}</td><td>Sex: ${escapeHtml(getVal("sex"))}</td></tr>
                    <tr><td>Birthplace:</td><td>District: ${escapeHtml(getVal("birthDistrict"))}</td><td></td></tr>
                    <tr><td></td><td>V.D.C./Mun.: ${escapeHtml(getVal("birthMunicipality"))}</td><td>Ward No.: ${escapeHtml(getVal("birthWardNo"))}</td></tr>
                    <tr><td>Permanent Residence:</td><td>District: ${escapeHtml(getVal("district"))}</td><td></td></tr>
                    <tr><td></td><td>Mun./Sub-Met.: ${escapeHtml(getVal("municipality"))}</td><td>Ward No.: ${escapeHtml(getVal("wardNo"))}</td></tr>
                    <tr><td>Date of Birth:</td><td colspan="2">Year: ${escapeHtml(dobBsParts.year)} &nbsp;&nbsp; Month: ${escapeHtml(dobBsParts.month)} &nbsp;&nbsp; Day: ${escapeHtml(dobBsParts.day)}</td></tr>
                    <tr><td>Father&apos;s Name, Surname:</td><td>${escapeHtml(getVal("fatherName"))}</td><td>C.C. No.: ${escapeHtml(getVal("fatherCitizenshipNo"))}</td></tr>
                    <tr><td colspan="2">Address: ${escapeHtml(permAddr)}</td><td>Citizenship Type: ${escapeHtml(getVal("citizenshipType", "Descent"))}</td></tr>
                    <tr><td>Mother&apos;s Name, Surname:</td><td>${escapeHtml(getVal("motherName"))}</td><td>C.C. No.:</td></tr>
                    <tr><td colspan="2">Address: ${escapeHtml(permAddr)}</td><td>Citizenship Type: ${escapeHtml(getVal("citizenshipType", "Descent"))}</td></tr>
                    <tr><td>Spouse&apos;s Name, Surname:</td><td>${escapeHtml(getVal("spouseName"))}</td><td>C.C. No.:</td></tr>
                    <tr><td colspan="2">Address:</td><td>Citizenship Type:</td></tr>
                  </table>
                </td>
              </tr>
            </table>
            <div style="border:1px solid #000;padding:10px 12px;margin-bottom:14px;">
              <div style="margin-bottom:6px;">Government of Nepal has issued this Citizenship Certificate with the following details.</div>
              <table style="width:100%;border-collapse:collapse;font-size:10.5pt;line-height:1.45;">
                <tr><td style="width:34%;font-weight:bold;">Citizenship Certificate No.:</td><td style="width:42%;">${escapeHtml(getVal("citizenshipNo"))}</td><td><strong>Sex:</strong> ${escapeHtml(getVal("sex"))}</td></tr>
                <tr><td style="font-weight:bold;">Full Name:</td><td colspan="2">${escapeHtml(getVal("fullName").toUpperCase())}</td></tr>
                <tr><td style="font-weight:bold;">Date of Birth (AD):</td><td colspan="2"><strong>Year:</strong> ${escapeHtml(dobAdParts.year)} &nbsp;&nbsp; <strong>Month:</strong> ${escapeHtml(dobAdParts.month)} &nbsp;&nbsp; <strong>Day:</strong> ${escapeHtml(dobAdParts.day)}</td></tr>
                <tr><td style="font-weight:bold;">Birth Place:</td><td><strong>District:</strong> ${escapeHtml(getVal("birthDistrict"))}</td><td></td></tr>
                <tr><td></td><td><strong>V.D.C./Mun.:</strong> ${escapeHtml(getVal("birthMunicipality"))}</td><td><strong>Ward No.:</strong> ${escapeHtml(getVal("birthWardNo"))}</td></tr>
                <tr><td style="font-weight:bold;">Permanent Address:</td><td><strong>District:</strong> ${escapeHtml(getVal("district"))}</td><td></td></tr>
                <tr><td></td><td><strong>Mun./Sub-Met.:</strong> ${escapeHtml(getVal("municipality"))}</td><td><strong>Ward No.:</strong> ${escapeHtml(getVal("wardNo"))}</td></tr>
              </table>
            </div>
            <div style="margin-bottom:14px;">
              This certificate of citizenship has been issued pursuant to Nepali Citizenship Act, 2006.<br/>
              Type of citizenship: <strong>${escapeHtml(getVal("citizenshipType", "Descent"))}</strong><br/>
              Signature of certificate holder: Sd.
            </div>
            <table style="width:100%;border-collapse:collapse;margin-bottom:22px;">
              <tr>
                <td style="width:46%;vertical-align:top;">
                  <table style="width:210px;border-collapse:collapse;text-align:center;font-size:10pt;">
                    <tr><td colspan="2" style="border:1px solid #000;padding:3px;">Thumb Impression</td></tr>
                    <tr><td style="border:1px solid #000;padding:3px;width:50%;">Right</td><td style="border:1px solid #000;padding:3px;width:50%;">Left</td></tr>
                    <tr><td style="border:1px solid #000;height:66px;vertical-align:middle;">Sd.</td><td style="border:1px solid #000;height:66px;vertical-align:middle;">Sd.</td></tr>
                  </table>
                </td>
                <td style="vertical-align:top;font-size:10.5pt;line-height:1.5;">
                  <strong>Certificate Issuing Officer&apos;s</strong><br/>
                  Signature: Sd.<br/>
                  Name Surname: ${escapeHtml(getVal("issuingOfficer"))}<br/>
                  Designation: ${escapeHtml(getVal("issuingDesignation"))}<br/>
                  Issued Date: ${escapeHtml(getVal("issueDate"))}<br/>
                  <em>(Seal of certificate issuing officer)</em>
                </td>
              </tr>
            </table>
            <div style="font-size:10pt;">If found in lost condition, please handover this certificate to the District Administration Office or Police Office nearby you.</div>
            ${tablesHtml}
          </body></html>`
    : `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(meta.certTitle)}</title></head>
          <body style="font-family:'Times New Roman',Georgia,serif;max-width:720px;margin:28px auto;color:#000;font-size:11pt;line-height:1.45;">
            <div style="text-align:center;border-bottom:2px solid #000;padding-bottom:10px;margin-bottom:14px;">
              <div style="font-weight:bold;font-size:12pt;">${escapeHtml(meta.headerTop)}</div>
              <div style="font-size:10.5pt;">${escapeHtml(meta.headerSub)}</div>
              <div style="font-weight:bold;font-size:13pt;text-decoration:underline;margin-top:6px;">${escapeHtml(meta.certTitle)}</div>
            </div>
            <table style="width:100%;border-collapse:collapse;font-size:10.5pt;">
              ${fields
                .filter((f) => f.english.trim())
                .map(
                  (f) =>
                    `<tr><td style="padding:6px 10px;border:1px solid #000;font-weight:bold;width:40%;">${escapeHtml(f.label)}</td><td style="padding:6px 10px;border:1px solid #000;">${escapeHtml(f.english)}</td></tr>`
                )
                .join("")}
            </table>
            ${tablesHtml}
          </body></html>`;
}

function buildGenericPageTableHtml(
  docType: DocType,
  fields: ExtractedField[],
  tables: TableResult[] = []
): string {
  const meta = DOC_META[docType];
  const tablesHtml = renderDocTablesHtml(docType, tables);
  return `<div style="text-align:center;border-bottom:2px solid #000;padding-bottom:10px;margin-bottom:14px;">
              <div style="font-weight:bold;font-size:12pt;">${escapeHtml(meta.headerTop)}</div>
              <div style="font-size:10.5pt;">${escapeHtml(meta.headerSub)}</div>
              <div style="font-weight:bold;font-size:13pt;text-decoration:underline;margin-top:6px;">${escapeHtml(meta.certTitle)}</div>
            </div>
            <table style="width:100%;border-collapse:collapse;font-size:10.5pt;">
              ${fields
                .filter((f) => f.english.trim())
                .map(
                  (f) =>
                    `<tr><td style="padding:6px 10px;border:1px solid #000;font-weight:bold;width:40%;">${escapeHtml(f.label)}</td><td style="padding:6px 10px;border:1px solid #000;">${escapeHtml(f.english)}</td></tr>`
                )
                .join("")}
            </table>
            ${tablesHtml}`;
}

export function buildMultiPageCertificateDocHtml(
  pages: readonly CertificatePageInput[],
  fallbackDocType: DocType,
  fallbackFields: ExtractedField[],
  scope: ExportScope = "all",
  fallbackTables: TableResult[] = [],
  currentPage?: number
): string {
  if (scope === "current") {
    const active =
      currentPage !== undefined ? pages.find((pg) => pg.page === currentPage) : undefined;
    return buildCertificateDocHtml(
      active?.docType ?? fallbackDocType,
      active?.fields ?? fallbackFields,
      active?.tables ?? fallbackTables
    );
  }

  if (pages.length <= 1) {
    const single = pages[0];
    return buildCertificateDocHtml(
      single?.docType ?? fallbackDocType,
      single?.fields ?? fallbackFields,
      single?.tables ?? fallbackTables
    );
  }

  const sorted = [...pages].sort((a, b) => a.page - b.page);
  const resolvedType = resolveDocumentType(sorted, fallbackDocType);

  if (resolvedType === "citizenship") {
    const mergedFields = mergePageFields(sorted);
    const allTables = sorted.flatMap((pg) => pg.tables ?? []);
    return buildCertificateDocHtml(
      "citizenship",
      mergedFields,
      allTables.length > 0 ? allTables : fallbackTables
    );
  }

  const primaryMeta = DOC_META[resolvedType];
  const totalPages = sorted.length;
  const sections = sorted
    .map((pg, idx) => {
      const divider =
        idx > 0
          ? `<div style="page-break-before:always;border-top:1px dashed #666;margin:24px 0 18px;padding-top:14px;"></div>`
          : "";
      const pageLabel = `<div style="font-size:9.5pt;font-weight:bold;text-align:right;color:#444;margin-bottom:8px;">${escapeHtml(`Page ${pg.page} of ${totalPages}`)}</div>`;
      return `${divider}${pageLabel}${buildGenericPageTableHtml(pg.docType, pg.fields, pg.tables ?? [])}`;
    })
    .join("");

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(primaryMeta.certTitle)}</title></head>
          <body style="font-family:'Times New Roman',Georgia,serif;max-width:720px;margin:28px auto;color:#000;font-size:11pt;line-height:1.45;">
            ${sections}
          </body></html>`;
}

function isTableResultArray(
  items: readonly CertificatePageInput[] | readonly TableResult[] | undefined
): items is readonly TableResult[] {
  if (!items || items.length === 0) return false;
  return "grid" in items[0];
}

export function buildCertificatePlainText(
  docType: DocType,
  fields: ExtractedField[],
  tables?: readonly TableResult[]
): string;
export function buildCertificatePlainText(
  docType: DocType,
  fields: ExtractedField[],
  pages?: readonly CertificatePageInput[],
  scope?: ExportScope,
  tables?: readonly TableResult[],
  currentPage?: number
): string;
export function buildCertificatePlainText(
  docType: DocType,
  fields: ExtractedField[],
  pagesOrTables?: readonly CertificatePageInput[] | readonly TableResult[],
  scope: ExportScope = "all",
  fallbackTables: readonly TableResult[] = [],
  currentPage?: number
): string {
  if (isTableResultArray(pagesOrTables)) {
    return formatSingleCertificatePlainText(docType, fields, pagesOrTables);
  }

  const pages = pagesOrTables as readonly CertificatePageInput[] | undefined;
  if (scope === "current") {
    const active =
      currentPage !== undefined ? pages?.find((pg) => pg.page === currentPage) : undefined;
    return formatSingleCertificatePlainText(
      active?.docType ?? docType,
      active?.fields ?? fields,
      active?.tables ?? fallbackTables
    );
  }

  if (!pages || pages.length <= 1) {
    const single = pages?.[0];
    return formatSingleCertificatePlainText(
      single?.docType ?? docType,
      single?.fields ?? fields,
      single?.tables ?? fallbackTables
    );
  }

  const sorted = [...pages].sort((a, b) => a.page - b.page);
  const resolvedType = resolveDocumentType(sorted, docType);

  if (resolvedType === "citizenship") {
    const allTables = sorted.flatMap((pg) => pg.tables ?? []);
    return formatSingleCertificatePlainText(
      "citizenship",
      mergePageFields(sorted),
      allTables.length > 0 ? allTables : fallbackTables
    );
  }

  return sorted
    .map(
      (pg) =>
        `--- Page ${pg.page} of ${sorted.length} ---\n${formatSingleCertificatePlainText(
          pg.docType,
          pg.fields,
          pg.tables ?? []
        )}`
    )
    .join("\n\n");
}

const SHEET_WIDTH = 680;
const SHEET_GUTTER = 32;

/** Scales the fixed-width sheet down to the pane so the whole line is visible, like a PDF viewer. */
function useFitZoom() {
  const ref = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      if (el.clientWidth > 0) setZoom(Math.min(1, (el.clientWidth - SHEET_GUTTER) / SHEET_WIDTH));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return { ref, zoom };
}

interface CertificateScheduleTablesProps {
  docType: DocType;
  tables: readonly TableResult[];
  compact?: boolean;
}

const CertificateScheduleTables: React.FC<CertificateScheduleTablesProps> = ({
  docType,
  tables,
  compact = false,
}) => {
  const nonEmpty = tables.filter(tableHasContent);
  if (nonEmpty.length === 0) return null;

  return (
    <div className="mt-4 space-y-3">
      {nonEmpty.map((tbl, idx) => {
        const cells = ensureTableCells(tbl);
        const rowCount = Math.max(tbl.rows || 0, tbl.grid.length);
        return (
          <div key={idx}>
            <div className={compact ? "font-bold text-[12.5px] mb-1" : "font-bold text-[13px] mb-1.5"}>
              {getScheduleHeading(docType, idx, nonEmpty.length)}
            </div>
            <table
              className={`w-full border-collapse border border-black ${
                compact ? "text-[11.5px]" : "text-[12px]"
              }`}
            >
              <tbody>
                {Array.from({ length: rowCount }, (_, r) => {
                  const isHeader = r === 0;
                  const rowCells = cells
                    .filter((c) => c.row === r)
                    .sort((a, b) => a.col - b.col);
                  if (!rowCells.length) return null;
                  return (
                    <tr key={r} className={isHeader ? "bg-[#f3f3f3] font-bold" : undefined}>
                      {rowCells.map((cell) => {
                        const Tag = isHeader ? "th" : "td";
                        return (
                          <Tag
                            key={`${cell.row}-${cell.col}`}
                            rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                            colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                            className={`${
                              compact ? "py-1" : "py-1.5"
                            } px-2 border border-black text-left align-top`}
                          >
                            {getTranslatedCellText(cell) || "—"}
                          </Tag>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
};

export const CertificatePreview: React.FC<CertificatePreviewProps> = ({
  docType,
  fields,
  tables = [],
  pages,
  pageCount = 1,
  exportScope = "all",
  onOpenField,
}) => {
  const { ref: paneRef, zoom } = useFitZoom();
  const sortedPages = useMemo(
    () => (pages ? [...pages].sort((a, b) => a.page - b.page) : []),
    [pages]
  );

  const isAllPagesActive = exportScope === "all" && pageCount > 1;
  const resolvedDocType = isAllPagesActive
    ? resolveDocumentType(sortedPages, docType)
    : docType;

  const isMultiPageCitizenship =
    isAllPagesActive && resolvedDocType === "citizenship" && sortedPages.length > 1;
  const isMultiPageGeneric =
    isAllPagesActive && resolvedDocType !== "citizenship" && sortedPages.length > 1;

  const effectiveFields = useMemo(() => {
    if (isMultiPageCitizenship) {
      return mergePageFields(sortedPages);
    }
    return fields;
  }, [fields, isMultiPageCitizenship, sortedPages]);

  const nonEmptyTables = useMemo(() => {
    const source = isMultiPageCitizenship
      ? sortedPages.flatMap((pg) => pg.tables ?? [])
      : tables;
    return (source.length > 0 ? source : tables).filter(tableHasContent);
  }, [isMultiPageCitizenship, sortedPages, tables]);

  const meta = DOC_META[resolvedDocType];

  const getVal = (key: string, fallback = "") =>
    effectiveFields.find((f) => f.key === key)?.english?.trim() || fallback;

  const { bs: dobBsParts, ad: dobAdParts } = splitDualDateParts(getVal("dateOfBirth"));
  const permAddr = [
    getVal("municipality") && getVal("wardNo")
      ? `${getVal("municipality")}-${getVal("wardNo")}`
      : getVal("municipality"),
    getVal("district"),
  ]
    .filter(Boolean)
    .join(", ");

  const doubts = useMemo(
    () => findDoubts(effectiveFields, sortedPages, sortedPages.length >= pageCount),
    [effectiveFields, sortedPages, pageCount]
  );

  /** Marks a doubtful value on screen. Print and Word show the plain value. */
  const mark = (keys: string | string[], text: React.ReactNode, isBlank = false, from = doubts) => {
    const key = [keys].flat().find((k) => from.has(k));
    const doubt = key && from.get(key);
    if (!key || !doubt) return text;
    const unread = isBlank && doubt.kind === "unread";
    return (
      <button
        type="button"
        title={doubt.others.map((o) => `Page ${o.page}: ${o.english}`).join("\n") || undefined}
        onClick={() => onOpenField?.(key, doubt.page)}
        className="inline text-left font-[inherit] text-review underline print:text-inherit print:no-underline"
      >
        {unread ? (
          <>
            <span className="print:hidden">Not read</span>
            <span className="hidden print:inline">{text}</span>
          </>
        ) : (
          text
        )}
      </button>
    );
  };
  const show = (key: string, fallback = "—") => mark(key, getVal(key, fallback), !getVal(key));

  return (
    <div ref={paneRef} className="print-flow min-h-full bg-desk p-4">
      <div className="print-flow" style={{ zoom }}>
        {resolvedDocType === "citizenship" ? (
          <div className="print-only-sheet font-cert mx-auto w-[680px] bg-white p-6 sm:p-8 text-[#000] text-[13px] leading-[1.48]">
            {/* Official Header with Circular Coat of Arms Seal */}
            <div className="flex items-center justify-between mb-4">
              <div className="w-[72px] h-[72px] rounded-full border border-black flex items-center justify-center text-center text-[10px] leading-tight shrink-0">
                Coat of
                <br />
                Arms of
                <br />
                Nepal
              </div>
              <div className="flex-1 text-center pr-[72px]">
                <div className="font-bold text-[15px]">Government of Nepal</div>
                <div className="font-bold text-[14px]">Ministry of Home Affairs</div>
                <div className="font-bold text-[14px]">
                  {show("issuingOffice", "District Administration Office")}
                </div>
                <div className="italic text-[12px]">(Office seal)</div>
                <div className="font-bold text-[15px] underline underline-offset-2 mt-1">
                  Nepali Citizenship Certificate
                </div>
              </div>
            </div>

            {/* C.C. No. */}
            <div className="font-bold mb-2">C.C. No.: {show("citizenshipNo")}</div>

            {/* Front Section: Photograph Box + Borderless Details */}
            <div className="flex gap-4 items-center mb-4">
              <div className="w-[78px] h-[98px] border border-black flex flex-col items-center justify-center text-[11px] shrink-0">
                <span>Photograph</span>
                <span className="mt-3">Sd.</span>
              </div>
              <div className="flex-1 space-y-0.5 text-[12.5px]">
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Name, Surname:</span>
                  <span className="col-span-5">{show("fullName")}</span>
                  <span className="col-span-3">Sex: {show("sex")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Birthplace:</span>
                  <span className="col-span-8">District: {show("birthDistrict")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4" />
                  <span className="col-span-5">V.D.C./Mun.: {show("birthMunicipality")}</span>
                  <span className="col-span-3">Ward No.: {show("birthWardNo")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Permanent Residence:</span>
                  <span className="col-span-8">District: {show("district")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4" />
                  <span className="col-span-5">Mun./Sub-Met.: {show("municipality")}</span>
                  <span className="col-span-3">Ward No.: {show("wardNo")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Date of Birth:</span>
                  <span className="col-span-8">
                    {mark(
                      "dateOfBirth",
                      <>
                        Year: {dobBsParts.year} &nbsp;&nbsp; Month: {dobBsParts.month} &nbsp;&nbsp; Day: {dobBsParts.day}
                      </>,
                      !getVal("dateOfBirth")
                    )}
                  </span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Father&apos;s Name, Surname:</span>
                  <span className="col-span-5">{show("fatherName")}</span>
                  <span className="col-span-3">C.C. No.: {show("fatherCitizenshipNo", "")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-8">Address: {mark(["municipality", "wardNo", "district"], permAddr || "—", !permAddr)}</span>
                  <span className="col-span-4">Citizenship Type: {show("citizenshipType", "Descent")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Mother&apos;s Name, Surname:</span>
                  <span className="col-span-5">{show("motherName")}</span>
                  <span className="col-span-3">C.C. No.:</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-8">Address: {mark(["municipality", "wardNo", "district"], permAddr || "—", !permAddr)}</span>
                  <span className="col-span-4">Citizenship Type: {show("citizenshipType", "Descent")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Spouse&apos;s Name, Surname:</span>
                  <span className="col-span-5">{show("spouseName")}</span>
                  <span className="col-span-3">C.C. No.:</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-8">Address:</span>
                  <span className="col-span-4">Citizenship Type:</span>
                </div>
              </div>
            </div>

            {/* Boxed English Back-Side Details */}
            <div className="border border-black p-3 mb-4 text-[12.5px] space-y-0.5">
              <div className="mb-1">
                Government of Nepal has issued this Citizenship Certificate with the following details.
              </div>
              <div className="grid grid-cols-12">
                <span className="col-span-4 font-bold">Citizenship Certificate No.:</span>
                <span className="col-span-5">{show("citizenshipNo")}</span>
                <span className="col-span-3">
                  <strong>Sex:</strong> {show("sex")}
                </span>
              </div>
              <div className="grid grid-cols-12">
                <span className="col-span-4 font-bold">Full Name:</span>
                <span className="col-span-8">{mark("fullName", getVal("fullName", "—").toUpperCase(), !getVal("fullName"))}</span>
              </div>
              <div className="grid grid-cols-12">
                <span className="col-span-4 font-bold">Date of Birth (AD):</span>
                <span className="col-span-8">
                  {mark(
                    "dateOfBirth",
                    <>
                      <strong>Year:</strong> {dobAdParts.year} &nbsp;&nbsp; <strong>Month:</strong> {dobAdParts.month}{" "}
                      &nbsp;&nbsp; <strong>Day:</strong> {dobAdParts.day}
                    </>,
                    !getVal("dateOfBirth")
                  )}
                </span>
              </div>
              <div className="grid grid-cols-12">
                <span className="col-span-4 font-bold">Birth Place:</span>
                <span className="col-span-8">
                  <strong>District:</strong> {show("birthDistrict")}
                </span>
              </div>
              <div className="grid grid-cols-12">
                <span className="col-span-4" />
                <span className="col-span-5">
                  <strong>V.D.C./Mun.:</strong> {show("birthMunicipality")}
                </span>
                <span className="col-span-3">
                  <strong>Ward No.:</strong> {show("birthWardNo")}
                </span>
              </div>
              <div className="grid grid-cols-12">
                <span className="col-span-4 font-bold">Permanent Address:</span>
                <span className="col-span-8">
                  <strong>District:</strong> {show("district")}
                </span>
              </div>
              <div className="grid grid-cols-12">
                <span className="col-span-4" />
                <span className="col-span-5">
                  <strong>Mun./Sub-Met.:</strong> {show("municipality")}
                </span>
                <span className="col-span-3">
                  <strong>Ward No.:</strong> {show("wardNo")}
                </span>
              </div>
            </div>

            {/* Statutory Clause */}
            <div className="mb-4 text-[12.5px]">
              <div>This certificate of citizenship has been issued pursuant to Nepali Citizenship Act, 2006.</div>
              <div>
                Type of citizenship: <strong>{show("citizenshipType", "Descent")}</strong>
              </div>
              <div>Signature of certificate holder: Sd.</div>
            </div>

            {/* Thumb Impression Table + Issuing Officer */}
            <div className="grid grid-cols-12 gap-4 items-start mb-5 text-[12.5px]">
              <div className="col-span-5">
                <table className="w-[190px] border-collapse border border-black text-center text-[11.5px]">
                  <tbody>
                    <tr>
                      <td colSpan={2} className="border border-black py-0.5">
                        Thumb Impression
                      </td>
                    </tr>
                    <tr>
                      <td className="border border-black py-0.5 w-1/2">Right</td>
                      <td className="border border-black py-0.5 w-1/2">Left</td>
                    </tr>
                    <tr>
                      <td className="border border-black h-[58px] align-middle">Sd.</td>
                      <td className="border border-black h-[58px] align-middle">Sd.</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div className="col-span-7 space-y-0.5">
                <div className="font-bold">Certificate Issuing Officer&apos;s</div>
                <div>Signature: Sd.</div>
                <div>Name Surname: {show("issuingOfficer")}</div>
                <div>Designation: {show("issuingDesignation")}</div>
                <div>Issued Date: {show("issueDate")}</div>
                <div className="italic">(Seal of certificate issuing officer)</div>
              </div>
            </div>

            <div className="text-[11.5px]">
              If found in lost condition, please handover this certificate to the District Administration Office or Police
              Office nearby you.
            </div>
            <CertificateScheduleTables docType={resolvedDocType} tables={nonEmptyTables} compact />
          </div>
        ) : isMultiPageGeneric ? (
          <div className="print-flow space-y-4">
            {sortedPages.map((pg, idx) => {
              const pageMeta = DOC_META[pg.docType];
              const pageDoubts = findDoubts(pg.fields, [pg], true);
              return (
                <div
                  key={pg.page}
                  className={`print-only-sheet font-cert mx-auto w-[680px] bg-white p-6 text-[#000] text-[13px] ${
                    idx > 0 ? "print-page-break" : ""
                  }`}
                >
                  <div className="text-right text-[11px] mb-2">
                    Page {pg.page} of {sortedPages.length}
                  </div>
                  <div className="text-center border-b-2 border-black pb-3 mb-4">
                    <div className="font-bold text-[15px]">{pageMeta.headerTop}</div>
                    <div className="text-[13px]">{pageMeta.headerSub}</div>
                    {pg.docType === "tax_clearance" && (
                      <div className="italic text-[11.5px]">(Related to Rule 26 of the Income Tax Rules, 2002)</div>
                    )}
                    <div className="font-bold text-[15px] underline mt-1.5">{pageMeta.certTitle}</div>
                  </div>
                  <table className="w-full border-collapse border border-black text-[12.5px]">
                    <tbody>
                      {pg.fields
                        .filter((f) => f.english.trim() || f.nepali.trim())
                        .map((f) => (
                          <tr key={f.key}>
                            <td className="py-1.5 px-2.5 border border-black font-bold w-[40%] align-top">
                              {f.label}
                            </td>
                            <td className="py-1.5 px-2.5 border border-black align-top">{mark(f.key, f.english || "—", false, pageDoubts)}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                  <CertificateScheduleTables docType={pg.docType} tables={pg.tables ?? []} />
                </div>
              );
            })}
          </div>
        ) : (
          <div className="print-only-sheet font-cert mx-auto w-[680px] bg-white p-6 text-[#000] text-[13px]">
            <div className="text-center border-b-2 border-black pb-3 mb-4">
              <div className="font-bold text-[15px]">{meta.headerTop}</div>
              <div className="text-[13px]">{meta.headerSub}</div>
              {resolvedDocType === "tax_clearance" && (
                <div className="italic text-[11.5px]">(Related to Rule 26 of the Income Tax Rules, 2002)</div>
              )}
              <div className="font-bold text-[15px] underline mt-1.5">{meta.certTitle}</div>
            </div>
            <table className="w-full border-collapse border border-black text-[12.5px]">
              <tbody>
                {effectiveFields
                  .filter((f) => f.english.trim() || f.nepali.trim())
                  .map((f) => (
                    <tr key={f.key}>
                      <td className="py-1.5 px-2.5 border border-black font-bold w-[40%] align-top">
                        {f.label}
                      </td>
                      <td className="py-1.5 px-2.5 border border-black align-top">{mark(f.key, f.english || "—")}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
            <CertificateScheduleTables docType={resolvedDocType} tables={nonEmptyTables} />
          </div>
        )}
      </div>
    </div>
  );
};

import React, { useMemo, useState } from "react";
import { Check, Copy, Download, Printer } from "lucide-react";
import { DOC_META, type DocType, type ExtractedField } from "../lib/docMeta";
import type { TableResult } from "../lib/ocrClient";
import { ensureTableCells } from "../lib/table";
import { buildExportFilename, type ExportScope } from "../lib/export";
import {
  mergePageFields,
  resolveDocumentType,
  type CertificatePageInput,
} from "../lib/fieldMerge";
import { BS_UNAMBIGUOUS_YEAR_MIN } from "../lib/nepaliGazetteer";

export { mergePageFields, resolveDocumentType, type CertificatePageInput };

interface CertificatePreviewProps {
  docType: DocType;
  fields: ExtractedField[];
  tables?: TableResult[];
  pages?: CertificatePageInput[];
  pageCount?: number;
  currentPage?: number;
  docName?: string;
  exportScope?: ExportScope;
  hasUnscannedPages?: boolean;
  isPreparingExport?: boolean;
  onPrepareAllPages?: () => Promise<CertificatePageInput[] | null>;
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

export function splitDualDateParts(raw: string): { bs: DateParts; ad: DateParts } {
  const text = raw.trim();
  if (!text) return { bs: EMPTY_DATE_PARTS, ad: EMPTY_DATE_PARTS };

  const parenMatch = text.match(/\(([^)]+)\)/);
  if (parenMatch) {
    const before = text.slice(0, parenMatch.index).trim();
    const inside = parenMatch[1].trim();
    return {
      bs: extractDateParts(before),
      ad: extractDateParts(inside),
    };
  }

  if (/\bA\.?\s*D\.?\b/i.test(text)) {
    return { bs: EMPTY_DATE_PARTS, ad: extractDateParts(text) };
  }
  if (/\bB\.?\s*S\.?\b/i.test(text)) {
    return { bs: extractDateParts(text), ad: EMPTY_DATE_PARTS };
  }

  const parts = extractDateParts(text);
  const yr = parseInt(parts.year, 10);
  if (Number.isFinite(yr) && yr >= BS_UNAMBIGUOUS_YEAR_MIN) {
    return { bs: parts, ad: EMPTY_DATE_PARTS };
  }
  return { bs: EMPTY_DATE_PARTS, ad: parts };
}

function getTranslatedCellText(cell: { text: string; english?: string }): string {
  const en = cell.english?.trim();
  if (en) return en;
  return cell.text?.trim() || "";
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
                    <tr><td>Spouse&apos;s Name, Surname:</td><td>${escapeHtml(getVal("spouseName", "XXX"))}</td><td>C.C. No.:</td></tr>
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
  fallbackTables: TableResult[] = []
): string {
  if (scope === "current" || pages.length <= 1) {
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
  tables?: readonly TableResult[]
): string;
export function buildCertificatePlainText(
  docType: DocType,
  fields: ExtractedField[],
  pagesOrTables?: readonly CertificatePageInput[] | readonly TableResult[],
  scope: ExportScope = "all",
  fallbackTables: readonly TableResult[] = []
): string {
  if (isTableResultArray(pagesOrTables)) {
    return formatSingleCertificatePlainText(docType, fields, pagesOrTables);
  }

  const pages = pagesOrTables as readonly CertificatePageInput[] | undefined;
  if (scope === "current" || !pages || pages.length <= 1) {
    const singleTables = pages?.[0]?.tables ?? fallbackTables;
    return formatSingleCertificatePlainText(docType, fields, singleTables);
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

export const CertificatePreview: React.FC<CertificatePreviewProps> = ({
  docType,
  fields,
  tables = [],
  pages,
  pageCount = 1,
  currentPage = 1,
  docName,
  exportScope = "all",
  hasUnscannedPages = false,
  isPreparingExport = false,
  onPrepareAllPages,
}) => {
  const [copied, setCopied] = useState(false);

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

  const resolvePagesForExport = async (): Promise<CertificatePageInput[] | null> => {
    if (isAllPagesActive && hasUnscannedPages && onPrepareAllPages) {
      return await onPrepareAllPages();
    }
    return sortedPages;
  };

  const handleCopy = async () => {
    const readyPages = await resolvePagesForExport();
    if (readyPages === null) return;
    const text = buildCertificatePlainText(
      docType,
      fields,
      readyPages.length > 0 ? readyPages : undefined,
      isAllPagesActive ? "all" : "current",
      tables
    );
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard write may be blocked if user gesture expired after a long batch scan.
    }
  };

  const handleDownloadDoc = async () => {
    const readyPages = await resolvePagesForExport();
    if (readyPages === null) return;
    const html = buildMultiPageCertificateDocHtml(
      readyPages,
      docType,
      fields,
      isAllPagesActive ? "all" : "current",
      tables
    );

    const blob = new Blob([html], { type: "application/msword" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = docName
      ? buildExportFilename(docName, "doc", isAllPagesActive ? "all" : "current", currentPage)
      : `${resolvedDocType}-translation.doc`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handlePrint = async () => {
    const readyPages = await resolvePagesForExport();
    if (readyPages === null) return;
    if (isAllPagesActive && hasUnscannedPages) {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
    }
    window.print();
  };

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="no-print px-3 py-2 bg-[#EBE5DC] border-b border-[#DFD8CC] flex flex-wrap items-center justify-between gap-1.5">
        <div className="text-[11px] font-medium text-[#4E5563]">
          {isMultiPageCitizenship && (
            <span>Merged from {sortedPages.length} pages</span>
          )}
          {isMultiPageGeneric && (
            <span>Showing {sortedPages.length} of {pageCount} pages</span>
          )}
          {isAllPagesActive && hasUnscannedPages && (
            <span className={isMultiPageCitizenship || isMultiPageGeneric ? "ml-2 text-[#7A2311]" : "text-[#7A2311]"}>
              Export scans remaining pages
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={isPreparingExport}
            onClick={handleCopy}
            className="m3-flat inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#FAF8F5] border border-[#D8D0C5] text-xs font-medium text-[#1B365D] hover:bg-white disabled:opacity-45 cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-[#146C43]" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
          <button
            type="button"
            disabled={isPreparingExport}
            onClick={handleDownloadDoc}
            className="m3-flat inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#DCE5F2] text-xs font-semibold text-[#1B365D] hover:bg-[#CBD8EC] disabled:opacity-45 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Word .doc</span>
          </button>
          <button
            type="button"
            disabled={isPreparingExport}
            onClick={handlePrint}
            className="m3-flat inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#1B365D] text-xs font-semibold text-white hover:bg-[#142847] disabled:opacity-45 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print / PDF</span>
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-3 sm:p-4 bg-[#FAF8F5]">
        {resolvedDocType === "citizenship" ? (
          <div className="print-only-sheet font-cert mx-auto max-w-[680px] bg-white border border-[#DFD8CC] p-6 sm:p-8 text-[#000] text-[13px] leading-[1.48]">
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
                  {getVal("issuingOffice", "District Administration Office")}
                </div>
                <div className="italic text-[12px]">(Office seal)</div>
                <div className="font-bold text-[15px] underline underline-offset-2 mt-1">
                  Nepali Citizenship Certificate
                </div>
              </div>
            </div>

            {/* C.C. No. */}
            <div className="font-bold mb-2">C.C. No.: {getVal("citizenshipNo", "—")}</div>

            {/* Front Section: Photograph Box + Borderless Details */}
            <div className="flex gap-4 items-center mb-4">
              <div className="w-[78px] h-[98px] border border-black flex flex-col items-center justify-center text-[11px] shrink-0">
                <span>Photograph</span>
                <span className="mt-3">Sd.</span>
              </div>
              <div className="flex-1 space-y-0.5 text-[12.5px]">
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Name, Surname:</span>
                  <span className="col-span-5">{getVal("fullName", "—")}</span>
                  <span className="col-span-3">Sex: {getVal("sex", "—")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Birthplace:</span>
                  <span className="col-span-8">District: {getVal("birthDistrict", "—")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4" />
                  <span className="col-span-5">V.D.C./Mun.: {getVal("birthMunicipality", "—")}</span>
                  <span className="col-span-3">Ward No.: {getVal("birthWardNo", "—")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Permanent Residence:</span>
                  <span className="col-span-8">District: {getVal("district", "—")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4" />
                  <span className="col-span-5">Mun./Sub-Met.: {getVal("municipality", "—")}</span>
                  <span className="col-span-3">Ward No.: {getVal("wardNo", "—")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Date of Birth:</span>
                  <span className="col-span-8">
                    Year: {dobBsParts.year} &nbsp;&nbsp; Month: {dobBsParts.month} &nbsp;&nbsp; Day: {dobBsParts.day}
                  </span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Father&apos;s Name, Surname:</span>
                  <span className="col-span-5">{getVal("fatherName", "—")}</span>
                  <span className="col-span-3">C.C. No.: {getVal("fatherCitizenshipNo")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-8">Address: {permAddr || "—"}</span>
                  <span className="col-span-4">Citizenship Type: {getVal("citizenshipType", "Descent")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Mother&apos;s Name, Surname:</span>
                  <span className="col-span-5">{getVal("motherName", "—")}</span>
                  <span className="col-span-3">C.C. No.:</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-8">Address: {permAddr || "—"}</span>
                  <span className="col-span-4">Citizenship Type: {getVal("citizenshipType", "Descent")}</span>
                </div>
                <div className="grid grid-cols-12">
                  <span className="col-span-4">Spouse&apos;s Name, Surname:</span>
                  <span className="col-span-5">{getVal("spouseName", "XXX")}</span>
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
                <span className="col-span-5">{getVal("citizenshipNo", "—")}</span>
                <span className="col-span-3">
                  <strong>Sex:</strong> {getVal("sex", "—")}
                </span>
              </div>
              <div className="grid grid-cols-12">
                <span className="col-span-4 font-bold">Full Name:</span>
                <span className="col-span-8">{getVal("fullName", "—").toUpperCase()}</span>
              </div>
              <div className="grid grid-cols-12">
                <span className="col-span-4 font-bold">Date of Birth (AD):</span>
                <span className="col-span-8">
                  <strong>Year:</strong> {dobAdParts.year} &nbsp;&nbsp; <strong>Month:</strong> {dobAdParts.month} &nbsp;&nbsp;{" "}
                  <strong>Day:</strong> {dobAdParts.day}
                </span>
              </div>
              <div className="grid grid-cols-12">
                <span className="col-span-4 font-bold">Birth Place:</span>
                <span className="col-span-8">
                  <strong>District:</strong> {getVal("birthDistrict", "—")}
                </span>
              </div>
              <div className="grid grid-cols-12">
                <span className="col-span-4" />
                <span className="col-span-5">
                  <strong>V.D.C./Mun.:</strong> {getVal("birthMunicipality", "—")}
                </span>
                <span className="col-span-3">
                  <strong>Ward No.:</strong> {getVal("birthWardNo", "—")}
                </span>
              </div>
              <div className="grid grid-cols-12">
                <span className="col-span-4 font-bold">Permanent Address:</span>
                <span className="col-span-8">
                  <strong>District:</strong> {getVal("district", "—")}
                </span>
              </div>
              <div className="grid grid-cols-12">
                <span className="col-span-4" />
                <span className="col-span-5">
                  <strong>Mun./Sub-Met.:</strong> {getVal("municipality", "—")}
                </span>
                <span className="col-span-3">
                  <strong>Ward No.:</strong> {getVal("wardNo", "—")}
                </span>
              </div>
            </div>

            {/* Statutory Clause */}
            <div className="mb-4 text-[12.5px]">
              <div>This certificate of citizenship has been issued pursuant to Nepali Citizenship Act, 2006.</div>
              <div>
                Type of citizenship: <strong>{getVal("citizenshipType", "Descent")}</strong>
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
                <div>Name Surname: {getVal("issuingOfficer", "—")}</div>
                <div>Designation: {getVal("issuingDesignation", "—")}</div>
                <div>Issued Date: {getVal("issueDate", "—")}</div>
                <div className="italic">(Seal of certificate issuing officer)</div>
              </div>
            </div>

            <div className="text-[11.5px]">
              If found in lost condition, please handover this certificate to the District Administration Office or Police
              Office nearby you.
            </div>
            {nonEmptyTables.length > 0 && (
              <div className="mt-4 space-y-3">
                {nonEmptyTables.map((tbl, idx) => {
                  const cells = ensureTableCells(tbl);
                  const rowCount = Math.max(tbl.rows || 0, tbl.grid.length);
                  return (
                    <div key={idx}>
                      <div className="font-bold text-[12.5px] mb-1">
                        {getScheduleHeading(docType, idx, nonEmptyTables.length)}
                      </div>
                      <table className="w-full border-collapse border border-black text-[11.5px]">
                        <tbody>
                          {Array.from({ length: rowCount }, (_, r) => {
                            const isHeader = r === 0;
                            const rowCells = cells
                              .filter((c) => c.row === r)
                              .sort((a, b) => a.col - b.col);
                            if (!rowCells.length) return null;
                            return (
                              <tr key={r} className={isHeader ? "bg-[#F3EFE8] font-bold" : undefined}>
                                {rowCells.map((cell) => {
                                  const Tag = isHeader ? "th" : "td";
                                  return (
                                    <Tag
                                      key={`${cell.row}-${cell.col}`}
                                      rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                                      colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                                      className="py-1 px-2 border border-black text-left align-top"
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
            )}
          </div>
        ) : isMultiPageGeneric ? (
          <div className="space-y-4">
            {sortedPages.map((pg, idx) => {
              const pageMeta = DOC_META[pg.docType];
              return (
                <div
                  key={pg.page}
                  className={`print-only-sheet font-cert mx-auto max-w-[680px] bg-white border border-[#DFD8CC] p-6 text-[#000] text-[13px] ${
                    idx > 0 ? "print-page-break" : ""
                  }`}
                >
                  <div className="text-right text-[11px] font-semibold text-[#4E5563] mb-2">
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
                            <td className="py-1.5 px-2.5 border border-black align-top">{f.english || "—"}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="print-only-sheet font-cert mx-auto max-w-[680px] bg-white border border-[#DFD8CC] p-6 text-[#000] text-[13px]">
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
                      <td className="py-1.5 px-2.5 border border-black align-top">{f.english || "—"}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
            {nonEmptyTables.length > 0 && (
              <div className="mt-4 space-y-3">
                {nonEmptyTables.map((tbl, idx) => {
                  const cells = ensureTableCells(tbl);
                  const rowCount = Math.max(tbl.rows || 0, tbl.grid.length);
                  return (
                    <div key={idx}>
                      <div className="font-bold text-[13px] mb-1.5">
                        {getScheduleHeading(docType, idx, nonEmptyTables.length)}
                      </div>
                      <table className="w-full border-collapse border border-black text-[12px]">
                        <tbody>
                          {Array.from({ length: rowCount }, (_, r) => {
                            const isHeader = r === 0;
                            const rowCells = cells
                              .filter((c) => c.row === r)
                              .sort((a, b) => a.col - b.col);
                            if (!rowCells.length) return null;
                            return (
                              <tr key={r} className={isHeader ? "bg-[#F3EFE8] font-bold" : undefined}>
                                {rowCells.map((cell) => {
                                  const Tag = isHeader ? "th" : "td";
                                  return (
                                    <Tag
                                      key={`${cell.row}-${cell.col}`}
                                      rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                                      colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                                      className="py-1.5 px-2 border border-black text-left align-top"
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
            )}
          </div>
        )}
      </div>
    </div>
  );
};

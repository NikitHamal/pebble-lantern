import React, { useState } from "react";
import { Check, Copy, Download, Printer } from "lucide-react";
import {
  getDocModule,
  type CertificateLayoutTemplate,
  type CertificateSection,
  type DocType,
  type ExtractedField,
  type StructuredTable,
} from "../lib/docRegistry";

interface CertificatePreviewProps {
  docType: DocType;
  fields: ExtractedField[];
  tables?: StructuredTable[];
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function splitDateParts(raw: string): { year: string; month: string; day: string } {
  const adMatch = raw.match(/\(([^)]+)\)/);
  const target = adMatch ? adMatch[1] : raw;
  const iso = target.match(/(\d{4})[-/.](\d{1,2}|[A-Za-z]{3,})[-/.](\d{1,2})/);
  if (iso) return { year: iso[1], month: iso[2], day: iso[3].padStart(2, "0") };
  const named = target.match(/([A-Za-z]{3,})\s+(\d{1,2}),?\s+(\d{4})/);
  if (named) return { year: named[3], month: named[1], day: named[2].padStart(2, "0") };
  return { year: "—", month: "—", day: "—" };
}

function makeFieldGetter(fields: ExtractedField[]) {
  return (key: string, fallback = "") =>
    fields.find((f) => f.key === key)?.english?.trim() || fallback;
}

function resolveHeaderValues(
  layout: CertificateLayoutTemplate,
  getVal: (key: string, fallback?: string) => string
) {
  const headerSub =
    (layout.headerSubFieldKey ? getVal(layout.headerSubFieldKey) : "") || layout.headerSub;
  const certTitle =
    (layout.certTitleFieldKey ? getVal(layout.certTitleFieldKey) : "") || layout.certTitle;
  return {
    headerTop: layout.headerTop,
    headerSub: headerSub.toUpperCase(),
    statutoryNote: layout.statutoryNote,
    certTitle: certTitle.toUpperCase(),
  };
}

function selectTablesForSection(
  section: Extract<CertificateSection, { type: "table" }>,
  tables: StructuredTable[]
): StructuredTable[] {
  if (section.tableId) {
    return tables.filter((t) => t.id === section.tableId && t.rows.length > 0);
  }
  return tables.filter((t) => t.rows.length > 0);
}

/** Generates Microsoft Word & LibreOffice compatible HTML with inline CSS tables
 *  mirroring the declarative CertificatePreview layout for all 8 document types. */
export function buildCertificateDocHtml(
  docType: DocType,
  fields: ExtractedField[],
  tables: StructuredTable[] = []
): string {
  const mod = getDocModule(docType);
  const layout = mod.certificateLayout;
  const getVal = makeFieldGetter(fields);

  if (layout.mode === "citizenship_official") {
    const dobParts = splitDateParts(getVal("dateOfBirth"));
    const permAddr = [
      getVal("municipality") && getVal("wardNo")
        ? `${getVal("municipality")}-${getVal("wardNo")}`
        : getVal("municipality"),
      getVal("district"),
    ]
      .filter(Boolean)
      .join(", ");

    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Nepali Citizenship Certificate</title></head>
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
          <tr><td>Date of Birth:</td><td colspan="2">Year: ${escapeHtml(dobParts.year)} &nbsp;&nbsp; Month: ${escapeHtml(dobParts.month)} &nbsp;&nbsp; Day: ${escapeHtml(dobParts.day)}</td></tr>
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
      <tr><td style="font-weight:bold;">Date of Birth (AD):</td><td colspan="2"><strong>Year:</strong> ${escapeHtml(dobParts.year)} &nbsp;&nbsp; <strong>Month:</strong> ${escapeHtml(dobParts.month)} &nbsp;&nbsp; <strong>Day:</strong> ${escapeHtml(dobParts.day)}</td></tr>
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
</body></html>`;
  }

  // Declarative Word .doc HTML renderer
  const hdr = resolveHeaderValues(layout, getVal);
  const parts: string[] = [];

  parts.push(`
  <div style="text-align:center;border-bottom:2px solid #000;padding-bottom:10px;margin-bottom:14px;">
    <div style="font-weight:bold;font-size:12pt;letter-spacing:0.4px;">${escapeHtml(hdr.headerTop)}</div>
    <div style="font-weight:bold;font-size:10.5pt;margin-top:2px;">${escapeHtml(hdr.headerSub)}</div>
    ${hdr.statutoryNote ? `<div style="font-style:italic;font-size:9.5pt;margin-top:2px;">${escapeHtml(hdr.statutoryNote)}</div>` : ""}
    <div style="font-weight:bold;font-size:12.5pt;text-decoration:underline;margin-top:8px;">${escapeHtml(hdr.certTitle)}</div>
  </div>`);

  if (layout.metaRow) {
    const leftHtml = layout.metaRow.left
      .map((item) => `<div><strong>${escapeHtml(item.label)}:</strong> ${escapeHtml(getVal(item.key, "—"))}</div>`)
      .join("");
    const rightHtml = layout.metaRow.right
      .map((item) => `<div><strong>${escapeHtml(item.label)}:</strong> ${escapeHtml(getVal(item.key, "—"))}</div>`)
      .join("");
    parts.push(`
  <table style="width:100%;border-collapse:collapse;font-size:10.5pt;margin-bottom:14px;">
    <tr>
      <td style="vertical-align:top;width:50%;">${leftHtml}</td>
      <td style="vertical-align:top;width:50%;text-align:right;">${rightHtml}</td>
    </tr>
  </table>`);
  }

  for (const section of layout.sections) {
    if (section.type === "summary_grid") {
      const rowsHtml: string[] = [];
      for (let i = 0; i < section.items.length; i += 2) {
        const left = section.items[i];
        const right = section.items[i + 1];
        rowsHtml.push(`<tr>
          <td style="padding:4px 8px;width:50%;vertical-align:top;"><strong>${escapeHtml(left.label)}:</strong> ${escapeHtml(getVal(left.key, "—"))}</td>
          <td style="padding:4px 8px;width:50%;vertical-align:top;">${
            right ? `<strong>${escapeHtml(right.label)}:</strong> ${escapeHtml(getVal(right.key, "—"))}` : ""
          }</td>
        </tr>`);
      }
      parts.push(`
  <div style="margin-bottom:16px;">
    ${section.title ? `<div style="font-weight:bold;font-size:10.5pt;margin-bottom:6px;">${escapeHtml(section.title)}</div>` : ""}
    <table style="width:100%;border-collapse:collapse;font-size:10.5pt;${
      section.boxed ? "border:1px solid #000;background-color:#FAFAFA;" : ""
    }">
      ${rowsHtml.join("")}
    </table>
  </div>`);
    } else if (section.type === "kv_table") {
      const targetFields = section.keys
        ? section.keys
            .map((k) => fields.find((f) => f.key === k))
            .filter((f): f is ExtractedField => Boolean(f))
        : fields.filter((f) => f.english.trim() || f.nepali.trim());
      if (targetFields.length > 0) {
        const kvRows = targetFields
          .map(
            (f) =>
              `<tr><td style="padding:6px 10px;border:1px solid #000;font-weight:bold;width:38%;vertical-align:top;">${escapeHtml(f.label)}</td><td style="padding:6px 10px;border:1px solid #000;vertical-align:top;">${escapeHtml(f.english || "—")}</td></tr>`
          )
          .join("");
        parts.push(`
  <div style="margin-bottom:16px;">
    ${section.title ? `<div style="font-weight:bold;font-size:10.5pt;margin-bottom:6px;">${escapeHtml(section.title)}</div>` : ""}
    <table style="width:100%;border-collapse:collapse;font-size:10.5pt;">
      ${kvRows}
    </table>
  </div>`);
      }
    } else if (section.type === "table") {
      const matched = selectTablesForSection(section, tables);
      for (const tbl of matched) {
        const thead = tbl.columns
          .map(
            (col) =>
              `<th style="border:1px solid #000;padding:6px 8px;background-color:#F3F4F6;font-weight:bold;text-align:${col.align || "left"};">${escapeHtml(col.label)}</th>`
          )
          .join("");
        const tbody = tbl.rows
          .map(
            (row) =>
              `<tr>${tbl.columns
                .map(
                  (col) =>
                    `<td style="border:1px solid #000;padding:6px 8px;text-align:${col.align || "left"};">${escapeHtml(row[col.key] ?? "—")}</td>`
                )
                .join("")}</tr>`
          )
          .join("");
        parts.push(`
  <div style="margin-bottom:18px;">
    <div style="font-weight:bold;font-size:10.5pt;margin-bottom:6px;">${escapeHtml(section.title || tbl.title)}</div>
    <table style="width:100%;border-collapse:collapse;font-size:10.5pt;">
      <thead><tr>${thead}</tr></thead>
      <tbody>${tbody}</tbody>
    </table>
  </div>`);
      }
    } else if (section.type === "clause") {
      parts.push(`<div style="font-size:10.5pt;margin-bottom:16px;">${escapeHtml(section.text)}</div>`);
    }
  }

  if (layout.authorityBlock) {
    const auth = layout.authorityBlock;
    parts.push(`
  <table style="width:100%;border-collapse:collapse;margin-top:20px;font-size:10.5pt;">
    <tr>
      <td style="width:50%;vertical-align:bottom;">
        <div style="width:76px;height:76px;border:1px dashed #000;border-radius:50%;text-align:center;line-height:76px;font-size:8.5pt;text-transform:uppercase;">${escapeHtml(auth.sealLabel)}</div>
      </td>
      <td style="width:50%;vertical-align:bottom;text-align:right;line-height:1.5;">
        <div style="font-weight:bold;">${escapeHtml(auth.officerHeading)}</div>
        <div style="margin-top:8px;">${escapeHtml(auth.signatureText || "Signature: Sd.")}</div>
        <div style="display:inline-block;border-top:1px solid #000;padding-top:3px;margin-top:4px;font-weight:bold;">${escapeHtml(auth.officerTitle)}</div>
      </td>
    </tr>
  </table>`);
  }

  if (layout.footerNote) {
    parts.push(`<div style="font-size:9.5pt;margin-top:14px;">${escapeHtml(layout.footerNote)}</div>`);
  }

  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(hdr.certTitle)}</title></head>
<body style="font-family:'Times New Roman',Georgia,serif;max-width:720px;margin:28px auto;color:#000;font-size:11pt;line-height:1.45;">
${parts.join("\n")}
</body></html>`;
}

export const CertificatePreview: React.FC<CertificatePreviewProps> = ({
  docType,
  fields,
  tables = [],
}) => {
  const [copied, setCopied] = useState(false);
  const mod = getDocModule(docType);
  const layout = mod.certificateLayout;
  const getVal = makeFieldGetter(fields);

  const dobParts = splitDateParts(getVal("dateOfBirth"));
  const permAddr = [
    getVal("municipality") && getVal("wardNo")
      ? `${getVal("municipality")}-${getVal("wardNo")}`
      : getVal("municipality"),
    getVal("district"),
  ]
    .filter(Boolean)
    .join(", ");

  const buildPlainText = () => {
    const hdr = resolveHeaderValues(layout, getVal);
    const lines: string[] = [
      hdr.headerTop,
      hdr.headerSub,
      ...(hdr.statutoryNote ? [hdr.statutoryNote] : []),
      hdr.certTitle,
      "",
      ...fields.filter((f) => f.english.trim()).map((f) => `${f.label}: ${f.english}`),
    ];
    for (const tbl of tables) {
      if (!tbl.rows.length) continue;
      lines.push("", tbl.title);
      lines.push(tbl.columns.map((c) => c.label).join(" | "));
      for (const row of tbl.rows) {
        lines.push(tbl.columns.map((c) => row[c.key] ?? "—").join(" | "));
      }
    }
    return lines.join("\n");
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(buildPlainText());
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  const handleDownloadDoc = () => {
    const html = buildCertificateDocHtml(docType, fields, tables);
    const blob = new Blob([html], { type: "application/msword" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${docType}-translation.doc`;
    a.click();
  };

  const alignClass = (align?: "left" | "right" | "center") =>
    align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left";

  const hdr = resolveHeaderValues(layout, getVal);

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="no-print px-3 py-2 bg-[#EBE5DC] border-b border-[#DFD8CC] flex items-center justify-end gap-1.5">
        <button
          type="button"
          onClick={handleCopy}
          className="m3-flat inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#FAF8F5] border border-[#D8D0C5] text-xs font-medium text-[#1B365D] hover:bg-white cursor-pointer"
        >
          {copied ? <Check className="w-3.5 h-3.5 text-[#146C43]" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
        <button
          type="button"
          onClick={handleDownloadDoc}
          className="m3-flat inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#DCE5F2] text-xs font-semibold text-[#1B365D] hover:bg-[#CBD8EC] cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Word .doc</span>
        </button>
        <button
          type="button"
          onClick={() => window.print()}
          className="m3-flat inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[#1B365D] text-xs font-semibold text-white hover:bg-[#142847] cursor-pointer"
        >
          <Printer className="w-3.5 h-3.5" />
          <span>Print / PDF</span>
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 sm:p-4 bg-[#FAF8F5]">
        {layout.mode === "citizenship_official" ? (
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

            <div className="font-bold mb-2">C.C. No.: {getVal("citizenshipNo", "—")}</div>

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
                    Year: {dobParts.year} &nbsp;&nbsp; Month: {dobParts.month} &nbsp;&nbsp; Day: {dobParts.day}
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
                  <strong>Year:</strong> {dobParts.year} &nbsp;&nbsp; <strong>Month:</strong> {dobParts.month} &nbsp;&nbsp;{" "}
                  <strong>Day:</strong> {dobParts.day}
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

            <div className="mb-4 text-[12.5px]">
              <div>This certificate of citizenship has been issued pursuant to Nepali Citizenship Act, 2006.</div>
              <div>
                Type of citizenship: <strong>{getVal("citizenshipType", "Descent")}</strong>
              </div>
              <div>Signature of certificate holder: Sd.</div>
            </div>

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
          </div>
        ) : (
          <article
            data-purpose="certificate-sheet"
            className="print-only-sheet font-cert mx-auto max-w-[720px] bg-white border border-[#DFD8CC] px-6 sm:px-8 py-6 sm:py-7 text-[#000] text-[13px] leading-[1.48]"
          >
            {/* Centered Official Header */}
            <div className="text-center">
              <h1 className="text-[14.5px] font-bold tracking-wide uppercase">{hdr.headerTop}</h1>
              <p className="text-[13px] font-semibold uppercase mt-0.5">{hdr.headerSub}</p>
              {hdr.statutoryNote && <p className="text-[11.5px] italic mt-0.5">{hdr.statutoryNote}</p>}
              <h2 className="text-[14.5px] font-bold uppercase underline underline-offset-4 mt-2.5 tracking-wide">
                {hdr.certTitle}
              </h2>
              <hr className="border-t-2 border-black mt-3 mb-4" />
            </div>

            {/* Optional Top Metadata Row */}
            {layout.metaRow && (
              <div className="flex flex-wrap items-start justify-between gap-2 text-[12.5px] mb-4 leading-relaxed">
                <div>
                  {layout.metaRow.left.map((item) => (
                    <div key={item.key}>
                      <span className="font-bold">{item.label}:</span> {getVal(item.key, "—")}
                    </div>
                  ))}
                </div>
                <div className="text-right">
                  {layout.metaRow.right.map((item) => (
                    <div key={item.key}>
                      <span className="font-bold">{item.label}:</span> {getVal(item.key, "—")}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Declarative Sections */}
            {layout.sections.map((section, idx) => {
              if (section.type === "summary_grid") {
                return (
                  <div key={`sec-${idx}`} className="mb-5">
                    {section.title && <h3 className="text-[12.5px] font-bold mb-1.5">{section.title}</h3>}
                    <div
                      className={
                        section.boxed
                          ? "border border-black/80 bg-[#FAFAFA] px-4 py-3 text-[12.5px]"
                          : "text-[12.5px]"
                      }
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-y-1.5 gap-x-6">
                        {section.items.map((item) => (
                          <div key={item.key}>
                            <span className="font-bold">{item.label}:</span> {getVal(item.key, "—")}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              }

              if (section.type === "kv_table") {
                const targetFields = section.keys
                  ? section.keys
                      .map((k) => fields.find((f) => f.key === k))
                      .filter((f): f is ExtractedField => Boolean(f))
                  : fields.filter((f) => f.english.trim() || f.nepali.trim());
                if (!targetFields.length) return null;
                return (
                  <div key={`sec-${idx}`} className="mb-5">
                    {section.title && <h3 className="text-[12.5px] font-bold mb-1.5">{section.title}</h3>}
                    <table className="w-full border-collapse border border-black text-[12.5px]">
                      <tbody>
                        {targetFields.map((f) => (
                          <tr key={f.key}>
                            <td className="py-1.5 px-2.5 border border-black font-bold w-[38%] align-top">
                              {f.label}
                            </td>
                            <td className="py-1.5 px-2.5 border border-black align-top">
                              {f.english || "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              }

              if (section.type === "table") {
                const matched = selectTablesForSection(section, tables);
                if (!matched.length) return null;
                return (
                  <div key={`sec-${idx}`} className="mb-6 space-y-4">
                    {matched.map((tbl) => (
                      <div key={tbl.id} className="overflow-x-auto">
                        <h3 className="text-[12.5px] font-bold mb-2">{section.title || tbl.title}</h3>
                        <table className="w-full border-collapse border border-black text-[12px]">
                          <thead>
                            <tr className="bg-gray-100">
                              {tbl.columns.map((col) => (
                                <th
                                  key={col.key}
                                  className={`border border-black px-3 py-1.5 font-bold ${alignClass(col.align)}`}
                                >
                                  {col.label}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {tbl.rows.map((row, rIdx) => (
                              <tr key={`${tbl.id}-r-${rIdx}`}>
                                {tbl.columns.map((col) => (
                                  <td
                                    key={col.key}
                                    className={`border border-black px-3 py-1.5 ${alignClass(col.align)} ${
                                      col.key === "status" ? "font-semibold" : ""
                                    }`}
                                  >
                                    {row[col.key] ?? "—"}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ))}
                  </div>
                );
              }

              if (section.type === "clause") {
                return (
                  <p key={`sec-${idx}`} className="text-[12.5px] mb-5">
                    {section.text}
                  </p>
                );
              }

              return null;
            })}

            {/* Bottom Authority Block (Circular Office Seal + Authorized Officer) */}
            {layout.authorityBlock && (
              <div className="flex items-end justify-between pt-3 text-[12.5px]">
                <div className="flex flex-col items-center">
                  <div className="w-20 h-20 rounded-full border border-dashed border-black/70 flex items-center justify-center text-center text-[10px] uppercase tracking-wider text-black/70 px-2">
                    {layout.authorityBlock.sealLabel}
                  </div>
                </div>
                <div className="text-right leading-relaxed">
                  <div className="font-bold">{layout.authorityBlock.officerHeading}</div>
                  <div className="mt-2">{layout.authorityBlock.signatureText || "Signature: Sd."}</div>
                  <div className="border-t border-black pt-1 mt-1 font-semibold">
                    {layout.authorityBlock.officerTitle}
                  </div>
                </div>
              </div>
            )}

            {layout.footerNote && <div className="text-[11.5px] mt-4">{layout.footerNote}</div>}
          </article>
        )}
      </div>
    </div>
  );
};

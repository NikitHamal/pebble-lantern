import React, { useState } from "react";
import { Check, Copy, Download, FileCode2, FileText, Printer } from "lucide-react";
import { DOC_META, type DocType, type ExtractedField } from "../lib/docParsers";

interface CertificatePreviewProps {
  docType: DocType;
  fields: ExtractedField[];
}

export const CertificatePreview: React.FC<CertificatePreviewProps> = ({ docType, fields }) => {
  const [copied, setCopied] = useState(false);
  const meta = DOC_META[docType];

  const getVal = (key: string, fallback = "—") => {
    const v = fields.find((f) => f.key === key)?.english?.trim();
    return v || fallback;
  };
  const hasVal = (key: string) => !!fields.find((f) => f.key === key)?.english?.trim();

  const buildPlainText = () => {
    const lines = [
      meta.headerTop,
      meta.headerSub,
      meta.certTitle,
      "(English Translation from Original Nepali Document)",
      "",
      ...fields.filter((f) => f.english.trim()).map((f) => `${f.label}: ${f.english}`),
      "",
      ...(docType === "citizenship"
        ? [
            `This certificate of citizenship has been issued pursuant to Nepali Citizenship Act, 2006. Type of citizenship: ${getVal("citizenshipType", "Descent")}.`,
            `Certificate Issuing Officer: ${getVal("issuingOfficer")} (${getVal("issuingDesignation")}), Issued Date: ${getVal("issueDate")}`,
            "If found in lost condition, please handover this certificate to the District Administration Office or Police Office nearby you.",
            "",
          ]
        : []),
      "CERTIFICATION OF TRANSLATION",
      "Certified to be a true and faithful English translation of the original Nepali document presented.",
    ];
    return lines.join("\n");
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(buildPlainText());
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadJson = () => {
    const payload = {
      documentType: docType,
      title: meta.title,
      generatedAt: new Date().toISOString(),
      fields: Object.fromEntries(
        fields.map((f) => [f.key, { label: f.label, nepali: f.nepali, english: f.english, snapped: !!f.snapped }])
      ),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${docType}-translation.json`;
    a.click();
  };

  const handleDownloadDoc = () => {
    const rowsHtml = fields
      .filter((f) => f.english.trim())
      .map(
        (f) =>
          `<tr><td style="padding:7px 10px;border:1px solid #333;font-weight:bold;width:40%;background:#f7f7f7;">${f.label}</td><td style="padding:7px 10px;border:1px solid #333;">${f.english}</td></tr>`
      )
      .join("");

    const extraBlock =
      docType === "citizenship"
        ? `<div style="margin-top:18px;border:1.5px solid #222;padding:12px 14px;font-size:10.5pt;">
             <div style="font-weight:bold;text-align:center;margin-bottom:8px;">Government of Nepal has issued this Citizenship Certificate with following details.</div>
             <table style="width:100%;border-collapse:collapse;font-size:10.5pt;">
               <tr><td style="padding:4px 6px;"><strong>Citizenship Certificate No.:</strong> ${getVal("citizenshipNo")}</td><td style="padding:4px 6px;"><strong>Sex:</strong> ${getVal("sex")}</td></tr>
               <tr><td colspan="2" style="padding:4px 6px;"><strong>Full Name:</strong> ${getVal("fullName").toUpperCase()}</td></tr>
               <tr><td colspan="2" style="padding:4px 6px;"><strong>Date of Birth:</strong> ${getVal("dateOfBirth")}</td></tr>
               <tr><td colspan="2" style="padding:4px 6px;"><strong>Birth Place:</strong> District: ${getVal("birthDistrict")}, ${getVal("birthMunicipality")}, Ward No.: ${getVal("birthWardNo")}</td></tr>
               <tr><td colspan="2" style="padding:4px 6px;"><strong>Permanent Address:</strong> District: ${getVal("district")}, ${getVal("municipality")}, Ward No.: ${getVal("wardNo")}</td></tr>
             </table>
           </div>
           <p style="margin-top:14px;font-size:10pt;">This certificate of citizenship has been issued pursuant to Nepali Citizenship Act, 2006. Type of citizenship: <strong>${getVal("citizenshipType", "Descent")}</strong>.</p>
           <table style="width:100%;margin-top:14px;font-size:10pt;">
             <tr>
               <td style="width:50%;vertical-align:top;">Signature of certificate holder: Sd.<br/>Thumb Impression: Right [Sd.] &nbsp; Left [Sd.]</td>
               <td style="width:50%;vertical-align:top;"><strong>Certificate Issuing Officer&apos;s</strong><br/>Signature: Sd.<br/>Name, Surname: ${getVal("issuingOfficer")}<br/>Designation: ${getVal("issuingDesignation")}<br/>Issued Date: ${getVal("issueDate")}<br/><em>(Seal of certificate issuing officer)</em></td>
             </tr>
           </table>
           <p style="margin-top:12px;font-size:9pt;font-style:italic;text-align:center;">If found in lost condition, please handover this certificate to the District Administration Office or Police Office nearby you.</p>`
        : docType === "tax_clearance"
        ? `<p style="margin-top:14px;font-size:9.5pt;"><strong>P.S.:</strong> This certificate has been issued on the basis of the income return and details submitted by the taxpayer. Electronic verification is subject to official records of the issuing office.</p>`
        : "";

    const subHeader =
      docType === "citizenship" && hasVal("issuingOffice")
        ? `Ministry of Home Affairs<br/>${getVal("issuingOffice")}`
        : docType === "tax_clearance"
        ? `Ministry of Finance · Inland Revenue Department<br/><em>(Related to Rule 26 of the Income Tax Rules, 2002)</em>`
        : meta.headerSub;

    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${meta.certTitle}</title></head>
      <body style="font-family:'Times New Roman',Georgia,serif;max-width:720px;margin:28px auto;color:#111;line-height:1.45;">
        <div style="text-align:center;border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:16px;">
          <div style="font-size:9.5pt;font-style:italic;margin-bottom:4px;">(Coat of Arms of Nepal)</div>
          <div style="font-size:12pt;letter-spacing:1.2px;font-weight:bold;">${meta.headerTop}</div>
          <div style="font-size:10.5pt;margin-top:2px;">${subHeader}</div>
          <div style="font-size:9.5pt;font-style:italic;margin-top:2px;">(Office Seal)</div>
          <div style="font-size:14.5pt;font-weight:bold;margin-top:8px;text-decoration:underline;">${meta.certTitle}</div>
        </div>
        <table style="width:100%;border-collapse:collapse;font-size:10.5pt;">${rowsHtml}</table>
        ${extraBlock}
        <div style="margin-top:24px;padding-top:12px;border-top:1px dashed #666;font-size:9.5pt;">
          <strong>Translator&apos;s Certification:</strong> I hereby certify that the above is a true, accurate, and complete English translation of the original Nepali document presented to me.
          <div style="margin-top:28px;display:flex;justify-content:space-between;">
            <span>Signature &amp; Seal of Authorized Translator</span>
            <span>Date: ${new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })}</span>
          </div>
        </div>
      </body></html>`;
    const blob = new Blob([html], { type: "application/msword" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${docType}-official-translation.doc`;
    a.click();
  };

  return (
    <div className="flex flex-col h-full bg-white rounded-[28px] border border-[#E6DFD3] shadow-[0_2px_16px_rgba(29,53,87,0.05)] overflow-hidden">
      {/* Toolbar */}
      <div className="no-print px-4 py-3 bg-[#F4F0E8]/70 border-b border-[#EAE3D7] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-[#FDE4DC] text-[#C84B31]">
            <FileText className="w-4 h-4" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-[#1D3557] leading-tight">Official Translation</h2>
            <p className="text-[11px] text-[#666A73] leading-tight">Notarization-Ready Standard Format</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleCopy}
            className="m3-spring inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#EAE5DD] text-[#2A2E37] text-xs font-medium hover:bg-[#DDD6C9] cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-[#177245]" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
          <button
            type="button"
            onClick={handleDownloadJson}
            className="m3-spring inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#EAE5DD] text-[#2A2E37] text-xs font-medium hover:bg-[#DDD6C9] cursor-pointer"
          >
            <FileCode2 className="w-3.5 h-3.5" />
            <span>JSON</span>
          </button>
          <button
            type="button"
            onClick={handleDownloadDoc}
            className="m3-spring inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-[#D8E4F8] text-[#0D213F] text-xs font-semibold hover:bg-[#C6D8F5] cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Word .doc</span>
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="m3-spring inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#1D3557] text-white text-xs font-semibold hover:bg-[#152843] shadow-sm cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print / PDF</span>
          </button>
        </div>
      </div>

      {/* Official Certificate Sheet */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-5 bg-[#FAF8F4]">
        <div className="print-only-sheet font-cert mx-auto max-w-[640px] bg-white border border-[#D8D1C4] rounded-2xl shadow-sm p-6 sm:p-8 text-[#111]">
          {/* Official Header */}
          <div className="text-center border-b-2 border-[#1D3557] pb-4 mb-5">
            <div className="text-[10px] italic text-[#666] mb-1">(Coat of Arms of Nepal)</div>
            <div className="text-[11px] font-sans font-bold tracking-[0.2em] uppercase text-[#C84B31]">
              {meta.headerTop}
            </div>
            <div className="text-[11px] font-sans font-semibold tracking-wide uppercase text-[#1D3557] mt-0.5">
              {docType === "citizenship" && hasVal("issuingOffice")
                ? `MINISTRY OF HOME AFFAIRS · ${getVal("issuingOffice").toUpperCase()}`
                : meta.headerSub}
            </div>
            {docType === "tax_clearance" && (
              <div className="text-[11px] italic text-[#555] mt-0.5">
                (Related to Rule 26 of the Income Tax Rules, 2002)
              </div>
            )}
            <div className="text-[10px] italic text-[#666] mt-0.5">(Office Seal)</div>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#111] mt-2.5 underline underline-offset-4 decoration-[#1D3557]/40">
              {meta.certTitle}
            </h1>
          </div>

          {/* Context Intro Paragraph for Tax Clearance */}
          {docType === "tax_clearance" && (
            <p className="text-sm leading-relaxed mb-4 text-justify">
              Whereas you, <strong>{getVal("applicantName")}</strong>, residing in{" "}
              <strong>{getVal("municipality")}</strong>, District <strong>{getVal("district")}</strong>
              {hasVal("panNo") ? (
                <>
                  , holding Permanent Account No. <strong>{getVal("panNo")}</strong>
                </>
              ) : null}
              , have duly settled all applicable taxes for the fiscal year(s){" "}
              <strong>{getVal("fiscalYear")}</strong> with no outstanding tax liabilities as of the date of
              issuance.
            </p>
          )}

          {/* Structured Official Table */}
          <div className="overflow-hidden rounded-lg border border-[#2C3E50]/30">
            <table className="w-full border-collapse text-[13px]">
              <tbody>
                {fields
                  .filter((f) => f.english.trim() || f.nepali.trim())
                  .map((f, idx) => (
                    <tr
                      key={f.key}
                      className={idx % 2 === 0 ? "bg-[#FAF9F6]" : "bg-white"}
                    >
                      <td className="py-2 px-3 border-b border-r border-[#2C3E50]/20 font-semibold text-[#1D3557] w-[42%] align-top">
                        {f.label}
                      </td>
                      <td className="py-2 px-3 border-b border-[#2C3E50]/20 text-[#111] align-top">
                        <div className="font-semibold">{f.english || "—"}</div>
                        {f.nepali && (
                          <div className="font-ne text-[11px] text-[#6A6E78] mt-0.5">{f.nepali}</div>
                        )}
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>

          {/* Citizenship Back-Side Summary Box & Statutory Footer */}
          {docType === "citizenship" && (
            <div className="mt-5 space-y-3 text-xs text-[#222]">
              <div className="rounded-lg border border-[#1D3557]/40 bg-[#FAF9F6] p-3.5">
                <div className="font-semibold text-center text-[#1D3557] mb-2">
                  Government of Nepal has issued this Citizenship Certificate with following details.
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[12px]">
                  <div><strong>C.C. No.:</strong> {getVal("citizenshipNo")}</div>
                  <div><strong>Sex:</strong> {getVal("sex")}</div>
                  <div className="col-span-2"><strong>Full Name:</strong> {getVal("fullName").toUpperCase()}</div>
                  <div className="col-span-2"><strong>Date of Birth:</strong> {getVal("dateOfBirth")}</div>
                  <div className="col-span-2">
                    <strong>Birth Place:</strong> District: {getVal("birthDistrict")}, {getVal("birthMunicipality")}, Ward No.: {getVal("birthWardNo")}
                  </div>
                  <div className="col-span-2">
                    <strong>Permanent Address:</strong> District: {getVal("district")}, {getVal("municipality")}, Ward No.: {getVal("wardNo")}
                  </div>
                </div>
              </div>

              <p className="leading-relaxed">
                This certificate of citizenship has been issued pursuant to <strong>Nepali Citizenship Act, 2006</strong>.
                Type of citizenship: <strong>{getVal("citizenshipType", "Descent")}</strong>.
              </p>

              <div className="grid grid-cols-2 gap-4 pt-1 border-t border-[#E6DFD3]">
                <div className="space-y-1">
                  <div><strong>Signature of certificate holder:</strong> Sd.</div>
                  <div><strong>Thumb Impression:</strong> Right [Sd.] · Left [Sd.]</div>
                </div>
                <div className="space-y-0.5">
                  <div className="font-semibold text-[#1D3557]">Certificate Issuing Officer&apos;s</div>
                  <div>Signature: Sd. · Name: {getVal("issuingOfficer")}</div>
                  <div>Designation: {getVal("issuingDesignation")}</div>
                  <div>Issued Date: {getVal("issueDate")}</div>
                  <div className="italic text-[11px] text-[#666]">(Seal of certificate issuing officer)</div>
                </div>
              </div>

              <p className="text-[11px] italic text-[#555] text-center pt-1">
                If found in lost condition, please handover this certificate to the District Administration Office or Police Office nearby you.
              </p>
            </div>
          )}

          {/* Tax Clearance P.S. */}
          {docType === "tax_clearance" && (
            <p className="mt-4 text-[11px] text-[#444] leading-relaxed">
              <strong>P.S.:</strong> This certificate has been issued on the basis of the income return and details
              submitted by the taxpayer and is subject to verification against official revenue records.
            </p>
          )}

          {/* Official Footer & Translator Certification */}
          <div className="mt-6 pt-4 border-t border-dashed border-[#B9B2A6] text-xs text-[#333] space-y-4">
            <p className="leading-relaxed">
              <strong>Translator&apos;s Attestation:</strong> Certified that the foregoing is a true, faithful,
              and format-preserving English translation of the original Nepali{" "}
              <em>{meta.title}</em> examined.
            </p>
            <div className="grid grid-cols-2 gap-6 pt-5">
              <div>
                <div className="border-t border-[#333] pt-1.5 font-semibold">Authorized Translator / Notary</div>
                <div className="text-[11px] text-[#666]">Name, License No. &amp; Official Seal</div>
              </div>
              <div className="text-right">
                <div className="border-t border-[#333] pt-1.5 font-semibold">Date of Translation</div>
                <div className="text-[11px] text-[#666]">
                  {new Date().toLocaleDateString("en-US", {
                    year: "numeric",
                    month: "long",
                    day: "numeric",
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

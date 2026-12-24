/* Reads the printed layouts of land ownership certificates and municipal tax receipts. Their tables
   repeat words of the field labels ("वडा नं.", "नाम थर", "जम्मा"), so each value is taken from the
   place where that paper prints it. Anything that does not look like the field's value is left out. */
import { neDigitsToAscii } from "./nepaliGazetteer";
import type { LineResult } from "./ocrClient";

export interface Reading {
  value: string;
  line: LineResult | null;
}

const D = "०-९0-9";
const NONE: Reading = { value: "", line: null };
const tidy = (s: string) => s.replace(/^[\s:：\-–—.।,/]+|[\s:：\-–—।,/]+$/g, "").replace(/\s+/g, " ");
const midY = (l: LineResult) => l.box[1] + l.box[3] / 2;
const midX = (l: LineResult) => l.box[0] + l.box[2] / 2;

/** Amounts end in two decimals after a dot, or after a danda in some offices ("६००।००"). */
const AMOUNT = new RegExp(`(?:[${D}]{1,3}(?:,[${D}]{2,3})+|[${D}]+)(?:\\s*[.।|][${D}]{1,2})?(?![${D}])`);

export function readAmount(text: string): string {
  const m = text.match(AMOUNT);
  return m ? m[0].replace(/\s*[।|]/, ".") : "";
}

export function readFiscalYear(text: string): string {
  const m = text.match(new RegExp(`(?<![${D}])[२2][०0][${D}]{2}\\s*[/.\\-]\\s*[${D}]{2,4}(?![${D}/.\\-])`));
  return m ? m[0].replace(/\s+/g, "") : "";
}

function pick(lines: readonly LineResult[], pattern: RegExp, clean = tidy): Reading {
  for (const line of lines) {
    const m = line.text.match(pattern);
    const value = m?.[1] ? clean(m[1]) : "";
    if (value) return { value, line };
  }
  return NONE;
}

/** The text after a label, in the label's own box or in the boxes right of it on the same row. */
function besideLabel(lines: readonly LineResult[], label: RegExp): Reading {
  for (const line of lines) {
    const m = line.text.match(label);
    if (!m || m.index === undefined) continue;
    const inline = tidy(line.text.slice(m.index + m[0].length));
    if (inline) return { value: inline, line };
    const next = lines
      .filter((l) => l !== line && l.box[0] > line.box[0] && Math.abs(midY(l) - midY(line)) < 0.5 * Math.max(line.box[3], l.box[3]))
      .sort((a, b) => a.box[0] - b.box[0])
      .find((l) => tidy(l.text));
    if (next) return { value: tidy(next.text), line: next };
  }
  return NONE;
}

/** Boxes of a table column between its header and the row where the table ends. */
function underHeader(lines: readonly LineResult[], header: LineResult, top: number, bottom: number): LineResult[] {
  const [x, , w] = header.box;
  return lines
    .filter((l) => midY(l) > top && midY(l) < bottom && midX(l) > x - w * 0.12 && midX(l) < x + w * 1.12)
    .sort((a, b) => midY(a) - midY(b) || a.box[0] - b.box[0]);
}

export interface LandCertificate {
  owner: Reading;
  father: Reading;
  district: Reading;
  municipality: Reading;
  ward: Reading;
  sheet: Reading;
  kitta: Reading;
  area: Reading;
  landType: Reading;
}

const LOCAL_LEVEL = "गा\\.?\\s*[बव]ि\\.?\\s*स\\.?\\s*/?\\s*न\\.?\\s*पा\\.?";

/** The computer-printed certificate: the owner's block above, one table row per plot below. */
export function readLandCertificate(lines: readonly LineResult[]): LandCertificate {
  const owner = besideLabel(lines, /जग्गाधनीको\s*नाम\s*थर?\s*[:：\-–\s]*/);
  owner.value = tidy(owner.value.replace(new RegExp(`\\s*(?:र\\s*)?${LOCAL_LEVEL}.*$`), ""));
  // The certificate states the father, the husband or both under this one label.
  const father = besideLabel(lines, /(?:पिता|[बव]ा[बव]ु)(?:\s*\/\s*पति)?को\s*नाम\s*[/:：\-–\s]*/);
  const district = pick(lines, /जिल्ला\s*[:：\-–]+\s*([\u0900-\u0963]{2,20})/);

  const kittaHeader = lines.find((l) => /^कित्ता\s*नं?\.?$/.test(l.text.trim()));
  const none = { municipality: NONE, ward: NONE, sheet: NONE, kitta: NONE, area: NONE, landType: NONE };
  if (!kittaHeader) return { owner, father, district, ...none };

  const headerY = midY(kittaHeader);
  const near = (l: LineResult) => Math.abs(midY(l) - headerY) < kittaHeader.box[3] * 2;
  const header = (re: RegExp) => lines.find((l) => near(l) && re.test(l.text));
  const total = lines.find((l) => /^जम्मा\s*क्षेत्रफल/.test(l.text.trim()) && midY(l) > headerY);
  const headers = lines.filter((l) => near(l) && /नक्सा\s*सिट|वर्ग|कित्ता|गा\.?\s*[बव]ि|विवरण|मोठ/.test(l.text));
  const top = Math.max(...headers.map((l) => l.box[1] + l.box[3])) - 2;
  const bottom = total ? total.box[1] : top + kittaHeader.box[3] * 12;
  const column = (re: RegExp, accept: (s: string) => boolean): LineResult[] => {
    const head = header(re);
    return head ? underHeader(lines, head, top, bottom).filter((l) => accept(l.text.trim())) : [];
  };
  const joined = (rows: LineResult[], sep = ", "): Reading =>
    rows.length ? { value: [...new Set(rows.map((l) => tidy(l.text)))].join(sep), line: rows[0] } : NONE;

  const place = column(/^गा\.?\s*[बवल]ि\.?\s*स/, (s) => /^[\u0900-\u0963.\s]{3,}$/.test(s));
  const number = new RegExp(`^[${D}]{1,2}$`);
  const wardColumn = column(/^[बव]डा\s*नं/, () => true);
  const kitta = column(/^कित्ता\s*नं/, (s) => new RegExp(`^[${D}]{1,6}(?:/[${D}]+)?$`).test(s));
  const tuple = new RegExp(`^[${D}]+(?:-[${D}]+){2,3}$`);
  const metric = new RegExp(`^[${D},]+\\.[${D}]+$`);
  const areaCells = column(/क्षेत्रफल/, (s) => tuple.test(s) || metric.test(s));
  const areaRows: string[] = [];
  for (const cell of areaCells) {
    const text = cell.text.trim();
    const last = areaRows.length - 1;
    if (metric.test(text) && last >= 0 && tuple.test(areaRows[last])) areaRows[last] += ` ${text}`;
    else areaRows.push(text);
  }
  const grade = column(/^कि\.?\s*सि?म/, (s) => /^[\u0900-\u0963\s]{2,}$/.test(s));

  return {
    owner,
    father,
    district,
    municipality: joined(place),
    ward: joined(wardColumn.filter((l) => number.test(l.text.trim()))),
    sheet: joined(wardColumn.filter((l) => /^[\u0900-\u0963०-९0-9]{1,4}$/.test(l.text.trim()) && !number.test(l.text.trim()))),
    kitta: joined(kitta),
    area: areaRows.length ? { value: areaRows.join("; "), line: areaCells[0] } : NONE,
    landType: joined(grade, " "),
  };
}

export interface TaxReceipt {
  receiptNo: Reading;
  fiscalYear: Reading;
  date: Reading;
  taxpayer: Reading;
  municipality: Reading;
  district: Reading;
  kitta: Reading;
  total: Reading;
}

const LEVEL = "(?:उपमहानगरपालिका|महानगरपालिका|नगरपालिका|गाउँपालिका)";

/** The receipts of the national revenue software and of the municipalities' own property tax software. */
export function readTaxReceipt(lines: readonly LineResult[]): TaxReceipt {
  const receiptNo = pick(
    lines.filter((l) => !/पछिल्लो/.test(l.text)),
    new RegExp(`(?:रसिद\\s*नं?|Receipt\\s*No)\\s*\\.?\\s*[:：]?\\s*([${D}][${D}/\\-]*)`, "i")
  );
  const yearLines = lines.filter((l) => /आ\.?\s*[बव]|आर्थिक\s*[बव]र्ष|भा\.\s*व|\bF\.?Y\b|संकलन\s*केन्द्र/i.test(l.text));
  const fiscalYear = pick(yearLines, /(.*)/, readFiscalYear);
  const date = pick(lines, new RegExp(`मिति\\s*[:：]?\\s*([२2][${D}]{3}\\s*[/.\\-]\\s*[${D}]{1,2}\\s*[/.\\-]\\s*[${D}]{1,2})`));

  // "श्री <name>, <local level>, <district>, वडा नं. ... जम्मा रू <amount>, ( रुपैयाँ ... )"
  const body = lines.filter((l) => new RegExp(`${LEVEL}.*(?:देहाय|वडा\\s*नं)`).test(l.text) && !/केन्द्र/.test(l.text));
  let taxpayer = pick(body, new RegExp(`^(?:\\S?श्री|भी|सुश्री)?\\s*([^,]{3,60}),\\s*[^,]*${LEVEL}`));
  if (!taxpayer.value) taxpayer = pick(lines, /करदाताको\s*नाम\s*(?:थर)?\s*[:：]?\s*(.+)/);

  const centre = lines.find((l) => /केन्द्र\s*[:：]/.test(l.text));
  const centreText = centre?.text.replace(/^.*केन्द्र\s*[:：]\s*/, "") ?? "";
  const named = new RegExp(`([\\u0900-\\u0963][\\u0900-\\u0963\\u200c\\u200d\\-\\s]{0,45}?\\s+${LEVEL})`);
  let municipality: Reading = centre && named.test(centreText) ? { value: centreText.match(named)![1], line: centre } : NONE;
  if (!municipality.value) municipality = pick(lines, /न\.?\s*प\s*\/\s*गा\.?\s*प\S*\s*[:：]\s*(.+)/);
  if (!municipality.value) municipality = pick(lines, named);

  let district = pick(lines, /जिल्ला\s*[:：]\s*([\u0900-\u0963]{2,20})/);
  if (!district.value && centre) {
    const last = tidy(centreText.split(",").pop() ?? "");
    if (last && !new RegExp(`${LEVEL}|कार्यालय|[${D}]`).test(last)) district = { value: last.replace(/\s*\(.*$/, ""), line: centre };
  }

  return { receiptNo, fiscalYear, date, taxpayer, municipality, district, kitta: receiptPlots(lines), total: receiptTotal(lines) };
}

/** Plot numbers of the land table. The cell holds "sheet / plot", either of which can be missing. */
function receiptPlots(lines: readonly LineResult[]): Reading {
  const head = lines.find((l) => /शीट\s*नं?\.?\s*\/|^कित्ता$/.test(l.text.trim()) || /शीट\s*नं?\.?\s*\/\s*कित्ता/.test(l.text));
  if (!head) return NONE;
  const end = lines
    .filter((l) => /^जम्मा/.test(l.text.trim()) && midY(l) > midY(head) + head.box[3])
    .sort((a, b) => midY(a) - midY(b))[0];
  const bottom = end ? end.box[1] : midY(head) + head.box[3] * 30;
  const wholeCell = /शीट/.test(head.text)
    ? new RegExp(`^(?:[${D}]{0,3}\\s*।?\\s*[\\u0905-\\u0939]?[\\u0900-\\u0903\\u093a-\\u094f)]*\\s*)?/\\s*[${D}]{1,6}$`)
    : new RegExp(`^[${D}]{1,6}$`);
  const cells = lines
    .filter((l) => midY(l) > midY(head) + head.box[3] * 0.6 && midY(l) < bottom && wholeCell.test(l.text.trim()))
    .filter((l) => Math.abs(midX(l) - midX(head)) < head.box[2] * (/शीट/.test(head.text) ? 0.6 : 0.5))
    .sort((a, b) => midY(a) - midY(b));
  const values = [...new Set(cells.map((l) => l.text.trim().replace(/^\/\s*/, "").replace(/\s*\/\s*/, "/")))];
  return values.length ? { value: values.join(", "), line: cells[0] } : NONE;
}

/** The money paid. A property tax receipt also prints the land's valuation under "जम्मा", which is not it. */
function receiptTotal(lines: readonly LineResult[]): Reading {
  const spelled = pick(lines, new RegExp(`रू?\\.?\\s*([${D}][${D},]*(?:\\.[${D}]{2})?)\\s*,?\\s*\\(\\s*रुप`), readAmount);
  if (spelled.value) return spelled;
  for (const label of [/जम्मा\s*तिरेको\s*रकम/, /खुद\s*जम्मा\s*रकम/, /कुल\s*जम्मा|Grand\s*Total/i]) {
    const read = besideLabel(lines, new RegExp(`${label.source}\\s*[:：]?`, label.flags));
    const value = readAmount(read.value);
    if (value) return { value, line: read.line };
  }
  return NONE;
}

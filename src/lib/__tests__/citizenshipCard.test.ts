import { describe, expect, it } from "vitest";
import { parseDocument } from "../docParsers";
import { findDoubts } from "../fieldDoubts";
import type { LineResult } from "../ocrClient";

/** Printed citizenship card (invented person): labels, values and side fields sit in separate boxes,
 *  and padded line boxes are taller than the row pitch. */
const at = (x: number, y: number, w: number, text: string, h = 34): LineResult => ({
  box: [x, y, w, h],
  text,
  confidence: 0.9,
  ms: 1,
});

const card = (): LineResult[] => [
  at(500, 130, 420, "नेपाली नागरिकताको प्रमाणपत्र"),
  at(25, 200, 330, "ना.प्र.नं. : २१५७/४८३६"),
  at(350, 253, 90, "नाम थर:"),
  at(630, 251, 280, "गोपाल प्रसाद अधिकारी"),
  at(1090, 250, 170, "लिङ्ग : पुरुष"),
  at(350, 287, 130, "जन्म स्थान:"),
  at(628, 284, 310, "जिल्ला : काभ्रेपलाञ्चोक"),
  at(630, 318, 200, "गा.वि.स. : खोपासी"),
  at(1115, 318, 120, "वडा नं. : ४"),
  at(350, 353, 190, "स्थायी बासस्थान:"),
  at(630, 350, 310, "जिल्ला : काभ्रेपलाञ्चोक"),
  at(630, 384, 170, "न.पा. : पनौती"),
  at(1115, 384, 120, "वडा नं. : ७"),
  at(350, 418, 120, "जन्म मिति:"),
  at(630, 416, 380, "साल: २०२५ महिना: ०८ गते: १४"),
  at(350, 451, 170, "बाबुको नाम थर:"),
  at(630, 449, 230, "हरि प्रसाद अधिकारी"),
  at(950, 449, 110, "ना.प्र.नं.:"),
  at(350, 484, 90, "ठेगाना:"),
  at(630, 482, 420, "पनौती गा.वि.स.-४ काभ्रेपलाञ्चोक"),
  at(1110, 482, 190, "ना. कि : वंशज"),
  at(350, 517, 170, "आमाको नाम थर:"),
  at(630, 515, 60, "XXX"),
  at(950, 515, 110, "ना.प्र.नं.:"),
];

const parse = (lines: LineResult[]) => {
  const fields = parseDocument(lines, "citizenship").fields;
  return (key: string) => fields.find((f) => f.key === key)!;
};

describe("printed citizenship card with separate label and value boxes", () => {
  it("takes each value from its own row", () => {
    const f = parse(card());
    expect(f("citizenshipNo").english).toBe("2157/4836");
    expect(f("fullName").nepali).toBe("गोपाल प्रसाद अधिकारी");
    expect(f("fullName").english).toBe("Gopal Prasad Adhikari");
    expect(f("dateOfBirth").nepali).toBe("साल: २०२५ महिना: ०८ गते: १४");
    expect(f("fatherName").nepali).toBe("हरि प्रसाद अधिकारी");
    expect(f("motherName").nepali).toBe("XXX");
    expect(f("birthWardNo").english).toBe("4");
    expect(f("wardNo").english).toBe("7");
    expect(f("municipality").english).toBe("Panauti Municipality");
  });

  it("shows the office as not read when only a stray mark stands where its district should be", () => {
    const lines = [at(480, 20, 60, "दो ो"), at(400, 80, 420, "जिल्ला प्रशासन कार्यालय, nch"), ...card()];
    const office = parse(lines)("issuingOffice");
    expect(office.english).toBe("District Administration Office, Kavrepalanchok");
    expect(office.sourceBox).toBeUndefined();
    const own = parse([at(480, 20, 160, "दोलखा"), at(400, 80, 420, "जिल्ला प्रशासन कार्यालय"), ...card()])("issuingOffice");
    expect(own.english).toBe("District Administration Office, Dolakha");
    expect(own.sourceBox).toBeDefined();
  });

  it("does not turn a V.D.C. into the municipality that later took its name", () => {
    const f = parse(card().map((l) => (l.text.includes("खोपासी") ? { ...l, text: "गा.वि.स. : पनौती" } : l)));
    expect(f("birthMunicipality").english).toBe("Panauti VDC");
    expect(f("municipality").english).toBe("Panauti Municipality");
  });

  it("reads abbreviations whose dots are printed as rings", () => {
    const f = parse(card().map((l) => (l.text === "न.पा. : पनौती" ? { ...l, text: "न°पा° : पनौती" } : l)));
    expect(f("municipality").english).toBe("Panauti Municipality");
  });

  it("reads the issuing office when the copy stamp covers its first word", () => {
    const f = parse([at(150, 70, 600, "दोस्रो प्रतिलिपि ला प्रशासन कार्यालय काभ्रेपलाञ्चोक"), ...card()]);
    expect(f("issuingOffice").english).toBe("District Administration Office, Kavrepalanchok");
  });

  it("leaves a name empty rather than filling it from the row below", () => {
    const f = parse(card().filter((l) => l.text !== "गोपाल प्रसाद अधिकारी"));
    expect(f("fullName").nepali).toBe("");
  });

  it("never uses the father's row or a value without digits as the certificate number", () => {
    const noNumber = card().filter((l) => !l.text.includes("२१५७"));
    expect(parse(noNumber)("citizenshipNo").nepali).toBe("");
    const fatherNumber = noNumber.map((l) =>
      l.text === "ना.प्र.नं.:" && l.box[1] === 449 ? { ...l, text: "ना.प्र.नं.: ३३३/४४४" } : l
    );
    expect(parse(fatherNumber)("citizenshipNo").nepali).toBe("");
    expect(parse(fatherNumber)("fatherCitizenshipNo").english).toBe("333/444");
  });

  it("finds a certificate number whose label was misread", () => {
    const lines = card().map((l) => (l.text.includes("२१५७") ? { ...l, text: "लाप्रान : २१५७/४८३६" } : l));
    expect(parse(lines)("citizenshipNo").english).toBe("2157/4836");
  });

  it("recognises common misreadings of sex and citizenship type", () => {
    const lines = card().map((l) =>
      l.text.includes("पुरुष")
        ? { ...l, text: "लिङ्ग : पुल्य" }
        : l.text.includes("वंशज")
          ? { ...l, text: "ना. कि : वशअ" }
          : l
    );
    const f = parse(lines);
    expect(f("sex").english).toBe("Male");
    expect(f("citizenshipType").english).toBe("Descent");
  });

  it("never fills a gap from another person's card on the same page", () => {
    const second = card().map((l) => ({
      ...l,
      box: [l.box[0], l.box[1] + 700, l.box[2], l.box[3]] as LineResult["box"],
      text: l.text.replace("गोपाल प्रसाद", "मोहन कुमार").replace("हरि प्रसाद", "राम कुमार"),
    }));
    const first = card().filter((l) => !/गोपाल|हरि प्रसाद/.test(l.text));
    const f = parse([...first, ...second]);
    expect(f("fullName").nepali).toBe("");
    expect(f("fatherName").nepali).toBe("");
    expect(f("wardNo").english).toBe("7");
  });

  it("takes the office's district from above the title, not from the home address", () => {
    const f = parse([at(560, 95, 160, "मोरङ"), ...card()]);
    expect(f("issuingOffice").english).toBe("District Administration Office, Morang");
    expect(f("issuingOffice").sourceBox).toEqual([560, 95, 160, 34]);
    expect(f("district").english).toBe("Kavrepalanchok");
    expect(parse(card())("issuingOffice").sourceBox).toBeUndefined();
  });

  it("never lets Palika names containing डा corrupt birthWardNo", () => {
    const cases = [
      { district: "मकवानपुर", mun: "उ.म.न.पा. : हेटौंडा", expectedEn: "Hetauda Sub-Metropolitan City" },
      { district: "नवलपरासी पूर्व", mun: "न.पा. : गैँडाकोट", expectedEn: "Gaindakot Municipality" },
      { district: "सप्तरी", mun: "न.पा. : डाक्नेश्वरी", expectedEn: "Dakneshwori Municipality" },
    ];

    for (const c of cases) {
      const lines = card().map((l) => {
        if (l.text === "जिल्ला : काभ्रेपलाञ्चोक" && l.box[1] === 284) return { ...l, text: `जिल्ला : ${c.district}` };
        if (l.text === "गा.वि.स. : खोपासी") return { ...l, text: c.mun };
        return l;
      });
      const f = parse(lines);
      expect(f("birthMunicipality").english).toBe(c.expectedEn);
      expect(f("birthWardNo").english).toBe("4");
      expect(f("wardNo").english).toBe("7");
    }
  });

  it("never truncates Dhanpalthan or Tinpatan mid-word on citizenship cards", () => {
    const cases = [
      { district: "मोरङ", palika: "धनपालथान", expectedEn: "Dhanpalthan Rural Municipality" },
      { district: "सिन्धुली", palika: "तीनपाटन", expectedEn: "Tinpatan Rural Municipality" },
    ];

    for (const c of cases) {
      const lines = card().map((l) => {
        if (l.text === "जिल्ला : काभ्रेपलाञ्चोक") return { ...l, text: `जिल्ला : ${c.district}` };
        if (l.text === "गा.वि.स. : खोपासी") return { ...l, text: `गा.पा. : ${c.palika}` };
        if (l.text === "न.पा. : पनौती") return { ...l, text: `गा.पा. : ${c.palika}` };
        return l;
      });
      const f = parse(lines);
      expect(f("birthMunicipality").english).toBe(c.expectedEn);
      expect(f("municipality").english).toBe(c.expectedEn);
      expect(f("birthWardNo").english).toBe("4");
      expect(f("wardNo").english).toBe("7");
    }
  });

  it("preserves truncated ward labels, digit-adjacent ward labels, dotless abbreviations, and slash-separated labels", () => {
    const truncatedWard = parse(
      card().map((l) => (l.text === "वडा नं. : ४" ? { ...l, text: "डा नं. : ४" } : l))
    );
    expect(truncatedWard("birthWardNo").english).toBe("4");

    const digitAdjacentWard = parse(
      card().map((l) => {
        if (l.text === "वडा नं. : ४") return { ...l, text: "वडा४" };
        if (l.text === "वडा नं. : ७") return { ...l, text: "वडा७" };
        return l;
      })
    );
    expect(digitAdjacentWard("birthWardNo").english).toBe("4");
    expect(digitAdjacentWard("wardNo").english).toBe("7");

    const dotlessAbbr = parse(
      card().map((l) => (l.text === "न.पा. : पनौती" ? { ...l, text: "न पा : पनौती" } : l))
    );
    expect(dotlessAbbr("municipality").english).toBe("Panauti Municipality");

    const slashLabel = parse(
      card().map((l) => (l.text === "न.पा. : पनौती" ? { ...l, text: "स्थायी/न.पा. : पनौती" } : l))
    );
    expect(slashLabel("municipality").english).toBe("Panauti Municipality");

    const vdcSlashLabel = parse(
      card().map((l) => (l.text === "न.पा. : पनौती" ? { ...l, text: "गा.वि.स./न.पा. : पनौती" } : l))
    );
    expect(vdcSlashLabel("municipality").nepali).toContain("पनौती");
  });
});

describe("cards whose printed labels were partly lost", () => {
  const worn = (): LineResult[] => [
    at(500, 90, 200, "नेपाल सरकाल"),
    at(500, 130, 420, "नेपाजी नागरिकताको प्रमाणपत्र"),
    at(25, 200, 330, "ना.प्र.नं. : ९१-०२-७३-१००२१"),
    at(350, 253, 90, "नाम थर:"),
    at(630, 251, 280, "गोपाल प्रसाद अधिकारी"),
    at(1090, 250, 170, "ङ्ग : पुर :"),
    at(630, 284, 310, "जिल्ला : काभ्रेपलाञ्चोक"),
    at(350, 353, 190, "पायी बासस्थान:"),
    at(630, 350, 310, "जिल्ला : काभ्रेपलाञ्चोक"),
    at(350, 418, 120, "न्भ मिति"),
    at(630, 416, 380, "साल: २०२५ महिना: ०८ गते: १४"),
    at(630, 449, 230, "हरि प्रसाद अधिकारी"),
    at(630, 482, 420, "पनौती गा.वि.स.-४ काभ्रेपलाञ्चोक"),
    at(630, 515, 230, "सीता अधिकारी"),
    at(350, 550, 260, "ति/पत्नीको नामथर : XXX"),
    at(25, 700, 900, "Government of Nepal has issued this Citizenship Certificate with following details."),
    { ...at(25, 740, 900, "Citizenship Certificate No.: 61-02-73-10021 Se: Mae"), confidence: 0.97 },
    at(25, 780, 900, "Full Name GOPAL PRASAD ADHIKARI"),
    at(25, 820, 900, "Date of Birth (AD): Year:1968 Month:NOV Day:29"),
    at(25, 860, 900, "Permanent Address: District: Kavrepalanchok"),
    at(25, 960, 600, "नागरिकता किसिम: वंशज"),
    at(25, 1000, 300, "औंठाको छाप"),
    at(700, 1000, 300, "प्रमाण पत्र जारी गर्ने"),
    at(700, 1040, 300, "नाम थर : रमेश कुमार थापा"),
    at(700, 1080, 300, "दर्जा /शाखा अधिकृत"),
  ];

  it("still reads the Nepali side", () => {
    const f = parse(worn());
    expect(f("fullName").nepali).toBe("गोपाल प्रसाद अधिकारी");
    expect(f("sex").english).toBe("Male");
    expect(f("dateOfBirth").nepali).toBe("साल: २०२५ महिना: ०८ गते: १४");
    expect(f("fatherName").nepali).toBe("हरि प्रसाद अधिकारी");
    expect(f("motherName").nepali).toBe("सीता अधिकारी");
    expect(f("issuingOfficer").nepali).toBe("रमेश कुमार थापा");
    expect(f("issuingDesignation").nepali).toBe("शाखा अधिकृत");
  });

  it("takes the clearer of two numbers that differ and offers the other for checking", () => {
    const { fields, docType } = parseDocument(worn(), "citizenship");
    const no = fields.find((f) => f.key === "citizenshipNo")!;
    expect(no.english).toBe("61-02-73-10021");
    const doubt = findDoubts(fields, [{ page: 1, docType, fields }], true).get("citizenshipNo");
    expect(doubt).toEqual({ kind: "conflict", others: [{ page: 1, english: "91-02-73-10021" }] });
  });
});

describe("old handwritten cards", () => {
  const old = (): LineResult[] => [
    at(550, 200, 230, "श्री ५ को सरकार"),
    at(580, 240, 166, "गृह मन्त्रालय"),
    at(460, 325, 450, "नेपाली नागरिकताको प्रमाण-पत्र"),
    at(180, 360, 120, "५४३२१"),
    at(460, 400, 500, "नाम थर :- गोपाल प्रसाद अधिकारी"),
    at(460, 470, 500, "जन्मस्थान :- जिल्ला पर्सा"),
    at(460, 510, 405, "उ.म.न.पा./गा.वि.स. हरपुर"),
    at(460, 592, 687, "जन्म मिति २०.३४।.११।८"),
    at(455, 634, 696, "बाबुको नाम, थर र ठेगाना :- हरि प्रसाद अधिकारी"),
    at(453, 716, 704, "पतिको नाम, थर र ठेगाना :- XXX"),
    at(670, 1117, 397, "प्रमाण-पत्र दिने अधिकारीको:-"),
    at(668, 1236, 476, "नाम, थर:- रमेश कुमार थापा"),
    at(674, 1360, 399, "मिति:- २०५२/१२/२४"),
  ];

  it("finds the number without a label, the names after a longer label, and who issued it when", () => {
    const f = parse(old());
    expect(f("citizenshipNo").english).toBe("54321");
    expect(f("dateOfBirth").nepali).toBe("२०३४/११/८");
    expect(f("birthMunicipality").english).toMatch(/^Harpur/);
    expect(f("fatherName").nepali).toBe("हरि प्रसाद अधिकारी");
    expect(f("issuingOfficer").nepali).toBe("रमेश कुमार थापा");
    expect(f("issueDate").nepali).toBe("२०५२/१२/२४");
  });
});

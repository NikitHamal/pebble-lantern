import { describe, expect, it } from "vitest";
import { parseDocument } from "../docParsers";
import { mergePageFields } from "../fieldMerge";
import type { LineResult } from "../ocrClient";

// Every person here is invented.
type Row = [text: string, x: number, y: number];
const read = (rows: Row[], confidence = 0.9): LineResult[] =>
  rows.map(([text, x, y]) => ({ text, confidence, ms: 1, box: [x, y, text.length * 13, 30] }));
const fieldsOf = (lines: LineResult[]) => {
  const { fields } = parseDocument(lines, "citizenship");
  return { fields, get: (key: string) => fields.find((f) => f.key === key)! };
};

const oldBack: Row[] = [
  ["पति / पत्नीको नाम थर : धन राई", 40, 20],
  ["नेपाल नागरिकता ऐन, २०६३ बमोजिम यो नागरिकताको प्रमाणपत्र दिइएको छ ।", 40, 80],
  ["प्रमाणपत्र बाहकको नाम माया राई", 40, 120],
  ["नागरिकताको किसिम वंशज", 40, 160],
  ["औंठाको छाप", 140, 220],
  ["ना. प्र. प. नं. :- ४०४०४०/५०५०", 640, 220],
  ["प्रमाणपत्र दिने अधिकारीको :", 640, 260],
  ["नाम, थर : हरि बहादुर थापा", 640, 340],
  ["दर्जा : स. प्र. जि. अ.", 640, 380],
  ["मिति : २०६४/०२/०९", 640, 420],
];

describe("the back of a card read on its own", () => {
  it("does not take the officer or the issue date for the holder's", () => {
    const { get } = fieldsOf(read(oldBack));
    expect(get("fullName").nepali).toBe("माया राई");
    expect(get("spouseName").nepali).toBe("धन राई");
    expect(get("citizenshipNo").english).toBe("404040/5050");
    expect(get("issuingOfficer").nepali).toContain("थापा");
    expect(get("dateOfBirth").nepali).toBe("");
    expect(get("birthDistrict").nepali).toBe("");
  });

  it("leaves the holder empty when the English part could not be read", () => {
    const { get } = fieldsOf(
      read([
        ["नेपाल नागरिकता ऐन २०६३ बमोजिम वंशजको नाताले यो नागरिकताको प्रमाणपत्र दिइएको छ", 40, 20],
        ["मिति: २०८०-०३-२०", 640, 60],
        ["प्रमाणपत्र बाहकको दस्तखत:", 40, 60],
        ["प्रमाणपत्र जारी गर्ने अधिकारीको", 640, 120],
        ["नाम थर: गीता थापा", 640, 180],
        ["जारी मिति: २०५८-०९-११", 640, 260],
        ["यो प्रमाणपत्र फेला पारे नजिकको जिल्ला प्रशासन कार्यालयमा बुझाइदिनुहोला ।", 40, 320],
      ])
    );
    for (const key of ["fullName", "dateOfBirth", "birthDistrict", "district"]) expect(get(key).nepali).toBe("");
    expect(get("issuingOfficer").nepali).toContain("थापा");
    expect(get("issueDate").nepali).toContain("२०५८");
  });

  it("cuts the next label off a value read in one line", () => {
    const { get } = fieldsOf(
      read([
        ["Government of Nepal has issued this Citizenship Certificate with following details", 40, 20],
        ["Citizenship Certificate No.: 4040/5050 Sex: Female", 40, 60],
        ["Fufl Name.: MAYA RAI", 40, 100],
        ["Birth Place: District: Tapleiung", 40, 140],
        ["VDC: Sulubung Ward No.: 5", 240, 180],
      ])
    );
    expect(get("citizenshipNo").english).toBe("4040/5050");
    expect(get("birthMunicipality").english).not.toMatch(/ward/i);
    expect(get("birthWardNo").english).toBe("5");
    // Letters misread in the printed English.
    expect(get("fullName").english).toBe("Maya Rai");
    expect(get("birthDistrict").english).toBe("Taplejung");
  });
});

it("uses the name printed in English on the back over one worked out from the Nepali", () => {
  const front = fieldsOf(read([["नेपाली नागरिकताको प्रमाणपत्र", 300, 20], ["नाम थर: देवनारायण राई", 40, 80], ["जन्म स्थान: जिल्ला: इलाम", 40, 120]], 0.99));
  const back = fieldsOf(read([["Citizenship Certificate No.: 40405", 40, 20], ["Full Name.: DDEV NARAYAN RAI", 40, 60]], 0.7));
  const merged = mergePageFields([
    { page: 1, docType: "citizenship", fields: front.fields },
    { page: 2, docType: "citizenship", fields: back.fields },
  ]).find((f) => f.key === "fullName")!;
  expect(merged.english).toBe("Dev Narayan Rai");
  expect(merged.nepali).toBe("देवनारायण राई");
});

describe("the front of an older card", () => {
  const front: Row[] = [
    ["जिल्ला प्रशासन कार्यालय, इलाम", 300, 20],
    ["नेपाली नागरिकताको प्रमाणपत्र", 300, 70],
    ["नाम, थर : माया राई", 240, 120],
    ["जन्मस्थान जिल्ला : झापा", 240, 170],
    ["गा.वि.स./उ.म.न.पा. दमक न.पा.", 240, 220],
    ["वडा. ३", 800, 220],
    ["स्थायी वासस्थान : जिल्ला ' इलाम", 240, 270],
    ["गा.वि.स./उ.म.न.पा.: इलाम", 240, 320],
    ["वडा १२", 800, 320],
    ["जन्ममिति : २०४६ साल. ०५", 240, 370],
    ["महिना१९", 800, 372],
    ["गते", 930, 372],
    ["बाबुको नाम थर : XOX", 240, 420],
    ["आमाको नाम थर : मन राई", 240, 470],
  ];

  it("reads dates and wards written the old way", () => {
    const { get } = fieldsOf(read(front));
    expect(get("dateOfBirth").english).toContain("2046-05-19 B.S.");
    expect(get("dateOfBirth").english).toContain("1989");
    expect(get("birthWardNo").english).toBe("3");
    expect(get("wardNo").english).toBe("12");
    expect(get("district").english).toBe("Ilam");
  });

  it("reads crossed-out boxes as not stated", () => {
    expect(fieldsOf(read(front)).get("fatherName").nepali).toBe("XXX");
  });

  it("does not make up a day that could not be read", () => {
    const { get } = fieldsOf(read(front.filter(([text]) => !text.startsWith("महिना"))));
    expect(get("dateOfBirth").english).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

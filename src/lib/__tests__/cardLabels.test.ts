import { describe, expect, it } from "vitest";
import { repairCardLabels } from "../cardLabels";
import { parseDocument } from "../docParsers";
import type { LineResult } from "../ocrClient";

const at = (x: number, y: number, text: string): LineResult => ({
  box: [x, y, text.length * 14, 34],
  text,
  confidence: 0.8,
  ms: 1,
});

/** Invented card, with the kind of misreadings a washed-out 150 dpi scan produces. */
const worn = [
  at(500, 130, "नेपाला नागरिकताको प्रमाणपत्र"),
  at(25, 200, "ना.प.नं. : २१५७/४८३६"),
  at(350, 253, "नाम थर:"),
  at(630, 251, "गोपाल प्रसाद अधिकारी"),
  at(1090, 250, "लिङ्ग : पुरुप"),
  at(350, 302, "जन्म स्थाल"),
  at(630, 300, "जिल्ता काभ्रेपलाञ्चोक"),
  at(630, 348, "फा.वि. स. खोपासी"),
  at(1115, 348, "वडा न ४"),
  at(352, 398, "स्थारया जाम स्थान"),
  at(630, 396, "जिल्ला काभ्रेपलाञ्चोक"),
  at(630, 444, "न.पा : पनौती"),
  at(1115, 444, "वडा नं. ७"),
  at(350, 494, "जञ्फ मिति"),
  at(630, 492, "पाल २०२५ महिला: ०८ गते: १४"),
  at(348, 542, "भाटुको न. रर ,"),
  at(630, 540, "हरि प्रसाद अधिकारी"),
  at(950, 540, "ना.प्र.नं. :"),
  at(350, 590, "गाना :"),
  at(630, 588, "खोपासी गा,वि. स. -४ काभ्रेपलाञ्चोक"),
  at(1110, 588, "ना. कि : वशज"),
  at(350, 638, "आमाको गावश्ः"),
  at(630, 636, "XXX"),
  at(950, 636, "ना.प्र.नं.:"),
  at(350, 686, "माना"),
  at(350, 734, "पति/ पत्नीको गप X"),
];

describe("repairCardLabels", () => {
  it("fills the fields of a card whose labels were misread", () => {
    const fields = parseDocument(worn, "citizenship").fields;
    const f = (key: string) => fields.find((x) => x.key === key)!;
    expect(f("citizenshipNo").english).toBe("2157/4836");
    expect(f("fullName").english).toBe("Gopal Prasad Adhikari");
    expect(f("sex").english).toBe("Male");
    expect(f("dateOfBirth").english).toContain("2025-08-14 B.S.");
    expect(f("citizenshipType").english).toBe("Descent");
    expect(f("birthDistrict").english).toBe("Kavrepalanchok");
    expect(f("birthMunicipality").nepali).toContain("खोपासी");
    expect(f("birthWardNo").english).toBe("4");
    expect(f("wardNo").english).toBe("7");
    expect(f("fatherName").nepali).toBe("हरि प्रसाद अधिकारी");
    expect(f("motherName").nepali).toBe("XXX");
    expect(f("spouseName").nepali).toBe("XXX");
  });

  it("changes only labels, never names or numbers", () => {
    const out = repairCardLabels(worn);
    expect(out.map((l) => l.box)).toEqual(worn.map((l) => l.box));
    for (const i of [1, 3, 16]) expect(out[i].text).toBe(worn[i].text);
  });

  it("leaves other documents alone", () => {
    const letter = [at(50, 50, "श्री कार्यालय प्रमुख ज्यू"), at(50, 100, "विषय: सिफारिस सम्बन्धमा"), at(50, 150, "नाम थर: राम")];
    expect(repairCardLabels(letter)).toBe(letter);
  });
});

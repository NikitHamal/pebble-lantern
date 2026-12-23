import { describe, expect, it } from "vitest";
import { cardName, cardNumber, cardSex, cardType, cardWard, officePlace } from "../cardValues";

describe("what a card field can hold", () => {
  it("reads the sex through a slip and drops anything else", () => {
    expect(["पुरुष", "परुष", "Male", "Maly", "M"].map(cardSex)).toEqual(Array(5).fill("पुरुष"));
    expect(["महिला", "Female", "emale", "F"].map(cardSex)).toEqual(Array(4).fill("महिला"));
    expect(["न", "छु", "ae", ""].map(cardSex)).toEqual(["", "", "", ""]);
  });

  it("knows the kinds of citizenship", () => {
    expect(["वंशज", "ं.:ब.शज", "जन्मको आधार", "वैवाहिक अंगीकृत"].map(cardType)).toEqual(["वंशज", "वंशज", "जन्मसिद्ध", "अंगीकृत"]);
    expect(["ठेगाना", "६/७ङ)", "का ऋणकर्जा तथा सुविधाहरु ऋणी आफैले वा मेरो जमानतमा"].map(cardType)).toEqual(["", "", ""]);
  });

  it("takes only a ward that exists", () => {
    expect(["०४", "नं ७ |", "12"].map(cardWard)).toEqual(["०४", "७", "12"]);
    expect([",", "६२", "०", "०४११"].map(cardWard)).toEqual(["", "", "", ""]);
  });

  it("cuts what follows a certificate number", () => {
    expect(cardNumber("५१२३४ ( साविक ना.प्र.नं. ४१२३४ )")).toBe("५१२३४");
    expect(cardNumber("११-०१-७०/०१२३४")).toBe("११-०१-७०-०१२३४");
    expect(cardNumber("२१५७/४८३६")).toBe("२१५७/४८३६");
  });

  it("keeps the name and drops marks and labels around it", () => {
    expect(cardName("ा / सीता माया मगर")).toBe("सीता माया मगर");
    expect(cardName("१ राम खड्का")).toBe("राम खड्का");
    expect(cardName("हरि बहादुर खड्का ना.प्र.नं")).toBe("हरि बहादुर खड्का");
    expect(cardName("हरेराम के.सी.")).toBe("हरेराम के.सी.");
    expect(["XXX", "x"].map(cardName)).toEqual(["XXX", "x"]);
    expect(["२०५३ महिना", "क", "२"].map(cardName)).toEqual(["", "", ""]);
  });

  it("takes only a district after the office name", () => {
    expect(officePlace(", काठमाडौं")).toBe("काठमाडौं");
    expect([", nch", ", नेपाल सरकार", ", प्रथम प्रतिलिपि", ", १"].map(officePlace)).toEqual(["", "", "", ""]);
  });
});

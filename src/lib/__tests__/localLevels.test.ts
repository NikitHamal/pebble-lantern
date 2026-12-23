import { describe, expect, it } from "vitest";
import {
  HISTORICAL_VDC_ALIASES,
  LOCAL_LEVEL_TYPE_LABELS,
  NEPAL_DISTRICTS,
  NEPAL_LOCAL_LEVELS,
  NEPAL_MUNICIPALITIES,
  snapMunicipality,
} from "../nepaliGazetteer";

describe("753-local-level gazetteer and district-scoped disambiguation", () => {
  it("contains all 753 official Nepali local levels across all 77 districts with exact type breakdown", () => {
    expect(NEPAL_LOCAL_LEVELS).toHaveLength(753);

    const districtSet = new Set(NEPAL_DISTRICTS.map((d) => d.en));
    expect(districtSet.size).toBe(77);

    const counts = { MC: 0, SMC: 0, M: 0, RM: 0 };
    const coveredDistricts = new Set<string>();
    const uniquePairs = new Set<string>();

    for (const entry of NEPAL_LOCAL_LEVELS) {
      counts[entry.type]++;
      expect(districtSet.has(entry.district)).toBe(true);
      coveredDistricts.add(entry.district);
      const key = `${entry.district}::${entry.ne}`;
      expect(uniquePairs.has(key)).toBe(false);
      uniquePairs.add(key);
    }

    expect(coveredDistricts.size).toBe(77);
    expect(counts).toEqual({ MC: 6, SMC: 11, M: 276, RM: 460 });
    expect(Object.keys(NEPAL_MUNICIPALITIES).length).toBeGreaterThanOrEqual(753);
  });

  it("resolves every single one of the 753 official local levels to its official English spelling", () => {
    for (const entry of NEPAL_LOCAL_LEVELS) {
      const typeLabel = LOCAL_LEVEL_TYPE_LABELS[entry.type];
      const res = snapMunicipality(entry.ne, entry.district);
      expect(res.english).toBe(`${entry.en} ${typeLabel.en}`);
      expect(res.nepali).toBe(`${entry.ne} ${typeLabel.ne}`);
      expect(res.meta).toBe(entry.district);

      // Also verify with full administrative suffix attached
      const withSuffix = snapMunicipality(`${entry.ne} ${typeLabel.ne}`, entry.district);
      expect(withSuffix.english).toBe(`${entry.en} ${typeLabel.en}`);
      expect(withSuffix.meta).toBe(entry.district);
    }
  });

  it("disambiguates identically named local levels using English or Devanagari district hints", () => {
    // Godawari exists in both Lalitpur and Kailali
    const godawariLalitpur = snapMunicipality("गोदावरी नगरपालिका", "Lalitpur");
    expect(godawariLalitpur.english).toBe("Godawari Municipality");
    expect(godawariLalitpur.meta).toBe("Lalitpur");

    const godawariKailali = snapMunicipality("गोदावरी नगरपालिका", "कैलाली");
    expect(godawariKailali.english).toBe("Godawari Municipality");
    expect(godawariKailali.meta).toBe("Kailali");

    // Mahalaxmi exists in both Lalitpur and Dhankuta
    expect(snapMunicipality("महालक्ष्मी", "धनकुटा").meta).toBe("Dhankuta");
    expect(snapMunicipality("महालक्ष्मी", "ललितपुर").meta).toBe("Lalitpur");

    // Rapti is a Municipality in Chitwan and a Rural Municipality in Dang
    const raptiChitwan = snapMunicipality("राप्ती", "Chitwan");
    expect(raptiChitwan.english).toBe("Rapti Municipality");
    expect(raptiChitwan.meta).toBe("Chitwan");
    const raptiDang = snapMunicipality("राप्ती", "Dang");
    expect(raptiDang.english).toBe("Rapti Rural Municipality");
    expect(raptiDang.meta).toBe("Dang");

    // Sunkoshi exists in Okhaldhunga, Sindhupalchok, and Sindhuli
    expect(snapMunicipality("सुनकोशी", "Okhaldhunga").meta).toBe("Okhaldhunga");
    expect(snapMunicipality("सुनकोशी", "Sindhupalchok").meta).toBe("Sindhupalchok");
    expect(snapMunicipality("सुनकोशी", "सिन्धुली").meta).toBe("Sindhuli");

    // Triveni exists in Bajura (M), Rolpa (RM), Western Rukum (RM), and Salyan (RM)
    const tribeniBajura = snapMunicipality("त्रिवेणी", "Bajura");
    expect(tribeniBajura.meta).toBe("Bajura");
    expect(tribeniBajura.english).toContain("Municipality");
    expect(snapMunicipality("त्रिवेणी", "Rolpa").meta).toBe("Rolpa");
    expect(snapMunicipality("त्रिवेणी", "Western Rukum").meta).toBe("Western Rukum");
    expect(snapMunicipality("त्रिवेणी", "Salyan").meta).toBe("Salyan");

    // Bagmati exists in Lalitpur (RM), Makwanpur (RM), and Sarlahi (M)
    const bagmatiSarlahi = snapMunicipality("बागमती", "Sarlahi");
    expect(bagmatiSarlahi.english).toBe("Bagmati Municipality");
    expect(bagmatiSarlahi.meta).toBe("Sarlahi");
    const bagmatiMakwanpur = snapMunicipality("बागमती", "Makwanpur");
    expect(bagmatiMakwanpur.english).toBe("Bagmati Rural Municipality");
    expect(bagmatiMakwanpur.meta).toBe("Makwanpur");
  });

  it("resolves common historical VDC aliases and fuzzy OCR typos cleanly", () => {
    expect(HISTORICAL_VDC_ALIASES.length).toBeGreaterThan(30);

    expect(snapMunicipality("जोरपाटी गा.वि.स.", "Kathmandu").english).toBe("Jorpati VDC");
    expect(snapMunicipality("इमाडोल गा.वि.स.", "Lalitpur").english).toBe("Imadol VDC");
    expect(snapMunicipality("लेखनाथ", "Kaski").english).toBe("Lekhnath");
    expect(snapMunicipality("भैरहवा", "Rupandehi").english).toBe("Bhairahawa");
    expect(snapMunicipality("महेन्द्रनगर", "Kanchanpur").english).toBe("Mahendranagar");

    // Fuzzy OCR typo in a municipality outside major cities (scoped by district)
    const fuzzyRural = snapMunicipality("खडग नगरपालिका", "Saptari");
    expect(fuzzyRural.english).toBe("Khadak Municipality");
    expect(fuzzyRural.snapped).toBe(true);
    expect(fuzzyRural.meta).toBe("Saptari");
  });

  it("reads a former V.D.C. as itself, checked against the names its district had", () => {
    expect(snapMunicipality("मार्पाक गा.वि.स.", "Dhading").english).toBe("Marpak VDC");
    // A letter lost in a poor scan
    expect(snapMunicipality("मापाक गा.वि.स.", "Dhading")).toMatchObject({
      nepali: "मार्पाक गा.वि.स.",
      english: "Marpak VDC",
      snapped: true,
    });
    // The same name without its level, and in a district that has since been split
    expect(snapMunicipality("मार्पाक", "Dhading").english).toBe("Marpak");
    expect(snapMunicipality("अर्खला गा.वि.स.", "Nawalpur").english).toBe("Arkhala VDC");
    // Nothing in the district is close, so the reading stays as it is
    expect(snapMunicipality("अबकटपर गा.वि.स.", "Dhading").snapped).toBe(false);
    // A municipality of today is not swapped for an older name
    expect(snapMunicipality("नीलकण्ठ नगरपालिका", "Dhading").english).toBe("Nilkantha Municipality");
  });

  it("pre-filters fuzzy matching fast enough for interactive typing", () => {
    const start = performance.now();
    for (let i = 0; i < 50; i++) {
      snapMunicipality("फुङ्लिङग", "Taplejung");
      snapMunicipality("बुढानिलकण्ठग");
    }
    const elapsedMs = performance.now() - start;
    // 100 fuzzy lookups should stay well under 200ms even in slow CI
    expect(elapsedMs).toBeLessThan(200);
  });
});

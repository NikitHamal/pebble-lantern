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
      expect(res.english).toBe(entry.en);
      expect(res.nepali).toBe(entry.ne);
      expect(res.meta).toBe(`${entry.district} District · ${typeLabel.en}`);

      // Also verify with full administrative suffix attached
      const withSuffix = snapMunicipality(`${entry.ne} ${typeLabel.ne}`, entry.district);
      expect(withSuffix.english).toBe(`${entry.en} ${typeLabel.en}`);
    }
  });

  it("disambiguates identically named local levels using English or Devanagari district hints", () => {
    // Godawari exists in both Lalitpur and Kailali
    const godawariLalitpur = snapMunicipality("गोदावरी नगरपालिका", "Lalitpur");
    expect(godawariLalitpur.english).toBe("Godawari Municipality");
    expect(godawariLalitpur.meta).toBe("Lalitpur District · Municipality");

    const godawariKailali = snapMunicipality("गोदावरी नगरपालिका", "कैलाली");
    expect(godawariKailali.english).toBe("Godawari Municipality");
    expect(godawariKailali.meta).toBe("Kailali District · Municipality");

    // Mahalaxmi exists in both Lalitpur and Dhankuta
    expect(snapMunicipality("महालक्ष्मी", "धनकुटा").meta).toBe("Dhankuta District · Municipality");
    expect(snapMunicipality("महालक्ष्मी", "ललितपुर").meta).toBe("Lalitpur District · Municipality");

    // Rapti is a Municipality in Chitwan and a Rural Municipality in Dang
    expect(snapMunicipality("राप्ती", "Chitwan").meta).toBe("Chitwan District · Municipality");
    expect(snapMunicipality("राप्ती", "Dang").meta).toBe("Dang District · Rural Municipality");

    // Sunkoshi exists in Okhaldhunga, Sindhupalchok, and Sindhuli
    expect(snapMunicipality("सुनकोशी", "Okhaldhunga").meta).toBe("Okhaldhunga District · Rural Municipality");
    expect(snapMunicipality("सुनकोशी", "Sindhupalchok").meta).toBe("Sindhupalchok District · Rural Municipality");
    expect(snapMunicipality("सुनकोशी", "सिन्धुली").meta).toBe("Sindhuli District · Rural Municipality");

    // Triveni exists in Bajura (M), Rolpa (RM), Western Rukum (RM), and Salyan (RM)
    expect(snapMunicipality("त्रिवेणी", "Bajura").meta).toBe("Bajura District · Municipality");
    expect(snapMunicipality("त्रिवेणी", "Rolpa").meta).toBe("Rolpa District · Rural Municipality");
    expect(snapMunicipality("त्रिवेणी", "Western Rukum").meta).toBe("Western Rukum District · Rural Municipality");
    expect(snapMunicipality("त्रिवेणी", "Salyan").meta).toBe("Salyan District · Rural Municipality");

    // Bagmati exists in Lalitpur (RM), Makwanpur (RM), and Sarlahi (M)
    expect(snapMunicipality("बागमती", "Sarlahi").meta).toBe("Sarlahi District · Municipality");
    expect(snapMunicipality("बागमती", "Makwanpur").meta).toBe("Makwanpur District · Rural Municipality");
  });

  it("resolves common historical VDC aliases and fuzzy OCR typos cleanly", () => {
    expect(HISTORICAL_VDC_ALIASES.length).toBeGreaterThan(30);

    expect(snapMunicipality("जोरपाटी गा.वि.स.", "Kathmandu").english).toBe("Jorpati V.D.C.");
    expect(snapMunicipality("इमाडोल गा.वि.स.", "Lalitpur").english).toBe("Imadol V.D.C.");
    expect(snapMunicipality("लेखनाथ", "Kaski").english).toBe("Lekhnath");
    expect(snapMunicipality("भैरहवा", "Rupandehi").english).toBe("Bhairahawa");
    expect(snapMunicipality("महेन्द्रनगर", "Kanchanpur").english).toBe("Mahendranagar");

    // Fuzzy OCR typo in a municipality outside major cities (scoped by district)
    const fuzzyRural = snapMunicipality("खडग नगरपालिका", "Saptari");
    expect(fuzzyRural.english).toBe("Khadak Municipality");
    expect(fuzzyRural.snapped).toBe(true);
    expect(fuzzyRural.meta).toBe("Saptari District · Municipality");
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

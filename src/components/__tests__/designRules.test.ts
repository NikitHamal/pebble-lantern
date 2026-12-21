import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../..");
const UI_FILES = [
  "App.tsx",
  "index.css",
  ...fs
    .readdirSync(path.join(SRC, "components"))
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => `components/${name}`),
];

const BANNED: Array<[rule: string, pattern: RegExp]> = [
  ["box shadows", /box-shadow\s*:|(?<![\w-])(?:drop-|inset-)?shadow-(?!\*)[\w[]/],
  ["gradients", /gradient/i],
  ["emoji", /\p{Extended_Pictographic}/u],
  ["pulsing status badges", /animate-(?:pulse|ping)/],
];

describe("design rules in AGENTS.md", () => {
  for (const file of UI_FILES) {
    const source = fs.readFileSync(path.join(SRC, file), "utf8");
    it.each(BANNED)(`${file} has no %s`, (_rule, pattern) => {
      expect(source.match(pattern)?.[0]).toBeUndefined();
    });
  }
});

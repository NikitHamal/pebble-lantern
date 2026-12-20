import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const manifest = JSON.parse(await readFile(new URL("../models.lock.json", import.meta.url), "utf8"));
const target = process.argv.includes("--dist") ? "dist" : "public";
const verifyOnly = process.argv.includes("--verify");

for (const asset of manifest.assets) {
  const path = `${target}/models/${asset.name}`;
  let bytes;
  try {
    bytes = await readFile(path);
  } catch {
    if (verifyOnly) {
      throw new Error(`Missing ${path}. Run npm run assets:setup.`);
    }
  }

  const valid = (buffer) =>
    buffer?.length === asset.bytes &&
    createHash("sha256").update(buffer).digest("hex") === asset.sha256;

  if (!valid(bytes)) {
    if (verifyOnly) {
      throw new Error(`Checksum mismatch: ${path}`);
    }
    console.log(`Downloading ${asset.name}`);
    const response = await fetch(asset.url, { signal: AbortSignal.timeout(120000) });
    if (!response.ok) {
      throw new Error(`${asset.name}: HTTP ${response.status}`);
    }
    bytes = Buffer.from(await response.arrayBuffer());
    if (!valid(bytes)) {
      throw new Error(
        `Release asset changed: ${asset.name}. Verify the new release before updating models.lock.json.`
      );
    }
    await mkdir(`${target}/models`, { recursive: true });
    await writeFile(path, bytes);
  }

  console.log(`Verified ${asset.name}`);
}

/**
 * Build the `se.oddlyeven.kommun` bundle from the in-repo arrays.
 *
 *   bun run bundle:build -- --version 1.0.0 --out dist/
 *
 * Signing is opt-in through the environment, so a local build never needs a
 * key and CI never has one on the command line:
 *
 *   BUNDLE_SIGNING_KEY  raw Ed25519 private key in PKCS#8 DER, base64
 *   BUNDLE_PUBLIC_KEY   the matching raw public key, base64 (32 bytes)
 *
 * Without them the archive is unsigned and installs only through the
 * acknowledged air-gap path — the honest outcome for an unsigned artifact.
 *
 * Generate a keypair with:
 *   bun -e 'const {generateKeyPairSync}=require("node:crypto");
 *     const {publicKey,privateKey}=generateKeyPairSync("ed25519");
 *     const der=publicKey.export({format:"der",type:"spki"});
 *     console.log("BUNDLE_PUBLIC_KEY="+der.subarray(der.length-32).toString("base64"));
 *     console.log("BUNDLE_SIGNING_KEY="+privateKey.export({format:"der",type:"pkcs8"}).toString("base64"));'
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { buildKommunBundle, KOMMUN_BUNDLE_ID } from "@/lib/bundles/export";

function arg(name: string, fallback?: string): string {
  const index = process.argv.indexOf(`--${name}`);
  const value = index >= 0 ? process.argv[index + 1] : undefined;
  if (value && !value.startsWith("--")) return value;
  if (fallback !== undefined) return fallback;
  console.error(`missing --${name}`);
  process.exit(1);
}

const version = arg("version", process.env.BUNDLE_VERSION ?? "0.1.0");
const outDir = arg("out", "dist");

const { bytes, manifest, signed } = await buildKommunBundle({
  version,
  signingKeyBase64: process.env.BUNDLE_SIGNING_KEY,
  publicKeyBase64: process.env.BUNDLE_PUBLIC_KEY,
  requiresLadan: process.env.BUNDLE_REQUIRES_LADAN,
});

await mkdir(outDir, { recursive: true });
const file = join(outDir, `${KOMMUN_BUNDLE_ID}-${version}.ladanbundle`);
await writeFile(file, bytes);

const byKind = new Map<string, number>();
for (const r of manifest.resources) byKind.set(r.kind, (byKind.get(r.kind) ?? 0) + 1);

console.log(`${file} (${bytes.byteLength} bytes)`);
console.log(`  version    ${manifest.version}`);
console.log(
  `  signed     ${signed ? "yes" : "NO — installs only via the acknowledged air-gap path"}`,
);
console.log(`  groups     ${manifest.groups.map((g) => g.key).join(", ")}`);
for (const [kind, count] of [...byKind].sort()) console.log(`  ${kind.padEnd(10)} ${count}`);

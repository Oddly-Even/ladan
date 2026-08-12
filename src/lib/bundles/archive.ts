/**
 * The `.ladanbundle` container: a zip holding
 *
 *   bundle.json    the manifest (zod-validated, `./manifest`)
 *   bundle.sig     detached Ed25519 signature over the manifest digest
 *   payloads/**    verbatim files — OKF `.md` documents and the like
 *
 * Reading is deliberately strict about paths: a payload path must stay inside
 * `payloads/`, so a crafted archive cannot address anything else. Payloads are
 * read on demand, and the total is capped, because an archive arrives from
 * outside.
 */
import JSZip from "jszip";

import { canonicalJson, parseBundleManifest, type BundleManifest } from "./manifest";

export const MANIFEST_FILE = "bundle.json";
export const SIGNATURE_FILE = "bundle.sig";
export const PAYLOAD_DIR = "payloads/";

/** Cap on the uncompressed payload bytes an archive may expand to. */
export const MAX_PAYLOAD_BYTES = 128 * 1024 * 1024;

export class BundleArchiveError extends Error {}

export type BundleArchive = {
  manifest: BundleManifest;
  /** Detached signature bytes, or null when the archive carries none. */
  signature: Uint8Array | null;
  /** Read one payload as UTF-8. Path is relative to `payloads/`. */
  readPayload(path: string): Promise<string>;
  /** Read one payload as bytes. Path is relative to `payloads/`. */
  readPayloadBytes(path: string): Promise<Uint8Array>;
  /** Every payload path present in the archive, relative to `payloads/`. */
  payloadPaths: string[];
};

/** Reject `..`, absolute paths, and anything escaping `payloads/`. */
function assertSafePayloadPath(path: string): void {
  if (
    path.length === 0 ||
    path.startsWith("/") ||
    path.includes("\\") ||
    path.split("/").some((seg) => seg === ".." || seg === ".")
  ) {
    throw new BundleArchiveError(`unsafe payload path: ${path}`);
  }
}

export async function readBundleArchive(bytes: Uint8Array): Promise<BundleArchive> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch (err) {
    throw new BundleArchiveError(
      `not a readable .ladanbundle archive: ${err instanceof Error ? err.message : "unknown error"}`,
    );
  }

  const manifestFile = zip.file(MANIFEST_FILE);
  if (!manifestFile) throw new BundleArchiveError(`archive has no ${MANIFEST_FILE}`);
  let raw: unknown;
  try {
    raw = JSON.parse(await manifestFile.async("string"));
  } catch (err) {
    throw new BundleArchiveError(
      `${MANIFEST_FILE} is not valid JSON: ${err instanceof Error ? err.message : "parse error"}`,
    );
  }
  const manifest = parseBundleManifest(raw);

  const sigFile = zip.file(SIGNATURE_FILE);
  const signature = sigFile ? await sigFile.async("uint8array") : null;

  const payloadEntries = new Map<string, JSZip.JSZipObject>();
  let declaredBytes = 0;
  for (const file of Object.values(zip.files)) {
    if (file.dir || !file.name.startsWith(PAYLOAD_DIR)) continue;
    const relative = file.name.slice(PAYLOAD_DIR.length);
    assertSafePayloadPath(relative);
    // JSZip exposes the central-directory size before inflating, so an archive
    // that would expand past the cap is refused without being expanded.
    declaredBytes +=
      (file as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    payloadEntries.set(relative, file);
  }
  if (declaredBytes > MAX_PAYLOAD_BYTES) {
    throw new BundleArchiveError(
      `payloads expand to ${declaredBytes} bytes, over the ${MAX_PAYLOAD_BYTES}-byte cap`,
    );
  }

  const entryFor = (path: string) => {
    assertSafePayloadPath(path);
    const file = payloadEntries.get(path);
    if (!file) throw new BundleArchiveError(`payload not found: ${PAYLOAD_DIR}${path}`);
    return file;
  };

  return {
    manifest,
    signature,
    payloadPaths: [...payloadEntries.keys()].sort(),
    // `async` on purpose: a bad path must REJECT, not throw synchronously, so
    // every caller can handle both failure modes in one place.
    readPayload: async (path) => entryFor(path).async("string"),
    readPayloadBytes: async (path) => entryFor(path).async("uint8array"),
  };
}

/**
 * Build a `.ladanbundle`. `sign` receives the manifest digest and returns the
 * detached signature; omit it to produce an unsigned archive (useful for local
 * export and for tests — an unsigned bundle can only be installed through the
 * acknowledged air-gap path).
 */
export async function writeBundleArchive(input: {
  manifest: BundleManifest;
  payloads?: Record<string, string | Uint8Array>;
  signature?: Uint8Array;
}): Promise<Uint8Array> {
  const zip = new JSZip();
  // The manifest is written in the SAME canonical form the digest is taken over,
  // so a reader that re-serializes it verifies the identical bytes.
  zip.file(MANIFEST_FILE, canonicalJson(input.manifest));
  if (input.signature) zip.file(SIGNATURE_FILE, input.signature);
  for (const [path, content] of Object.entries(input.payloads ?? {})) {
    assertSafePayloadPath(path);
    zip.file(`${PAYLOAD_DIR}${path}`, content);
  }
  return zip.generateAsync({ type: "uint8array" });
}

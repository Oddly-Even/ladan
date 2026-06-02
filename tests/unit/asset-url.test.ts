/**
 * Unit coverage for the signed asset-URL helper. Pure crypto — no DB / S3.
 */
import { describe, expect, it } from "vitest";
import {
  assetIdFromPathParam,
  isAssetUrl,
  signAssetUrl,
  verifyAssetSig,
} from "@/lib/files/asset-url";

const ID = "11111111-1111-1111-1111-111111111111";

function sigOf(url: string): string {
  return new URL(url).searchParams.get("sig")!;
}

describe("asset-url", () => {
  it("signs and verifies a round-trip", () => {
    const url = signAssetUrl(ID);
    expect(url).toContain("/api/assets/" + ID);
    expect(verifyAssetSig(ID, sigOf(url))).toBe(true);
  });

  it("rejects a tampered signature", () => {
    const sig = sigOf(signAssetUrl(ID));
    const tampered = sig.slice(0, -2) + (sig.endsWith("a") ? "bb" : "aa");
    expect(verifyAssetSig(ID, tampered)).toBe(false);
  });

  it("rejects a signature bound to a different asset id", () => {
    const sig = sigOf(signAssetUrl(ID));
    expect(verifyAssetSig("22222222-2222-2222-2222-222222222222", sig)).toBe(false);
  });

  it("does not crash on a malformed/short signature", () => {
    expect(verifyAssetSig(ID, "")).toBe(false);
    expect(verifyAssetSig(ID, "xyz")).toBe(false);
  });

  it("binds and rejects an expired expiry", () => {
    const past = Math.floor(Date.now() / 1000) - 60;
    const url = signAssetUrl(ID, { exp: past });
    expect(url).toContain("&exp=" + past);
    // Signature matches but the deadline has passed.
    expect(verifyAssetSig(ID, sigOf(url), past)).toBe(false);
  });

  it("accepts a future expiry with a matching signature", () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    const url = signAssetUrl(ID, { exp: future });
    expect(verifyAssetSig(ID, sigOf(url), future)).toBe(true);
    // The expiry is bound into the signature — verifying without it fails.
    expect(verifyAssetSig(ID, sigOf(url))).toBe(false);
  });

  it("emits a self-describing extension that round-trips and isn't signed", () => {
    const url = signAssetUrl(ID, { ext: "png" });
    expect(url).toContain(`/api/assets/${ID}.png?sig=`);
    // The extension is cosmetic — stripping it recovers the id, and the
    // signature (computed over the bare id) still verifies.
    const param = new URL(url).pathname.split("/").pop()!;
    expect(param).toBe(`${ID}.png`);
    expect(assetIdFromPathParam(param)).toBe(ID);
    expect(verifyAssetSig(assetIdFromPathParam(param), sigOf(url))).toBe(true);
  });

  it("passes extensionless path params through unchanged", () => {
    expect(assetIdFromPathParam(ID)).toBe(ID);
  });

  it("recognizes its own URLs for idempotency checks", () => {
    expect(isAssetUrl(signAssetUrl(ID))).toBe(true);
    expect(isAssetUrl(signAssetUrl(ID, { ext: "png" }))).toBe(true);
    expect(isAssetUrl("https://example.com/cat.png")).toBe(false);
    expect(isAssetUrl("data:image/png;base64,AAAA")).toBe(false);
  });
});

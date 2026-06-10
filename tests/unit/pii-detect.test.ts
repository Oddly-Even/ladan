import { describe, expect, it } from "vitest";
import { maskPii, PII_MASK_TOKENS, scanPii } from "@/lib/pii/scan";

describe("scanPii", () => {
  it("returns {} for clean text", () => {
    expect(scanPii("")).toEqual({});
    expect(scanPii("Ansök om bygglov senast den 12 mars 2026.")).toEqual({});
  });

  it("detects a separated 12-digit personnummer", () => {
    expect(scanPii("Sökanden 19121212-1212 beviljas.")).toEqual({ personnummer: 1 });
  });

  it("detects unseparated and 10-digit forms", () => {
    expect(scanPii("pnr 191212121212 i löptext")).toEqual({ personnummer: 1 });
    expect(scanPii("pnr 1212121212 i löptext")).toEqual({ personnummer: 1 });
  });

  it("handles the + century separator", () => {
    expect(scanPii("född 19121212+1212")).toEqual({ personnummer: 1 });
  });

  it("counts the 10- and 12-digit forms of one number once", () => {
    expect(scanPii("19121212-1212 och 191212121212")).toEqual({ personnummer: 1 });
  });

  it("counts distinct numbers separately", () => {
    expect(scanPii("19121212-1212 samt 19900101-0017")).toEqual({ personnummer: 2 });
  });

  it("classifies samordningsnummer (day + 60) separately", () => {
    expect(scanPii("samordningsnummer 19041164-3844")).toEqual({ samordningsnummer: 1 });
  });

  it("rejects Luhn-invalid and impossible-date candidates", () => {
    expect(scanPii("ref 123456-7890, ordernr 551231-1234, datum 20070101-0000")).toEqual({});
  });

  it("does not flag phone numbers or other digit runs", () => {
    expect(scanPii("Ring 08-123 456 78 eller 070-1234567. Org.nr 212000-0142.")).toEqual({});
  });

  it("detects and dedupes emails case-insensitively", () => {
    expect(scanPii("Kontakta Anna.Svensson@example.se eller anna.svensson@example.se.")).toEqual({
      email: 1,
    });
    expect(scanPii("a@example.se och b@example.se")).toEqual({ email: 2 });
  });

  it("reports mixed kinds together", () => {
    expect(scanPii("19121212-1212 nås på tolvan@example.se")).toEqual({
      personnummer: 1,
      email: 1,
    });
  });
});

describe("maskPii", () => {
  it("masks identity numbers by default and leaves emails indexed", () => {
    const masked = maskPii("Sökanden 19121212-1212 nås på tolvan@example.se.");
    expect(masked).toBe(`Sökanden ${PII_MASK_TOKENS.personnummer} nås på tolvan@example.se.`);
  });

  it("masks unseparated and coordination-number forms", () => {
    expect(maskPii("pnr 191212121212, samordningsnr 19041164-3844")).toBe(
      `pnr ${PII_MASK_TOKENS.personnummer}, samordningsnr ${PII_MASK_TOKENS.samordningsnummer}`,
    );
  });

  it("leaves invalid candidates untouched", () => {
    const text = "ref 123456-7890, org.nr 212000-0142, tel 070-1234567";
    expect(maskPii(text)).toBe(text);
  });

  it("masks emails when configured", () => {
    expect(maskPii("nås på tolvan@example.se", ["email"])).toBe(`nås på ${PII_MASK_TOKENS.email}`);
  });

  it("does nothing with an empty kind list", () => {
    const text = "Sökanden 19121212-1212.";
    expect(maskPii(text, [])).toBe(text);
  });

  it("is idempotent", () => {
    const once = maskPii("Sökanden 19121212-1212 nås på tolvan@example.se.");
    expect(maskPii(once)).toBe(once);
  });

  it("masked output no longer scans as identity numbers", () => {
    const original = "19121212-1212 och 19900101-0017, kontakt tolvan@example.se";
    // Counts come from the stored ORIGINAL; this just proves the masked
    // variant itself is clean of the masked kinds.
    expect(scanPii(maskPii(original))).toEqual({ email: 1 });
  });
});

import { describe, expect, it } from "vitest";
import { elicitationStrings, type ElicitStrings } from "@/lib/mcp/i18n/elicitation-strings";

const KEYS: (keyof ElicitStrings)[] = [
  "answerTitle",
  "otherTitle",
  "otherDescription",
  "confirmTitle",
  "confirmYes",
  "confirmCancel",
  "destructiveNote",
  "nonDestructiveNote",
];

describe("elicitationStrings", () => {
  it("returns the English chrome for en", () => {
    const en = elicitationStrings("en");
    expect(en.answerTitle).toBe("Answer");
    expect(en.otherTitle).toBe("Other");
    expect(en.confirmTitle).toBe("Confirm");
    expect(en.confirmYes).toBe("Yes, proceed");
    expect(en.confirmCancel).toBe("Cancel");
  });

  it("returns the Swedish chrome for sv", () => {
    const sv = elicitationStrings("sv");
    expect(sv.answerTitle).toBe("Svar");
    expect(sv.otherTitle).toBe("Annat svar");
    expect(sv.confirmTitle).toBe("Bekräfta");
    expect(sv.confirmYes).toBe("Ja, fortsätt");
    expect(sv.confirmCancel).toBe("Avbryt");
  });

  it("populates every key for both locales", () => {
    for (const locale of ["sv", "en"] as const) {
      const strings = elicitationStrings(locale);
      for (const key of KEYS) {
        expect(strings[key], `missing ${locale} ${key}`).toBeTypeOf("string");
        expect(strings[key].length).toBeGreaterThan(0);
      }
    }
  });
});

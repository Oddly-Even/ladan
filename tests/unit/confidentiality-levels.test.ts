import { describe, expect, it } from "vitest";

import {
  SENSITIVITY_LEVELS,
  compareSensitivity,
  defaultLocalityForCredentialKind,
  defaultSensitivityForSourceKind,
  localityClearance,
  maxSensitivity,
  mayProcess,
  sensitivityRank,
} from "@/lib/confidentiality/levels";
import { evaluateModelOverData } from "@/lib/confidentiality/gate";

describe("sensitivity ladder", () => {
  it("ranks ascending with restricted highest", () => {
    expect(sensitivityRank("public")).toBe(1);
    expect(sensitivityRank("restricted")).toBe(SENSITIVITY_LEVELS.length);
    expect(sensitivityRank("restricted")).toBeGreaterThan(sensitivityRank("confidential"));
  });

  it("compareSensitivity / maxSensitivity order by rank", () => {
    expect(compareSensitivity("restricted", "public")).toBeGreaterThan(0);
    expect(maxSensitivity("internal", "confidential")).toBe("confidential");
    expect(maxSensitivity("public", "public")).toBe("public");
  });

  it("defaults operator-provided kinds to internal, open kinds to public", () => {
    expect(defaultSensitivityForSourceKind("manual_upload")).toBe("internal");
    expect(defaultSensitivityForSourceKind("push")).toBe("internal");
    expect(defaultSensitivityForSourceKind("curated")).toBe("internal");
    expect(defaultSensitivityForSourceKind("web")).toBe("public");
    expect(defaultSensitivityForSourceKind("dataset")).toBe("public");
  });
});

describe("data locality and clearance", () => {
  it("maps each locality to its clearance ceiling", () => {
    expect(localityClearance("external")).toBe("public");
    expect(localityClearance("eu_sovereign")).toBe("confidential");
    expect(localityClearance("self_hosted")).toBe("restricted");
  });

  it("auto-defaults every credential kind to external (conservative)", () => {
    expect(defaultLocalityForCredentialKind("openai")).toBe("external");
    expect(defaultLocalityForCredentialKind("anthropic")).toBe("external");
    expect(defaultLocalityForCredentialKind("openai-compatible")).toBe("external");
  });
});

describe("mayProcess gate", () => {
  it("external clears only public", () => {
    expect(mayProcess("external", "public")).toBe(true);
    expect(mayProcess("external", "internal")).toBe(false);
    expect(mayProcess("external", "confidential")).toBe(false);
    expect(mayProcess("external", "restricted")).toBe(false);
  });

  it("eu_sovereign clears up to confidential but not restricted", () => {
    expect(mayProcess("eu_sovereign", "confidential")).toBe(true);
    expect(mayProcess("eu_sovereign", "restricted")).toBe(false);
  });

  it("self_hosted clears everything including restricted", () => {
    expect(mayProcess("self_hosted", "restricted")).toBe(true);
  });
});

describe("evaluateModelOverData", () => {
  it("reports an under-cleared verdict for an external model over confidential data", () => {
    const v = evaluateModelOverData("external", "confidential");
    expect(v.ok).toBe(false);
    expect(v.clearance).toBe("public");
    expect(v.sensitivity).toBe("confidential");
  });

  it("reports ok for a self-hosted model over restricted data", () => {
    const v = evaluateModelOverData("self_hosted", "restricted");
    expect(v.ok).toBe(true);
    expect(v.clearance).toBe("restricted");
  });
});

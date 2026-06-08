import { describe, expect, it } from "vitest";
import { resolveForwardedSubject } from "@/lib/auth/identity/resolve-subject";
import { ALL_FORWARDED_USER_HEADERS } from "@/lib/auth/identity/header-profiles";

function req(headers: Record<string, string>): Request {
  return new Request("http://localhost/mcp/test", { headers });
}

describe("resolveForwardedSubject", () => {
  it("resolves an OpenWebUI subject (email + single role, no groups)", () => {
    const subject = resolveForwardedSubject(
      req({
        "X-OpenWebUI-User-Email": "Alice@Example.com",
        "X-OpenWebUI-User-Name": "Alice",
        "X-OpenWebUI-User-Id": "u-1",
        "X-OpenWebUI-User-Role": "admin",
      }),
      "openwebui",
    );
    expect(subject).not.toBeNull();
    expect(subject?.email).toBe("alice@example.com");
    expect(subject?.name).toBe("Alice");
    expect(subject?.roles).toEqual(["admin"]);
    expect(subject?.groups).toEqual([]);
    expect(subject?.tenant).toBeNull();
    expect(subject?.assurance).toBe("asserted");
    expect(subject?.source).toBe("forwarded_header");
    expect(subject?.issuer).toBe("forwarded:openwebui");
  });

  it("resolves an Eneo subject with comma-separated roles + tenant", () => {
    const subject = resolveForwardedSubject(
      req({
        "X-Eneo-User-Email": "bob@kommun.se",
        "X-Eneo-User-Id": "eneo-7",
        "X-Eneo-Role": "hr-admin, employee",
        "X-Eneo-Tenant-Id": "tenant-42",
        "X-Eneo-Tenant-Name": "Storstad",
      }),
      "eneo",
    );
    expect(subject?.email).toBe("bob@kommun.se");
    expect(subject?.roles).toEqual(["hr-admin", "employee"]);
    expect(subject?.tenant).toEqual({ id: "tenant-42", name: "Storstad" });
  });

  it("resolves a forward-auth subject with groups", () => {
    const subject = resolveForwardedSubject(
      req({
        "X-Forwarded-Email": "carol@example.com",
        "X-Forwarded-User": "carol",
        "X-Forwarded-Groups": "socialtjanst,bygglov",
        "X-Forwarded-Preferred-Username": "carol.k",
      }),
      "forward-auth",
    );
    expect(subject?.email).toBe("carol@example.com");
    expect(subject?.groups).toEqual(["socialtjanst", "bygglov"]);
    expect(subject?.preferredUsername).toBe("carol.k");
    expect(subject?.roles).toEqual([]);
  });

  it("returns null when no identifying header is present", () => {
    expect(resolveForwardedSubject(req({}), "openwebui")).toBeNull();
    // A role header alone (no email/id) does not establish identity.
    expect(
      resolveForwardedSubject(req({ "X-OpenWebUI-User-Role": "admin" }), "openwebui"),
    ).toBeNull();
  });

  it("falls back to id as sub when email is absent", () => {
    const subject = resolveForwardedSubject(req({ "X-Eneo-User-Id": "eneo-7" }), "eneo");
    expect(subject?.sub).toBe("eneo-7");
    expect(subject?.email).toBeNull();
  });

  it("ALL_FORWARDED_USER_HEADERS covers the union of profile headers", () => {
    expect(ALL_FORWARDED_USER_HEADERS).toEqual(
      expect.arrayContaining([
        "x-openwebui-user-email",
        "x-openwebui-user-role",
        "x-eneo-role",
        "x-eneo-tenant-id",
        "x-forwarded-groups",
        "x-forwarded-preferred-username",
      ]),
    );
  });
});

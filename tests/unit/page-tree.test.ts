/**
 * Virtual-filesystem mapping for the collection browse view: URL → decoded
 * path segments, directory listing, file resolution, and href round-trips.
 */
import { describe, expect, it } from "vitest";

import {
  browseHref,
  buildBrowseIndex,
  filesPath,
  fsPathOf,
  listDirectory,
  pushPath,
  resolveFile,
  type BrowseDoc,
} from "@/lib/sources/page-tree";

let nextId = 0;
function doc(
  externalId: string,
  kind: BrowseDoc["kind"] = "web_page",
  fetchedAt: Date | null = null,
  sourceSlug: string | null = null,
  extra: Partial<Pick<BrowseDoc, "title" | "path">> = {},
): BrowseDoc {
  return {
    id: `doc-${nextId++}`,
    externalId,
    kind,
    title: extra.title ?? null,
    provider: null,
    sourceSlug,
    path: extra.path ?? null,
    fetchedAt,
    modifiedAt: null,
  };
}

describe("fsPathOf", () => {
  it("maps a web page to host + segments with a .md extension", () => {
    expect(fsPathOf(doc("https://www.foo.com/bar/baz"))).toEqual(["www.foo.com", "bar", "baz.md"]);
  });

  it("treats e_service and feed_entry like web pages", () => {
    expect(fsPathOf(doc("https://foo.com/a", "e_service"))).toEqual(["foo.com", "a.md"]);
    expect(fsPathOf(doc("https://foo.com/a", "feed_entry"))).toEqual(["foo.com", "a.md"]);
  });

  it("keeps the real filename for file kind", () => {
    expect(fsPathOf(doc("https://foo.com/files/report.pdf", "file"))).toEqual([
      "foo.com",
      "files",
      "report.pdf",
    ]);
  });

  it("maps the host root to index.md", () => {
    expect(fsPathOf(doc("https://www.foo.com"))).toEqual(["www.foo.com", "index.md"]);
    expect(fsPathOf(doc("https://www.foo.com/"))).toEqual(["www.foo.com", "index.md"]);
  });

  it("strips trailing slashes so /bar/ equals /bar", () => {
    expect(fsPathOf(doc("https://foo.com/bar/"))).toEqual(fsPathOf(doc("https://foo.com/bar")));
  });

  it("lowercases the host but not path segments", () => {
    expect(fsPathOf(doc("https://WWW.Foo.COM/Bar"))).toEqual(["www.foo.com", "Bar.md"]);
  });

  it("percent-decodes segments", () => {
    expect(
      fsPathOf(
        doc(
          "https://www.ai.se/sites/default/files/2024-02/study%20of%20gen%C3%A9rative%20ai.pdf",
          "file",
        ),
      ),
    ).toEqual(["www.ai.se", "sites", "default", "files", "2024-02", "study of genérative ai.pdf"]);
  });

  it("keeps a malformed percent sequence raw", () => {
    expect(fsPathOf(doc("https://foo.com/bad%zz", "file"))).toEqual(["foo.com", "bad%zz"]);
  });

  it("appends .md even when the URL already ends in .md", () => {
    expect(fsPathOf(doc("https://foo.com/readme.md"))).toEqual(["foo.com", "readme.md.md"]);
  });

  it("returns null for non-http(s) external ids", () => {
    expect(fsPathOf(doc("push:some-id", "web_page"))).toBeNull();
    expect(fsPathOf(doc("ftp://foo.com/x", "file"))).toBeNull();
    expect(fsPathOf(doc("https://", "web_page"))).toBeNull();
  });
});

describe("buildBrowseIndex + listDirectory", () => {
  const docs = [
    doc("https://www.foo.com/en/news/alpha"),
    doc("https://www.foo.com/en/news/beta"),
    doc("https://www.foo.com/en/news"),
    doc("https://www.foo.com/en"),
    doc("https://www.foo.com/files/report.pdf", "file"),
    doc("https://other.se/start"),
  ];

  it("lists folders first with recursive distinct counts, then files, sorted", () => {
    const listing = listDirectory(buildBrowseIndex(docs), ["www.foo.com"]);
    expect(listing).not.toBeNull();
    expect(listing!.folders).toEqual([
      { type: "folder", name: "en", itemCount: 3 },
      { type: "folder", name: "files", itemCount: 1 },
    ]);
    expect(listing!.files.map((f) => f.name)).toEqual(["en.md"]);
  });

  it("shows a page that is also a folder as both entries", () => {
    const listing = listDirectory(buildBrowseIndex(docs), ["www.foo.com", "en"]);
    expect(listing!.folders).toEqual([{ type: "folder", name: "news", itemCount: 2 }]);
    expect(listing!.files.map((f) => f.name)).toEqual(["news.md"]);
  });

  it("scopes listings to the exact host (lookalike hosts excluded)", () => {
    const lookalike = [...docs, doc("https://www.foo.com.evil.se/x")];
    const listing = listDirectory(buildBrowseIndex(lookalike), ["www.foo.com"]);
    expect(listing!.folders.map((f) => f.name)).toEqual(["en", "files"]);
  });

  it("dedupes http/https and trailing-slash variants", () => {
    const dupes = [
      doc("https://foo.com/page"),
      doc("http://foo.com/page"),
      doc("https://foo.com/page/"),
    ];
    const listing = listDirectory(buildBrowseIndex(dupes), ["foo.com"]);
    expect(listing!.files).toHaveLength(1);
  });

  it("returns null for a directory that does not exist", () => {
    expect(listDirectory(buildBrowseIndex(docs), ["www.foo.com", "nope"])).toBeNull();
  });

  it("returns an empty listing (not null) for the root of an empty index", () => {
    expect(listDirectory(buildBrowseIndex([]), [])).toEqual({ folders: [], files: [] });
  });

  it("maps curated docs under curated/<source-slug> and lists them", () => {
    const docs = [
      doc("intro", "curated", null, "handbook"),
      doc("guide/setup", "curated", null, "handbook"),
    ];
    const index = buildBrowseIndex(docs);
    expect(listDirectory(index, [])?.folders.map((f) => f.name)).toContain("curated");
    expect(listDirectory(index, ["curated"])?.folders.map((f) => f.name)).toEqual(["handbook"]);
    const listing = listDirectory(index, ["curated", "handbook"]);
    expect(listing?.files.map((f) => f.name)).toEqual(["intro.md"]);
    expect(listing?.folders.map((f) => f.name)).toEqual(["guide"]);
  });

  it("drops a curated doc that has no source slug", () => {
    const index = buildBrowseIndex([doc("guide/intro", "curated", null, null)]);
    expect(listDirectory(index, [])).toEqual({ folders: [], files: [] });
  });

  it("maps uploaded files flat under files/<name> keyed by title", () => {
    const docs = [
      doc("uuid-1", "manual_upload", null, null, { title: "Rapport.pdf" }),
      doc("uuid-2", "manual_upload", null, null, { title: "Bilaga.docx" }),
    ];
    const index = buildBrowseIndex(docs);
    expect(listDirectory(index, [])?.folders.map((f) => f.name)).toContain("files");
    expect(listDirectory(index, ["files"])?.files.map((f) => f.name)).toEqual([
      "Bilaga.docx",
      "Rapport.pdf",
    ]);
  });

  it("disambiguates two uploaded files that share a name, keeping the extension", () => {
    const docs = [
      doc("uuid-a", "manual_upload", null, null, { title: "report.pdf" }),
      doc("uuid-b", "manual_upload", null, null, { title: "report.pdf" }),
    ];
    const listing = listDirectory(buildBrowseIndex(docs), ["files"]);
    expect(listing?.files).toHaveLength(2);
    expect(listing?.files.map((f) => f.name).every((n) => n.endsWith(".pdf"))).toBe(true);
  });

  it("maps push docs under push/<source-slug>/<path>/<title>", () => {
    const docs = [
      doc("ext-1", "push", null, "crm", { title: "Onboarding", path: ["HR", "Guides"] }),
      doc("ext-2", "push", null, "crm", { title: "Policy", path: ["HR"] }),
    ];
    const index = buildBrowseIndex(docs);
    expect(listDirectory(index, ["push"])?.folders.map((f) => f.name)).toEqual(["crm"]);
    const hr = listDirectory(index, ["push", "crm", "HR"]);
    expect(hr?.folders.map((f) => f.name)).toEqual(["Guides"]);
    expect(hr?.files.map((f) => f.name)).toEqual(["Policy"]);
    expect(resolveFile(index, ["push", "crm", "HR", "Guides", "Onboarding"])?.id).toBe(docs[0]!.id);
  });

  it("drops a push doc that has no source slug", () => {
    const index = buildBrowseIndex([doc("ext", "push", null, null, { title: "X" })]);
    expect(listDirectory(index, [])).toEqual({ folders: [], files: [] });
  });
});

describe("filesPath / pushPath", () => {
  it("roots uploaded files under files/ and sanitizes separators", () => {
    expect(filesPath("report.pdf")).toEqual(["files", "report.pdf"]);
    expect(filesPath("a/b.pdf")).toEqual(["files", "a-b.pdf"]);
    expect(filesPath("   ")).toEqual(["files", "untitled"]);
  });

  it("roots push docs under push/<slug> and sanitizes each segment", () => {
    expect(pushPath("crm", ["HR", "Guides"], "Onboarding")).toEqual([
      "push",
      "crm",
      "HR",
      "Guides",
      "Onboarding",
    ]);
    expect(pushPath("crm", [], "A/B")).toEqual(["push", "crm", "A-B"]);
  });
});

describe("resolveFile", () => {
  it("resolves a web page through an encode/decode round-trip of browseHref", () => {
    const pdf = doc("https://www.ai.se/files/Fra%CC%8An%20AI-strategi.pdf", "file");
    const index = buildBrowseIndex([pdf]);
    const path = fsPathOf(pdf)!;
    const href = browseHref("ai-se", path);
    expect(href).toBe("/collections/ai-se/browse/www.ai.se/files/Fra%CC%8An%20AI-strategi.pdf");
    // Simulate Next handing back the encoded segments of the href.
    const roundTripped = href
      .replace("/collections/ai-se/browse/", "")
      .split("/")
      .map((s) => decodeURIComponent(s));
    expect(resolveFile(index, roundTripped)?.id).toBe(pdf.id);
  });

  it("resolves the host root index.md", () => {
    const root = doc("https://foo.com");
    expect(resolveFile(buildBrowseIndex([root]), ["foo.com", "index.md"])?.id).toBe(root.id);
  });

  it("picks the freshest fetchedAt among duplicates", () => {
    const older = doc("http://foo.com/page", "web_page", new Date("2026-01-01"));
    const newer = doc("https://foo.com/page", "web_page", new Date("2026-06-01"));
    const index = buildBrowseIndex([older, newer]);
    expect(resolveFile(index, ["foo.com", "page.md"])?.id).toBe(newer.id);
  });

  it("returns null for a folder path", () => {
    const index = buildBrowseIndex([doc("https://foo.com/a/b")]);
    expect(resolveFile(index, ["foo.com", "a"])).toBeNull();
  });
});

describe("browseHref", () => {
  it("links the browse root without a trailing slash", () => {
    expect(browseHref("ai-se", [])).toBe("/collections/ai-se/browse");
  });

  it("percent-encodes each segment", () => {
    expect(browseHref("ai-se", ["foo.com", "a b", "c/d.md"])).toBe(
      "/collections/ai-se/browse/foo.com/a%20b/c%2Fd.md",
    );
  });
});

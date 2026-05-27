import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCrawl } from "@/lib/crawler/crawl-runner";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";

let server: FixtureServer;

beforeAll(async () => {
  server = await startFixtureServer([
    { path: "/", title: "Root", bodyHtml: '<a href="/a">A</a>' },
    { path: "/a", title: "A", bodyHtml: '<a href="/b">B</a>' },
    { path: "/b", title: "B", bodyHtml: '<a href="/c">C</a>' },
    { path: "/c", title: "C", bodyHtml: "<p>C</p>" },
  ]);
});

afterAll(async () => {
  await server.close();
});

describe("crawl depth", () => {
  it.each([
    [0, ["/"]],
    [1, ["/", "/a"]],
    [2, ["/", "/a", "/b"]],
  ])("limits crawl depth to %i", async (depth, expectedPaths) => {
    const visited: string[] = [];
    await runCrawl({
      seedUrl: server.url,
      crawlType: "crawl",
      depth,
      maxRequestsPerMinute: 600,
      onPage: async (page) => {
        visited.push(new URL(page.url).pathname);
      },
    });

    expect(visited.sort()).toEqual(expectedPaths);
  });
});

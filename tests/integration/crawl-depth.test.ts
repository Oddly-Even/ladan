import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCrawl } from "@/lib/crawler/crawl-runner";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";

let server: FixtureServer;

beforeAll(async () => {
  server = await startFixtureServer([
    {
      path: "/",
      title: "Root",
      bodyHtml:
        '<a href="/a">A</a><a href="/outside">Outside</a><a href="/login">Login</a><a href="/loggain?redirect=%2Fstatistik%2Ffamily%2F211%3Ftriggerlogin%3D1">Loggain</a>',
    },
    { path: "/a", title: "A", bodyHtml: '<a href="/a/b">B</a><a href="/outside">Outside</a>' },
    { path: "/a/b", title: "B", bodyHtml: '<a href="/a/b/c">C</a>' },
    { path: "/a/b/c", title: "C", bodyHtml: "<p>C</p>" },
    { path: "/outside", title: "Outside", bodyHtml: "<p>Outside</p>" },
  ]);
});

afterAll(async () => {
  await server.close();
});

describe("crawl depth", () => {
  it.each([
    [0, ["/"]],
    [1, ["/", "/a", "/outside"]],
    [2, ["/", "/a", "/a/b", "/outside"]],
  ])("limits crawl depth to %i", async (depth, expectedPaths) => {
    const visited: string[] = [];
    const outcome = await runCrawl({
      seedUrl: server.url,
      crawlType: "crawl",
      depth,
      maxRequestsPerMinute: 600,
      onPage: async (page) => {
        visited.push(new URL(page.url).pathname);
      },
    });

    expect(visited.sort()).toEqual(expectedPaths);
    expect(outcome.failedCount).toBe(0);
  });

  it("can crawl the whole URL path prefix without a depth limit", async () => {
    const visited: string[] = [];
    await runCrawl({
      seedUrl: `${server.url}/a`,
      crawlType: "crawl",
      depth: 0,
      crawlScope: "path_prefix",
      maxRequestsPerMinute: 600,
      onPage: async (page) => {
        visited.push(new URL(page.url).pathname);
      },
    });

    expect(visited.sort()).toEqual(["/a", "/a/b", "/a/b/c"]);
  });
});

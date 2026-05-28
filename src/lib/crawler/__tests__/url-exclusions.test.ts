import { describe, expect, it } from "vitest";
import { isExcludedCrawlUrl } from "../url-exclusions";

describe("common crawl URL exclusions", () => {
  it.each([
    "https://example.test/loggain?redirect=%2Fstatistik%2Ffamily%2F211%3Ftriggerlogin%3D1",
    "https://example.test/login",
    "https://example.test/login?next=%2Fservice",
    "https://example.test/logout",
    "https://example.test/sign-in",
    "https://example.test/signout?returnTo=%2F",
    "https://example.test/service?triggerlogin=1",
  ])("excludes auth/navigation noise: %s", (url) => {
    expect(isExcludedCrawlUrl(url)).toBe(true);
  });

  it.each([
    "https://example.test/",
    "https://example.test/statistik/family/211",
    "https://example.test/tjanst/login-som-god-man",
  ])("keeps ordinary content URLs: %s", (url) => {
    expect(isExcludedCrawlUrl(url)).toBe(false);
  });
});

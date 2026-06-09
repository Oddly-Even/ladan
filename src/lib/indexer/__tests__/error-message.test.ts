import { describe, expect, it } from "vitest";
import { APICallError } from "@ai-sdk/provider";
import { describeIndexingError } from "../error-message";

describe("describeIndexingError", () => {
  it("unpacks an APICallError into status + body snippet", () => {
    const err = new APICallError({
      message: "Invalid JSON response",
      url: "https://provider.example/v1/embeddings",
      requestBodyValues: {},
      statusCode: 413,
      responseBody: "<html><body>\n  Payload Too Large\n</body></html>",
    });
    const msg = describeIndexingError(err);
    expect(msg).toContain("HTTP 413");
    expect(msg).toContain("Payload Too Large");
    // Whitespace collapsed so the HTML body reads as one line.
    expect(msg).not.toContain("\n");
  });

  it("includes the status even when the body is empty", () => {
    const err = new APICallError({
      message: "Invalid JSON response",
      url: "https://provider.example/v1/embeddings",
      requestBodyValues: {},
      statusCode: 502,
      responseBody: undefined,
    });
    expect(describeIndexingError(err)).toBe("Invalid JSON response (HTTP 502)");
  });

  it("truncates an oversized response body", () => {
    const err = new APICallError({
      message: "Invalid JSON response",
      url: "https://provider.example/v1/embeddings",
      requestBodyValues: {},
      statusCode: 500,
      responseBody: "x".repeat(2000),
    });
    const msg = describeIndexingError(err);
    expect(msg).toContain("…");
    expect(msg.length).toBeLessThan(700);
  });

  it("falls back to the message for a plain Error", () => {
    expect(describeIndexingError(new Error("boom"))).toBe("boom");
  });

  it("stringifies a non-Error throw", () => {
    expect(describeIndexingError("nope")).toBe("nope");
  });
});

import { describe, expect, it } from "vitest";

import { previewTags } from "./previewTags";

describe("previewTags", () => {
  it("adds absolute canonical, og:url and og:image for an https site", () => {
    const tags = previewTags("https://example.org/", "abc123");
    expect(tags).toContain('<link rel="canonical" href="https://example.org/" />');
    expect(tags).toContain('<meta property="og:image" content="https://example.org/og.jpg?v=abc123" />');
    expect(tags).toContain('<meta name="twitter:image" content="https://example.org/og.jpg?v=abc123" />');
  });

  it("adds nothing without a usable site URL", () => {
    expect(previewTags(undefined, "abc123")).toBe("");
    expect(previewTags("", "abc123")).toBe("");
    expect(previewTags("http://example.org", "abc123")).toBe("");
    expect(previewTags("https://example.org/path", "abc123")).toBe("");
    expect(previewTags('https://ex"ample.org', "abc123")).toBe("");
  });
});

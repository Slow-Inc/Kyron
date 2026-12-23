import { describe, expect, it } from "vitest";
import { chunkDocumentContent } from "./document-search.ts";

describe("chunkDocumentContent", () => {
  it("fills each chunk up to the limit when no emoji is in the way", () => {
    const contents = chunkDocumentContent("abcdefgh", 3).map((chunk) => chunk.content);
    expect(contents).toEqual(["abc", "def", "gh"]);
  });

  it("refuses a limit too small to hold an emoji", () => {
    expect(() => chunkDocumentContent("😀", 1)).toThrow(RangeError);
  });

  it.each([2, 3, 4, 5, 6, 7])("keeps emoji whole at every %i-character boundary", (limit) => {
    const content = "a😀bc😀😀def😀กข😀g😀😀😀h";
    const chunks = chunkDocumentContent(content, limit);

    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.map((chunk) => chunk.content).join("")).toBe(content);
    for (const chunk of chunks) {
      expect(chunk.content).not.toMatch(/\p{Surrogate}/u);
      expect(chunk.content.length).toBeLessThanOrEqual(limit);
      expect(content.slice(chunk.charStart, chunk.charEnd)).toBe(chunk.content);
    }
  });
});

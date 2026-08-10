import { describe, expect, test } from "bun:test";
import { matchesGlob } from "../src/glob.js";

describe("glob policy matching", () => {
  test("supports exact, star and recursive patterns", () => {
    expect(matchesGlob("src/catalog.js", "src/**")).toBe(true);
    expect(matchesGlob("src/deep/catalog.js", "src/**")).toBe(true);
    expect(matchesGlob(".env.local", ".env.*")).toBe(true);
    expect(matchesGlob("tests/catalog.test.js", "src/**")).toBe(false);
  });
});

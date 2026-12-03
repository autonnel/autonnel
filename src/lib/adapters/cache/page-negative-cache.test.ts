import { describe, it, expect } from "vitest";
import { CACHE_TTL, withJitter } from "./index";

describe("withJitter", () => {
  it("stays within +/-10% of the base TTL", () => {
    for (let i = 0; i < 1000; i++) {
      const j = withJitter(CACHE_TTL.PAGE);
      expect(j).toBeGreaterThanOrEqual(Math.round(CACHE_TTL.PAGE * 0.9));
      expect(j).toBeLessThanOrEqual(Math.round(CACHE_TTL.PAGE * 1.1));
    }
  });

  it("produces a spread of values (not a constant)", () => {
    const values = new Set(Array.from({ length: 50 }, () => withJitter(CACHE_TTL.PAGE)));
    expect(values.size).toBeGreaterThan(1);
  });
});

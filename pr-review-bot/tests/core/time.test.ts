import { describe, expect, it } from "vitest";
import { isQuietDay, isStale, relTs } from "../../src/core/time.js";

describe("relTs", () => {
  it("renders a Discord relative timestamp in seconds", () => {
    expect(relTs(1_756_000_000_000)).toBe("<t:1756000000:R>");
  });

  it("floors sub-second precision so the same second yields the same token", () => {
    expect(relTs(1_756_000_000_999)).toBe(relTs(1_756_000_000_000));
  });

  it("handles epoch zero without producing a negative token", () => {
    expect(relTs(0)).toBe("<t:0:R>");
  });
});

describe("isStale", () => {
  const NOW = 1_756_000_000_000;
  const THRESHOLD = 30 * 60_000;

  it("is not stale immediately after a sync", () => {
    expect(isStale(NOW, NOW, THRESHOLD)).toBe(false);
  });

  it("is not stale one millisecond inside the threshold", () => {
    expect(isStale(NOW - THRESHOLD + 1, NOW, THRESHOLD)).toBe(false);
  });

  it("is stale once the threshold is reached", () => {
    expect(isStale(NOW - THRESHOLD, NOW, THRESHOLD)).toBe(true);
  });

  it("treats a never-synced store as stale, so a fresh deploy says so", () => {
    expect(isStale(null, NOW, THRESHOLD)).toBe(true);
  });
});

describe("isQuietDay", () => {
  const P = [{ from: "2026-12-23", through: "2027-01-03" }];

  it("is false the day before a period", () => {
    expect(isQuietDay("2026-12-22", P)).toBe(false);
  });

  it("is true on the first and last day", () => {
    expect(isQuietDay("2026-12-23", P)).toBe(true);
    expect(isQuietDay("2027-01-03", P)).toBe(true);
  });

  it("is true across a year boundary", () => {
    expect(isQuietDay("2026-12-31", P)).toBe(true);
    expect(isQuietDay("2027-01-01", P)).toBe(true);
  });

  it("is false the day after a period", () => {
    expect(isQuietDay("2027-01-04", P)).toBe(false);
  });

  it("is false for an empty list", () => {
    expect(isQuietDay("2026-12-25", [])).toBe(false);
  });
});

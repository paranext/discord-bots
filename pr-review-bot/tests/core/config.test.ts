import { describe, expect, it } from "vitest";
import { ConfigError, config, loadConfig } from "../../config/config.js";

describe("config", () => {
  it("gives every urgency level a distinct rank", () => {
    const ranks = config.urgencies.map((u) => u.rank);
    expect(new Set(ranks).size).toBe(ranks.length);
  });

  it("requires a note only for blocking", () => {
    const requiring = config.urgencies.filter((u) => u.requiresNote).map((u) => u.key);
    expect(requiring).toEqual(["blocking"]);
  });

  it("offers Blocking, In cycle and Cool-down, in that order, as plain labels", () => {
    // Shape Up levels: they name what is waiting, not a guess at timing, and
    // no level carries an icon.
    expect(config.urgencies.map((u) => [u.key, u.label, u.emoji, u.rank, u.requiresNote])).toEqual([
      ["blocking", "Blocking", null, 0, true],
      ["inCycle", "In cycle", null, 1, false],
      ["coolDown", "Cool-down", null, 2, false],
    ]);
  });

  it("keeps every description within Discord's 100-character option cap", () => {
    for (const u of config.urgencies) {
      expect(u.description.length).toBeGreaterThan(0);
      expect(u.description.length).toBeLessThanOrEqual(100);
    }
  });

  it("keeps the retired levels for display only, each ranked with the level that replaced it", () => {
    // Records filed under a retired level keep showing it as it was labelled.
    expect(config.retiredUrgencies.map((u) => [u.key, u.label, u.emoji])).toEqual([
      ["soon", "Soon", null],
      ["thisWeek", "This week", "🧊"],
    ]);
    const rankOf = (key: string) => config.urgencies.find((u) => u.key === key)!.rank;
    expect(config.retiredUrgencies.map((u) => u.rank)).toEqual([rankOf("inCycle"), rankOf("coolDown")]);
    // No key is both offered and retired.
    const offered = new Set<string>(config.urgencies.map((u) => u.key));
    for (const u of config.retiredUrgencies) expect(offered.has(u.key)).toBe(false);
  });

  it("keeps every reopenable row inside Recently cleared", () => {
    // A reopen option for a row with no "Recently cleared" line is a menu entry
    // with nothing in the body to explain it.
    expect(config.recentlyClearedMs).toBeGreaterThanOrEqual(config.reopenWindowMs);
  });

  it("gives every quiet period real dates in order", () => {
    // A typo here silently mutes nothing, or mutes the wrong days: catch it in CI.
    const isRealDate = (d: string) =>
      /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;
    for (const p of config.quietPeriods) {
      expect(isRealDate(p.from), p.from).toBe(true);
      expect(isRealDate(p.through), p.through).toBe(true);
      expect(p.from <= p.through, `${p.from} after ${p.through}`).toBe(true);
    }
  });

  it("is quiet over the 2026 Christmas break", () => {
    expect(config.quietPeriods).toContainEqual({ from: "2026-12-23", through: "2027-01-03" });
  });
});

describe("loadConfig", () => {
  const A = "111111111111111111";
  const B = "222222222222222222";

  it("reads both channel ids from env", () => {
    const loaded = loadConfig({ REVIEW_CHANNEL_IDS: `${A},${B}`, DIGEST_CHANNEL_ID: A });
    expect(loaded.allowedChannelIds).toEqual([A, B]);
    expect(loaded.digestChannelId).toBe(A);
  });

  it("trims spaces and drops empty segments", () => {
    const loaded = loadConfig({ REVIEW_CHANNEL_IDS: ` ${A} , ${B},`, DIGEST_CHANNEL_ID: A });
    expect(loaded.allowedChannelIds).toEqual([A, B]);
  });

  it("names a missing binding", () => {
    expect(() => loadConfig({ DIGEST_CHANNEL_ID: A })).toThrow(ConfigError);
    expect(() => loadConfig({ DIGEST_CHANNEL_ID: A })).toThrow(/REVIEW_CHANNEL_IDS/);
    expect(() => loadConfig({ REVIEW_CHANNEL_IDS: A })).toThrow(ConfigError);
    expect(() => loadConfig({ REVIEW_CHANNEL_IDS: A })).toThrow(/DIGEST_CHANNEL_ID/);
  });

  it("rejects a non-snowflake", () => {
    const env = { REVIEW_CHANNEL_IDS: "REPLACE_WITH_REVIEW_CHANNEL_ID", DIGEST_CHANNEL_ID: A };
    expect(() => loadConfig(env)).toThrow(ConfigError);
    expect(() => loadConfig(env)).toThrow(/REVIEW_CHANNEL_IDS/);
  });

  it("requires the digest channel to be an allowed channel", () => {
    const env = { REVIEW_CHANNEL_IDS: A, DIGEST_CHANNEL_ID: B };
    expect(() => loadConfig(env)).toThrow(ConfigError);
    expect(() => loadConfig(env)).toThrow(/DIGEST_CHANNEL_ID/);
  });

  it("rejects a list that is only commas", () => {
    expect(() => loadConfig({ REVIEW_CHANNEL_IDS: " , ", DIGEST_CHANNEL_ID: A })).toThrow(
      ConfigError,
    );
  });
});

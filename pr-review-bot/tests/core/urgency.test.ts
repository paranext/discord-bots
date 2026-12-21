import { describe, expect, it } from "vitest";
import { config as baseConfig, type UrgencyLevel } from "../../config/config.js";
import {
  displayedUrgencyLevel,
  noteRequiredLevel,
  urgencyMarkFor,
  urgencyFor,
  urgencyLevel,
  urgencyText,
} from "../../src/core/urgency.js";
import { type PrRecord } from "../../src/core/record.js";
import { testRecord } from "../../fixtures/records.js";

const T0 = 1_756_000_000_000;

const WITH_EMOJI: UrgencyLevel = {
  key: "blocking",
  emoji: "🔥",
  label: "Blocking",
  description: "Something is stuck until this is reviewed. Needs a note.",
  rank: 0,
  requiresNote: true,
};

const WITHOUT_EMOJI: UrgencyLevel = {
  key: "inCycle",
  emoji: null,
  label: "In cycle",
  description: "This cycle's work is waiting on it.",
  rank: 1,
  requiresNote: false,
};

function rec(overrides: Partial<PrRecord> = {}): PrRecord {
  const base = testRecord({
    pr: { owner: "paranext", repo: "paranext-core", number: 1 },
    channelId: "chan",
    messageId: "msg",
    messageTimestamp: T0,
    title: "PT-1 Some change",
    prAuthorLogin: "jolie",
    isDraft: false,
  });
  return { ...base, ...overrides };
}

describe("urgencyText", () => {
  it("joins emoji and label when the level has an emoji", () => {
    expect(urgencyText(WITH_EMOJI)).toBe("🔥 Blocking");
  });

  it("returns the bare label with no leading space when the emoji is null", () => {
    expect(urgencyText(WITHOUT_EMOJI)).toBe("In cycle");
  });

  it("bolds the label only, leaving the emoji outside the markdown", () => {
    expect(urgencyText(WITH_EMOJI, { bold: true })).toBe("🔥 **Blocking**");
    expect(urgencyText(WITHOUT_EMOJI, { bold: true })).toBe("**In cycle**");
  });
});

describe("urgencyMarkFor", () => {
  const withEmoji = {
    ...baseConfig,
    urgencies: baseConfig.urgencies.map((u) => (u.key === "blocking" ? { ...u, emoji: "🔥" } : u)),
  };

  it("returns the label when the level has no emoji, so a claimed row still says how urgent it is", () => {
    expect(urgencyMarkFor(rec({ urgency: "blocking" }), baseConfig)).toBe("Blocking");
  });

  it("returns the emoji alone when the level has one", () => {
    expect(urgencyMarkFor(rec({ urgency: "blocking" }), withEmoji)).toBe("🔥");
  });

  it("returns null for a record with no urgency", () => {
    expect(urgencyMarkFor(rec({ urgency: null }), baseConfig)).toBeNull();
  });

  it("returns a retired level's emoji, or its label when it has none", () => {
    expect(urgencyMarkFor(rec({ urgency: "soon" }), baseConfig)).toBe("Soon");
    expect(urgencyMarkFor(rec({ urgency: "thisWeek" }), baseConfig)).toBe("🧊");
  });

  it("returns null for a key the config no longer lists", () => {
    expect(urgencyMarkFor(rec({ urgency: "retired" as never }), baseConfig)).toBeNull();
  });
});

describe("urgencyLevel", () => {
  it("finds the level matching a key", () => {
    expect(urgencyLevel("coolDown", baseConfig)?.key).toBe("coolDown");
  });

  it("does not resolve a retired key, so a submission cannot choose one", () => {
    expect(urgencyLevel("soon", baseConfig)).toBeNull();
    expect(urgencyLevel("thisWeek", baseConfig)).toBeNull();
  });

  it("returns null for no key and for a key the config does not list", () => {
    expect(urgencyLevel(null, baseConfig)).toBeNull();
    expect(urgencyLevel("", baseConfig)).toBeNull();
    expect(urgencyLevel("retired", baseConfig)).toBeNull();
  });
});

describe("noteRequiredLevel", () => {
  it("returns the level that requires a note", () => {
    expect(noteRequiredLevel(baseConfig)?.key).toBe("blocking");
  });

  it("returns null when no level requires one", () => {
    const config = { ...baseConfig, urgencies: baseConfig.urgencies.map((u) => ({ ...u, requiresNote: false })) };
    expect(noteRequiredLevel(config)).toBeNull();
  });
});

describe("urgencyFor", () => {
  it("finds the level matching the record's urgency key", () => {
    expect(urgencyFor(rec({ urgency: "blocking" }), baseConfig)?.key).toBe("blocking");
  });

  it("returns null for a record with no urgency", () => {
    expect(urgencyFor(rec({ urgency: null }), baseConfig)).toBeNull();
  });

  it("returns null for an urgency key the config no longer lists", () => {
    expect(urgencyFor(rec({ urgency: "retired" as never }), baseConfig)).toBeNull();
  });
});

describe("displayedUrgencyLevel", () => {
  it("resolves an offered key to the offered level", () => {
    expect(displayedUrgencyLevel("inCycle", baseConfig)?.label).toBe("In cycle");
  });

  it("resolves a retired key to the retired level, as it was labelled when filed", () => {
    expect(displayedUrgencyLevel("soon", baseConfig)).toMatchObject({ label: "Soon", emoji: null });
    expect(displayedUrgencyLevel("thisWeek", baseConfig)).toMatchObject({ label: "This week", emoji: "🧊" });
  });

  it("returns null for no key and for a key neither list has", () => {
    expect(displayedUrgencyLevel(null, baseConfig)).toBeNull();
    expect(displayedUrgencyLevel("urgent", baseConfig)).toBeNull();
  });
});

import type { Config, UrgencyKey, UrgencyLevel } from "../../config/config.js";
import type { PrRecord } from "./record.js";

/**
 * The one place an urgency key is resolved against the configured levels, and
 * the one place a level is turned into display text.
 *
 * Both exist because an urgency level's emoji is OPTIONAL. Six call sites used
 * to interpolate `${level.emoji} ${level.label}` directly, which puts a leading
 * space in front of every level that has no emoji, and one of them recovered
 * the emoji alone by splitting that string on its first space — which returns
 * the label's first word, not an emoji, exactly when there is no emoji.
 */

/**
 * Keys retired by the Shape Up rename (issue #6), and what each became. They
 * outlive the rename in four places: records already in the store, forms
 * opened before the deploy, "Fix and retry" stashes, and older copies of the
 * Claude Code plugin. `parseSubmission` translates the incoming ones, and the
 * schema 8 → 9 step translates the stored ones; nothing else should name them.
 */
export const LEGACY_URGENCY_KEYS: Readonly<Record<string, UrgencyKey>> = {
  soon: "inCycle",
  thisWeek: "coolDown",
};

/** The current key for a retired one; any other key, unknown ones included,
 *  unchanged — judging those is `urgencyLevel`'s job. */
export function canonicalUrgencyKey(key: string): string {
  return Object.hasOwn(LEGACY_URGENCY_KEYS, key) ? LEGACY_URGENCY_KEYS[key]! : key;
}

/** Null for no key, and for a key the config no longer lists — a stored record
 *  can outlive the level it was filed under, and a modal can be submitted after
 *  a config deploy removed the level it offered. */
export function urgencyLevel(key: string | null, config: Config): UrgencyLevel | null {
  if (key === null) return null;
  return config.urgencies.find((u) => u.key === key) ?? null;
}

export function urgencyFor(record: PrRecord, config: Config): UrgencyLevel | null {
  return urgencyLevel(record.urgency, config);
}

/** `"🔥 Blocking"` for a level with an emoji, or `"In cycle"` for one without. `bold` wraps the
 *  label only, so the emoji is never inside the markdown. */
export function urgencyText(level: UrgencyLevel, options: { bold?: boolean } = {}): string {
  const label = options.bold === true ? `**${level.label}**` : level.label;
  return level.emoji === null ? label : `${level.emoji} ${label}`;
}

/** The shortest mark for the record's urgency, for spots with little room
 *  (claimed rows, claim/resolve menu options): the level's emoji if it has one,
 *  otherwise its whole label — never part of it. Null only for a record with no
 *  urgency or a key the config no longer lists.
 *
 *  Falls back to the label because these spots once showed the emoji alone, so
 *  a level without one looked the same as no urgency, and a claimed Blocking PR
 *  must still read as Blocking (issue #6). */
export function urgencyMarkFor(record: PrRecord, config: Config): string | null {
  const level = urgencyFor(record, config);
  if (level === null) return null;
  return level.emoji ?? level.label;
}

/** The level whose selection requires a note, or null if none does. */
export function noteRequiredLevel(config: Config): UrgencyLevel | null {
  return config.urgencies.find((u) => u.requiresNote) ?? null;
}

import type { Config, RetiredUrgencyLevel, UrgencyLevel } from "../../config/config.js";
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

/** An offered level, or a retired one a stored record still carries. */
export type DisplayedUrgencyLevel = UrgencyLevel | RetiredUrgencyLevel;

/** The OFFERED level for a key: the only lookup that decides whether a
 *  submission's urgency is valid, so a retired key resolves to null here.
 *  Null for no key, and for a key the config no longer lists — a modal can be
 *  submitted after a config deploy removed the level it offered. */
export function urgencyLevel(key: string | null, config: Config): UrgencyLevel | null {
  if (key === null) return null;
  return config.urgencies.find((u) => u.key === key) ?? null;
}

/** The level to SHOW for a stored key: an offered level, or a retired one, so a
 *  record filed under a retired level keeps its original label. Null for no
 *  key, and for a key neither list has — a stored record can outlive the level
 *  it was filed under. */
export function displayedUrgencyLevel(key: string | null, config: Config): DisplayedUrgencyLevel | null {
  if (key === null) return null;
  return urgencyLevel(key, config) ?? config.retiredUrgencies.find((u) => u.key === key) ?? null;
}

export function urgencyFor(record: PrRecord, config: Config): DisplayedUrgencyLevel | null {
  return displayedUrgencyLevel(record.urgency, config);
}

/** `"🔥 Blocking"` for a level with an emoji, or `"In cycle"` for one without. `bold` wraps the
 *  label only, so the emoji is never inside the markdown. */
export function urgencyText(level: DisplayedUrgencyLevel, options: { bold?: boolean } = {}): string {
  const label = options.bold === true ? `**${level.label}**` : level.label;
  return level.emoji === null ? label : `${level.emoji} ${label}`;
}

/** The shortest mark for the record's urgency, for spots with little room
 *  (claimed digest rows in `render/digest.ts`, and claim/resolve menu options
 *  in `ranking.ts`): the level's emoji if it has one,
 *  otherwise its whole label — never part of it. Null only for a record with no
 *  urgency or a key the config no longer lists.
 *
 *  Falls back to the label because with the emoji alone a level without one
 *  would look the same as no urgency, and a claimed Blocking PR must still read
 *  as Blocking. */
export function urgencyMarkFor(record: PrRecord, config: Config): string | null {
  const level = urgencyFor(record, config);
  if (level === null) return null;
  return level.emoji ?? level.label;
}

/** The level whose selection requires a note, or null if none does. */
export function noteRequiredLevel(config: Config): UrgencyLevel | null {
  return config.urgencies.find((u) => u.requiresNote) ?? null;
}

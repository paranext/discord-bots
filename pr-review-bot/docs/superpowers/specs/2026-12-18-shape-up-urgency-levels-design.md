# Shape Up urgency levels — design

Issue: https://github.com/paranext/discord-bots/issues/6

## Intent

Replace the urgency levels 🔥 Blocking / Soon / 🧊 This week with **Blocking / In cycle / Cool-down**, plain labels with no emojis. "Soon" and "This week" were hard to tell apart; the new levels describe what is waiting, in words the team already plans with. The issue has the full reasoning.

## Goals

- The `/review-request` form shows each level's **name with its meaning as a subtitle** (the select option's description).
- Everywhere else (request message, digest rows, claimed rows, claim/resolve menus, daily post) shows **only the short name**.
- **Existing use of the bot is unaffected by the deploy.** Requests already in the store, forms open at deploy time, "Fix and retry" stashes, and older copies of the Claude Code plugin all keep working.

## Non-goals

- Renaming the form field. It stays **Urgency**.
- Keeping a one-click rollback working after this deploy (see Approaches).

## Levels

| Rank | Key | Label | Form subtitle | Note |
|---|---|---|---|---|
| 0 | `blocking` | Blocking | Something is stuck until this is reviewed. Needs a note. | required |
| 1 | `inCycle` | In cycle | This cycle's work is waiting on it. | optional |
| 2 | `coolDown` | Cool-down | Side work, not part of the cycle. Still reviewed within the week. | optional |

All have `emoji: null`. Subtitles are under Discord's 100-character option cap. Subtitle text is my call; adjust freely.

The subtitle becomes a config field on `UrgencyLevel` (e.g. `description`), so the modal no longer hardcodes the Blocking text.

## Approaches considered

- **A. Rename keys, upgrade saved data (chosen).** Keys become `blocking` / `inCycle` / `coolDown`. Code and UI use the same names; old names live only in the upgrade step and one alias map.
- **B. Rename keys, translate on every read.** Rollback-friendlier, but the translation lingers in every read path and direct key comparisons are easy to miss.
- **C. Keep old keys, change labels only.** Smallest, but the code and plugin say `soon` where the UI says "In cycle".

**Deploy strategy:** one deploy, roll forward on trouble. A two-deploy expand/contract would keep rollback available, but the change is low-risk, the store's rollback guard keeps data intact (the bot refuses to serve rather than corrupt), and all eight earlier schema steps used roll-forward.

## How old keys are handled (approach A)

One alias map, `soon → inCycle`, `thisWeek → coolDown`, used at every place an old key can enter:

1. **Saved records:** schema step 8 → 9 rewrites `record.urgency`. The rewrite also re-runs on every load, like the existing strips, so an old-build process writing `soon` during rollout is corrected on the next load.
2. **Retry stash:** the same step rewrites stashed `values.urgency`, so "Fix and retry" prefills the right option.
3. **Modal submits** from forms opened before the deploy: `soon` / `thisWeek` are accepted and stored as the new key.
4. **HTTP API** (older plugin copies): aliases accepted. An unknown key is still rejected, and the message lists only the new keys.
5. **Old-build readers during rollout** see an unknown key and show the row with no label until the next new-build tick. Cosmetic only, and already handled.

## Display changes

- Claimed rows and claim/resolve menu options fall back to the label when a level has no emoji (`urgencyEmojiFor` callers in `src/core/ranking.ts` and `src/core/render/digest.ts`). A level with an emoji still shows the emoji. One test keeps a test-only level with an emoji.
- Request message and digest open rows already render the label only; no change beyond the config.

## Also updated (per the issue)

- `src/core/render/rejection.ts` lists the new keys and labels.
- `claude-plugin/skills/request-review/SKILL.md`: new keys and labels. `inCycle` is the default, `coolDown` for side work, `blocking` only when something concrete is waiting.
- README: example line and a short explanation of the three levels, including that Cool-down is still reviewed within the week.
- The 2026-08-26 design spec's decision table.
- Tests, `fixtures/records.ts`, regenerated `preview/out/embeds.json`.

## Left to the builder

- Exact name of the new config field and where the alias map lives (`src/core/urgency.ts` is the natural home).
- Exact text for the menu-option label fallback, as long as the PR title stays the part that survives clamping.

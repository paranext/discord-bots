# Shape Up urgency levels — design

Issue: https://github.com/paranext/discord-bots/issues/6

## Intent

Replace the urgency levels 🔥 Blocking / Soon / 🧊 This week with **Blocking / In cycle / Cool-down**, plain labels with no emojis. "Soon" and "This week" were hard to tell apart; the new levels describe what is waiting, in words the team already plans with. The issue has the full reasoning.

## Goals

- The `/review-request` form shows each level's **name with its meaning as a subtitle** (the select option's description).
- Everywhere else (request message, digest rows, claimed rows, claim/resolve menus, daily post) shows **only the short name**.
- **Requests already on the list keep their level.** A request filed as Soon or This week still shows that label, and ranks with the level that replaced it, until it ages out.
- **Only the new levels are accepted after the deploy.** A submission naming `soon` or `thisWeek`, from the form or the HTTP API, is rejected like any unknown urgency.

## Non-goals

- Renaming the form field. It stays **Urgency**.
- Rewriting stored data. Records and "Fix and retry" stashes keep the key they were saved with.

## Levels

| Rank | Key | Label | Form subtitle | Note |
|---|---|---|---|---|
| 0 | `blocking` | Blocking | Something is stuck until this is reviewed. Needs a note. | required |
| 1 | `inCycle` | In cycle | This cycle's work is waiting on it. | optional |
| 2 | `coolDown` | Cool-down | Side work, not part of the cycle. Still reviewed within a week. | optional |

All have `emoji: null`. Subtitles are under Discord's 100-character option cap. Subtitle text is my call; adjust freely.

The subtitle becomes a config field on `UrgencyLevel` (e.g. `description`), so the modal no longer hardcodes the Blocking text.

## Approaches considered

- **A. Rename keys, keep the old ones as retired display-only levels (chosen).** Keys become `blocking` / `inCycle` / `coolDown`. `soon` and `thisWeek` stay in config, in a separate `retiredUrgencies` list, so stored records still render as they were filed; nothing accepts them on submit.
- **B. Rename keys, upgrade saved data and alias old keys on submit.** Rewrites what already-filed requests say in the digest, and keeps accepting keys the team has stopped using.
- **C. Keep old keys, change labels only.** Smallest, but the code and plugin say `soon` where the UI says "In cycle".

**Deploy strategy:** one deploy, no schema change. Rolling back is a redeploy: the old build reads the new keys as unknown and shows those rows with no label, which is cosmetic.

## How old keys are handled (approach A)

Retired levels live in `config.retiredUrgencies`, apart from the offered `config.urgencies`:

| Key | Label | Emoji | Ranks with |
|---|---|---|---|
| `soon` | Soon | none | `inCycle` (rank 1) |
| `thisWeek` | This week | 🧊 | `coolDown` (rank 2) |

These are the labels and emoji the levels had before the rename.

1. **Saved records:** unchanged in the store. Rendering resolves a key against both lists (`displayedUrgencyLevel`), so a `soon` row still reads "Soon" in the digest, the claimed row and the claim/resolve menus, and ranks with In cycle.
2. **Submits, modal and HTTP API:** validation resolves only offered levels (`urgencyLevel`), so `soon` / `thisWeek` are rejected as `invalid-urgency`. The rejection lists only Blocking, In cycle and Cool-down (the API message only `blocking, inCycle, coolDown`).
3. **Retry stash:** a stash holding a retired key reopens the form with no urgency preselected; the user picks a current level.
4. **Deploy overlap:** a form opened on the old build and submitted to the new one sends `soon` / `thisWeek` and gets the rejection with a "Fix and retry" form. That is accepted: the user re-picks a level once. An older plugin copy gets a 422 naming the current keys.

## Display changes

- Claimed rows and claim/resolve menu options fall back to the label when a level has no emoji (`urgencyMarkFor` callers in `src/core/ranking.ts` and `src/core/render/digest.ts`). A level with an emoji still shows the emoji, which is how a retired This week row still shows 🧊. One test keeps a test-only level with an emoji.
- Request message and digest open rows already render the label only. With no emoji, a Blocking open row would look like an In cycle one, so digest open rows render the Blocking label in bold.

## Also updated (per the issue)

- `src/core/render/rejection.ts` needs no change: it builds its list of levels from `config.urgencies`, so it lists the new keys and labels and never the retired ones.
- `config/config.ts`: `retiredUrgencies` keeps Soon and This week, display-only, so requests filed under them read as they did. No store schema change.
- `claude-plugin/skills/request-review/SKILL.md`: new keys and labels. no default between `inCycle` and `coolDown`: Claude infers the level from the PR and conversation and states its reason in the summary line, or asks when nothing points either way; `blocking` only when something concrete is waiting.
- README: example line and a short explanation of the three levels, including that Cool-down is still reviewed within a week.
- The 2026-08-26 design spec's decision table.
- Tests and `fixtures/records.ts`. (`preview/out/embeds.json` is gitignored and regenerates on CI/preview.)

## Left to the builder

- Exact name of the new config field.
- Exact text for the menu-option label fallback, as long as the PR title stays the part that survives clamping.

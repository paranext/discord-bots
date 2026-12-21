# Shape Up Urgency Levels Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace 🔥 Blocking / Soon / 🧊 This week with Blocking / In cycle / Cool-down (keys `blocking` / `inCycle` / `coolDown`). From the deploy on, only the new keys are accepted; requests already on the list keep showing the level they were filed under.

**Architecture:** Levels live in `config/config.ts`. The retired `soon` / `thisWeek` stay in config as a separate, display-only `retiredUrgencies` list: `urgencyLevel` (the submit-side lookup) sees only the offered levels, so `parseSubmission` rejects a retired key from the modal and the HTTP API alike, while `displayedUrgencyLevel` (the render-side lookup) also finds the retired ones. Stored data is not touched: no schema step. Icon-only display spots fall back to the label.

**Tech Stack:** TypeScript, Cloudflare Workers + Durable Objects, Vitest (`npm test`), ESLint (`npm run lint`), `tsc` (`npm run typecheck`). Run all commands from `pr-review-bot/`.

**Spec:** `pr-review-bot/docs/superpowers/specs/2026-12-18-shape-up-urgency-levels-design.md` (issue paranext/discord-bots#6)

## Global Constraints

- Levels, in rank order, all `emoji: null`:
  - rank 0, `blocking`, "Blocking", `requiresNote: true`, description "Something is stuck until this is reviewed. Needs a note."
  - rank 1, `inCycle`, "In cycle", `requiresNote: false`, description "This cycle's work is waiting on it."
  - rank 2, `coolDown`, "Cool-down", `requiresNote: false`, description "Side work, not part of the cycle. Still reviewed within a week."
- Retired levels, display-only, exactly as they were: `soon` "Soon" (no emoji, rank 1, with `inCycle`) and `thisWeek` "🧊 This week" (rank 2, with `coolDown`). Never offered in the form, never listed in a rejection, never accepted on submit. Nowhere else may name the old keys outside `config.retiredUrgencies` and tests.
- The form field stays labelled **Urgency**.
- Config must keep supporting a level with an emoji; at least one test uses a test-only level with one.
- Discord caps: select option label / description / value ≤ 100 characters.
- Each commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A form opened before the deploy, submitted after it** with `urgency: "soon"`: rejected as `invalid-urgency`, with a "Fix and retry" form listing only the three current levels. Test in Task 3.
2. **A record filed as `soon` / `thisWeek` before the deploy**: its digest row, claimed row and menu option still show "Soon" / "🧊 This week", and it ranks with In cycle / Cool-down. Test in Task 4.
3. **A "Fix and retry" stash holding `thisWeek`**: the reopened form preselects nothing and does not crash. Test in Task 4.
4. **A retired or unknown key on the API** (`"soon"`, `"urgent"`): 422, and the message lists only `blocking, inCycle, coolDown`. Test in Task 3.
5. **A long PR title in a claim/resolve menu option with a label prefix**: the option label stays ≤ 100 characters and starts with the label, then the title. Test in Task 2.

---

### Task 1: New levels and keys

**Files:**
- Modify: `config/config.ts` (`UrgencyKey`, `UrgencyLevel`, `config.urgencies`, the `emoji` doc comment)
- Modify: `src/core/urgency.ts`
- Modify (old keys in test data only, driven by `npm run typecheck` and failing tests): `fixtures/records.ts`, `tests/core/{config,urgency,record,submit,hash,ranking,modal}.test.ts`, `tests/core/render/{daily,digest,request,rejection}.test.ts`, `tests/workers/{index,apiRequest,reviewList,interactions,keyLifecycle,requestReview,scheduled,reviewRequest,health}.test.ts`, `tests/store/{apply,memory}.test.ts`, and the snapshots under `tests/core/**/__snapshots__/`
- Test: `tests/core/config.test.ts`, `tests/core/urgency.test.ts`

**Interfaces:**
- Produces:
  - `type UrgencyKey = "blocking" | "inCycle" | "coolDown"`
  - `UrgencyLevel.description: string` (new required field, the form subtitle)
- `urgencyLevel()` stays strict: it resolves offered levels only. Retired levels are added for display in Task 4.

- [ ] **Step 1: Write the failing tests**

In `tests/core/config.test.ts`, replace the key/emoji table assertion with:

```ts
expect(config.urgencies.map((u) => [u.key, u.label, u.emoji, u.rank, u.requiresNote])).toEqual([
  ["blocking", "Blocking", null, 0, true],
  ["inCycle", "In cycle", null, 1, false],
  ["coolDown", "Cool-down", null, 2, false],
]);
```

and add `it("keeps every description within Discord's 100-character option cap")` asserting `u.description.length` is between 1 and 100 for every level.

In `tests/core/urgency.test.ts`, change the `urgencyLevel` tests so `"coolDown"` is found and `"soon"` returns `null` (strict lookup). Give the test-only `WITH_EMOJI` / `WITHOUT_EMOJI` levels a `description` and use keys `blocking` / `inCycle`.

- [ ] **Step 2: Run the tests and check they fail**

Run: `npx vitest run tests/core/config.test.ts tests/core/urgency.test.ts`
Expected: FAIL. The config table doesn't match.

- [ ] **Step 3: Implement**

Update `config/config.ts` to match Global Constraints. Rewrite the `emoji` doc comment: no level carries an icon now, and a null emoji means icon-only spots show the label (Task 2).

- [ ] **Step 4: Update test data to the new keys**

Run `npm run typecheck`. Every `"soon"` typed as `UrgencyKey` becomes `"inCycle"`, and every `"thisWeek"` becomes `"coolDown"`. Do the same for untyped request bodies and stash values in the files listed above. Where a test asserts rendered text (`"Soon"`, `"🧊 This week"`, `"🔥"`), switch it to the new label. Leave the emoji-specific assertions in `tests/core/render/digest.test.ts` (the `"renders urgency as emoji PLUS words"` test and the claimed-row `"🔥"` check) to Task 2, and mark them `it.skip` with a `// Task 2` comment if they fail here. Regenerate snapshots with `npx vitest run -u` only after reading each diff. The diffs should be label and key changes only.

- [ ] **Step 5: Run everything**

Run: `npm run typecheck && npm run lint && npm test`
Expected: all pass, apart from any `it.skip` marked for Task 2.

- [ ] **Step 6: Commit**

```bash
git add -A config src/core/urgency.ts fixtures tests
git commit -m "feat: Blocking / In cycle / Cool-down urgency levels"
```

---

### Task 2: Show subtitles in the form and labels in icon-only spots

**Files:**
- Modify: `src/core/urgency.ts` (replace `urgencyEmojiFor`)
- Modify: `src/handlers/modal.ts:98-110`
- Modify: `src/core/render/digest.ts` (`renderClaimedRow`)
- Modify: `src/core/ranking.ts` (`menuOptions`)
- Test: `tests/core/urgency.test.ts`, `tests/core/modal.test.ts`, `tests/core/render/digest.test.ts`, `tests/core/ranking.test.ts`

**Interfaces:**
- Consumes: `UrgencyLevel.description` (Task 1)
- Produces: `urgencyMarkFor(record: PrRecord, config: Config): string | null`. It returns the level's emoji if it has one, otherwise its label, and `null` only when the record has no urgency or its key isn't in the config. `urgencyEmojiFor` is removed.

- [ ] **Step 1: Write the failing tests**

- `urgency.test.ts`: `urgencyMarkFor` returns `"Blocking"` for a `blocking` record under the base config, `"🔥"` under a test config whose `blocking` level has `emoji: "🔥"`, and `null` for `urgency: null` and for an unlisted key.
- `modal.test.ts`: every urgency option's `label` equals its level's `label`, and its `description` equals its level's `description`. Options come in the order `["blocking", "inCycle", "coolDown"]`. Keep the existing test that the Blocking description contains `"note"`.
- `digest.test.ts`: a claimed `coolDown` row renders exactly ``👀 [<title>](<url>) · Katherine · Cool-down``. Under a test config where `blocking` has `emoji: "🔥"`, a claimed blocking row ends ` · 🔥`. Re-enable anything skipped in Task 1 and rewrite it against these expectations.
- `ranking.test.ts`: a `menuOptions` option for an unclaimed `inCycle` row has label `"In cycle · <title>"`. A claimed one in the claim menu has `"👀 In cycle · <title>"`. Under a config where the level has an emoji, the label is `"🔥 <title>"` (unchanged from today). With a 200-character title, the label is ≤ 100 characters and starts with `"Cool-down · "` (Review Focus 5). Replace the existing `"menuOptions — a level with no emoji"` describe.

- [ ] **Step 2: Run the tests and check they fail**

Run: `npx vitest run tests/core/urgency.test.ts tests/core/modal.test.ts tests/core/render/digest.test.ts tests/core/ranking.test.ts`
Expected: FAIL on the new label and description expectations.

- [ ] **Step 3: Implement**

- **`modal.ts`:** each option is `{ label: urgencyText(u), value: u.key, description: u.description }`. Drop the hardcoded Blocking string, and move its comment's reasoning (the note rule rides on the option) onto the Blocking `description` in config.
- **`digest.ts`:** the claimed-row suffix uses `urgencyMarkFor`.
- **`ranking.ts`:** the menu prefix is `"<emoji> "` when the level has an emoji, `"<label> · "` when it doesn't, and empty when there's no level. Update the comment, which currently says "Emoji only, never the words". The title still gets whatever room is left under the existing clamp.
- **`urgency.ts`:** rewrite the old `urgencyEmojiFor` doc comment for `urgencyMarkFor`. A level without an emoji no longer looks the same as no urgency.

- [ ] **Step 4: Run the tests and check they pass**

Run: `npm run typecheck && npm run lint && npm test`
Expected: all pass, no skips left.

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "feat: urgency subtitles in the form, labels where only an icon showed"
```

---

### Task 3: Reject retired keys from open forms and older plugin copies

**Files:**
- Check: `src/core/submit.ts` (`validateSubmission` builds `values` from the raw key and checks it with `urgencyLevel`, so a retired key is already `invalid-urgency`)
- Check: `src/core/render/rejection.ts` (the key and label lists come from `config.urgencies`, so they list only the offered levels)
- Test: `tests/core/submit.test.ts`, `tests/workers/apiRequest.test.ts`, `tests/workers/reviewRequest.test.ts`, `tests/core/render/rejection.test.ts`

- [ ] **Step 1: Write the tests**

- `submit.test.ts`: `parseSubmission` with `urgency: "soon"` and with `"thisWeek"` is rejected as `invalid-urgency`, handing the key back unchanged in `values`; `validateSubmission` (the HTTP API's entry) rejects `"thisWeek"` too.
- `apiRequest.test.ts`:
  - A POST with `urgency: "soon"` or `"thisWeek"` returns 422 with message exactly `"Unknown urgency. Use one of: blocking, inCycle, coolDown."`, and nothing is stored or posted (Review Focus 4).
  - A POST with `urgency: "urgent"` returns the same 422.
  - A POST with `urgency: "blocking"` and no note is still rejected as `note-required`.
- `reviewRequest.test.ts`: a modal submit with `urgency: "soon"` is rejected without calling GitHub; the reply lists "Blocking, In cycle, Cool-down" and not "Soon" (Review Focus 1).
- `rejection.test.ts`: the `invalid-urgency` reply names no retired label.

- [ ] **Step 2: Run the tests**

Run: `npm run typecheck && npm run lint && npm test`
Expected: all pass. The strict lookup from Task 1 already rejects the retired keys; these tests pin it.

- [ ] **Step 3: Commit**

```bash
git add tests
git commit -m "test: retired urgency keys are rejected from the form and the API"
```

---

### Task 4: Retired levels keep displaying on stored records

**Files:**
- Modify: `config/config.ts` (`RetiredUrgencyKey`, `StoredUrgencyKey`, `RetiredUrgencyLevel`, `Config.retiredUrgencies`)
- Modify: `src/core/urgency.ts` (`displayedUrgencyLevel`; `urgencyFor` and `urgencyText` take offered or retired levels)
- Modify: `src/core/ranking.ts` (`urgencyRank` uses `displayedUrgencyLevel`)
- Modify: `src/core/record.ts` (`PrRecord.urgency: StoredUrgencyKey | null`; `RequestFields.urgency` stays `UrgencyKey`)
- Test: `tests/core/{config,urgency,ranking,modal}.test.ts`, `tests/core/render/digest.test.ts`, `tests/workers/reviewRequest.test.ts`

No schema change: `CURRENT_SCHEMA_VERSION` stays 8, and stored `soon` / `thisWeek` records and stashes are left as they are.

- [ ] **Step 1: Write the failing tests**

- `config.test.ts`: `config.retiredUrgencies` is `soon` "Soon" (no emoji) and `thisWeek` "This week" (🧊), ranked with `inCycle` and `coolDown`, and no key is both offered and retired.
- `urgency.test.ts`: `displayedUrgencyLevel` resolves offered and retired keys and returns null for unknown ones; `urgencyMarkFor` returns `"Soon"` and `"🧊"` for retired records.
- `ranking.test.ts`: `urgencyRank("soon") === urgencyRank("inCycle")`, `urgencyRank("thisWeek") === urgencyRank("coolDown")`; mixed rows sort Blocking, then In cycle and Soon by age, then Cool-down and This week by age, then no urgency.
- `digest.test.ts`: open rows read `Soon · [...]` and `🧊 This week · [...]`; claimed rows end `· Soon` and `· 🧊`; menu options start `Soon · ` and `🧊 ` (Review Focus 2).
- `modal.test.ts`: the select never offers a retired key; a prefill with `urgency: "soon"` marks no option `default` (Review Focus 3). `reviewRequest.test.ts` covers the same through the retry button.

- [ ] **Step 2: Run the tests and check they fail**

Run: `npx vitest run tests/core`
Expected: FAIL on the retired-level expectations.

- [ ] **Step 3: Implement**

Add the retired list and types to config, `displayedUrgencyLevel` to `urgency.ts`, and switch `urgencyFor` and `urgencyRank` to it. `urgencyLevel` and every list of choices (`modal.ts`, `rejection.ts`) keep reading `config.urgencies` only.

- [ ] **Step 4: Run the tests and check they pass**

Run: `npm run typecheck && npm run lint && npm test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add config src tests fixtures
git commit -m "feat: records filed as Soon / This week keep their label"
```

---

### Task 5: Plugin skill, README and design spec

**Files:**
- Modify: `claude-plugin/skills/request-review/SKILL.md` (step 3's key list, step 4's example lines, step 5's JSON example)
- Modify: `claude-plugin/.claude-plugin/plugin.json` (bump `version`, if it has one, so installed copies update)
- Modify: `README.md` (line 67's example, plus a short "Urgency levels" explanation near line 19)
- Modify: `docs/superpowers/specs/2026-08-26-pr-review-bot-design.md` (decision table rows at lines 81–83, plus the level list at line 194)

- [ ] **Step 1: Update the skill**

The keys become:
- `inCycle`: the default when nothing is said.
- `coolDown`: when the developer says it's side work or not part of the cycle.
- `blocking`: keep the existing wording.

Update the example lines to `Requesting review: <title> · In cycle · "<note>"`, use "Blocking, In cycle, Cool-down" in the labels sentence, and put `"urgency": "inCycle"` in the JSON example.

- [ ] **Step 2: Update the README**

Fix the example line. Add three bullets, one per level, using the meanings from Global Constraints. Cool-down's bullet says it's still expected to be reviewed within a week.

- [ ] **Step 3: Update the design spec**

- Row 81: keep it, but replace 🔥 with "Blocking".
- Row 82 becomes "No level carries an icon". Plain labels throughout, and claimed rows and menus show the label where they used to show the icon (per #6).
- Row 83 becomes "Cool-down is still reviewed **within a week**", keeping the original reasoning.
- Line 194 lists the new levels.

Add a dated note under the table that points to #6 and this plan's spec. Leave the historical mockups further down as they are.

- [ ] **Step 4: Check that no old references are left**

Run: `grep -rnE '"soon"|thisWeek|This week|\bSoon\b|🧊' src config claude-plugin README.md fixtures`
Expected: matches only in `config/config.ts` (`RetiredUrgencyKey` and `config.retiredUrgencies`).

- [ ] **Step 5: Commit**

```bash
git add claude-plugin README.md docs/superpowers/specs/2026-08-26-pr-review-bot-design.md
git commit -m "docs: Shape Up urgency levels in the plugin skill, README and design spec"
```

---

### Task 6: Preview and pre-deploy check

`preview/out/` is gitignored, so nothing from this task is committed.

- [ ] **Step 1:** Run `npm run preview`. Open `preview/out/index.html` and check by eye:
  - The digest sorts Blocking → In cycle → Cool-down.
  - Every open row shows its label, and the Blocking note sits under its row.
  - Claimed rows end with the label.
  - The request message shows `**In cycle** · <title>`.
- [ ] **Step 2:** Run `npm run typecheck && npm run lint && npm test` one last time. Expected: all pass.
- [ ] **Step 3:** Hand the deploy back to the developer. Deploying (`npm run deploy` / the deploy workflow) and posting one request at each level in the review channel is the issue's final checklist item, and it's theirs to run.

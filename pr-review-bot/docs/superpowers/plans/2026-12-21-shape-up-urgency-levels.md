# Shape Up Urgency Levels Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace 🔥 Blocking / Soon / 🧊 This week with Blocking / In cycle / Cool-down (keys `blocking` / `inCycle` / `coolDown`), without breaking requests, forms, stashes or plugin copies that still carry `soon` / `thisWeek`.

**Architecture:** Levels live in `config/config.ts`. A single alias map in `src/core/urgency.ts` translates legacy keys; `parseSubmission` applies it (covering both the modal and the HTTP API, which share that path), and a new schema step 8 → 9 applies it to stored records and stashed retries, re-run on every load like the existing strips. Icon-only display spots fall back to the label.

**Tech Stack:** TypeScript, Cloudflare Workers + Durable Objects, Vitest (`npm test`), ESLint (`npm run lint`), `tsc` (`npm run typecheck`). Run all commands from `pr-review-bot/`.

**Spec:** `pr-review-bot/docs/superpowers/specs/2026-12-18-shape-up-urgency-levels-design.md` (issue paranext/discord-bots#6)

## Global Constraints

- Levels, in rank order, all `emoji: null`:
  - rank 0, `blocking`, "Blocking", `requiresNote: true`, description "Something is stuck until this is reviewed. Needs a note."
  - rank 1, `inCycle`, "In cycle", `requiresNote: false`, description "This cycle's work is waiting on it."
  - rank 2, `coolDown`, "Cool-down", `requiresNote: false`, description "Side work, not part of the cycle. Still reviewed within the week."
- Legacy aliases, exactly: `soon → inCycle`, `thisWeek → coolDown`. Nowhere else may name the old keys outside the alias map, the schema step's comments and tests.
- The form field stays labelled **Urgency**.
- Config must keep supporting a level with an emoji; at least one test uses a test-only level with one.
- Discord caps: select option label / description / value ≤ 100 characters.
- Each commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **A form opened before the deploy, submitted after it** with `urgency: "soon"`: accepted and stored as `inCycle`, not rejected. Test in Task 3.
2. **An old-build Worker process writing `soon` into state already at version 9** during the rollout: corrected on the next load. Test in Task 4.
3. **A "Fix and retry" stash holding `thisWeek`**: after load, the reopened form preselects Cool-down. Test in Task 4.
4. **An unknown key on the API** (`"urgent"`): rejected, and the message lists only `blocking, inCycle, coolDown`, never the aliases. Test in Task 3.
5. **A long PR title in a claim/resolve menu option with a label prefix**: the option label stays ≤ 100 characters and starts with the label, then the title. Test in Task 2.

---

### Task 1: New levels, keys and alias map

**Files:**
- Modify: `config/config.ts` (`UrgencyKey`, `UrgencyLevel`, `config.urgencies`, the `emoji` doc comment)
- Modify: `src/core/urgency.ts`
- Modify (old keys in test data only, driven by `npm run typecheck` and failing tests): `fixtures/records.ts`, `tests/core/{config,urgency,record,submit,hash,ranking,modal}.test.ts`, `tests/core/render/{daily,digest,request,rejection}.test.ts`, `tests/workers/{index,apiRequest,reviewList,interactions,keyLifecycle,requestReview,scheduled,reviewRequest,health}.test.ts`, `tests/store/{apply,memory}.test.ts`, and the snapshots under `tests/core/**/__snapshots__/`
- Test: `tests/core/config.test.ts`, `tests/core/urgency.test.ts`

**Interfaces:**
- Produces:
  - `type UrgencyKey = "blocking" | "inCycle" | "coolDown"`
  - `UrgencyLevel.description: string` (new required field, the form subtitle)
  - `LEGACY_URGENCY_KEYS: Readonly<Record<string, UrgencyKey>>` in `src/core/urgency.ts`
  - `canonicalUrgencyKey(key: string): string` in `src/core/urgency.ts`: the alias's target for a legacy key, otherwise `key` unchanged
- `urgencyLevel()` stays strict: it does NOT alias. Aliasing happens only at the entry points (Task 3) and in the store (Task 4).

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

In `tests/core/urgency.test.ts`, add:

```ts
describe("canonicalUrgencyKey", () => {
  it("maps the retired keys to their replacements", () => {
    expect(canonicalUrgencyKey("soon")).toBe("inCycle");
    expect(canonicalUrgencyKey("thisWeek")).toBe("coolDown");
  });
  it("returns current and unknown keys unchanged", () => {
    expect(canonicalUrgencyKey("blocking")).toBe("blocking");
    expect(canonicalUrgencyKey("inCycle")).toBe("inCycle");
    expect(canonicalUrgencyKey("urgent")).toBe("urgent");
    expect(canonicalUrgencyKey("")).toBe("");
  });
});
```

and change the `urgencyLevel` tests so `"coolDown"` is found and `"soon"` returns `null` (strict lookup). Give the test-only `WITH_EMOJI` / `WITHOUT_EMOJI` levels a `description` and use keys `blocking` / `inCycle`.

- [ ] **Step 2: Run the tests and check they fail**

Run: `npx vitest run tests/core/config.test.ts tests/core/urgency.test.ts`
Expected: FAIL. `canonicalUrgencyKey` isn't exported yet and the config table doesn't match.

- [ ] **Step 3: Implement**

Update `config/config.ts` to match Global Constraints. Rewrite the `emoji` doc comment: no level carries an icon now, and a null emoji means icon-only spots show the label (Task 2). Add `LEGACY_URGENCY_KEYS` and `canonicalUrgencyKey` to `src/core/urgency.ts`, with a comment saying why: stored records, open forms, stashes and older plugin copies outlive the rename.

- [ ] **Step 4: Update test data to the new keys**

Run `npm run typecheck`. Every `"soon"` typed as `UrgencyKey` becomes `"inCycle"`, and every `"thisWeek"` becomes `"coolDown"`. Do the same for untyped request bodies and stash values in the files listed above. Where a test asserts rendered text (`"Soon"`, `"🧊 This week"`, `"🔥"`), switch it to the new label. Leave the emoji-specific assertions in `tests/core/render/digest.test.ts` (the `"renders urgency as emoji PLUS words"` test and the claimed-row `"🔥"` check) to Task 2, and mark them `it.skip` with a `// Task 2` comment if they fail here. Regenerate snapshots with `npx vitest run -u` only after reading each diff. The diffs should be label and key changes only.

- [ ] **Step 5: Run everything**

Run: `npm run typecheck && npm run lint && npm test`
Expected: all pass, apart from any `it.skip` marked for Task 2.

- [ ] **Step 6: Commit**

```bash
git add -A config src/core/urgency.ts fixtures tests
git commit -m "feat: Blocking / In cycle / Cool-down urgency levels with legacy key aliases"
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

### Task 3: Accept legacy keys from open forms and older plugin copies

**Files:**
- Modify: `src/core/submit.ts` (around line 124, where `values` is built)
- Modify: `src/core/render/rejection.ts` (check only; the key list already comes from config)
- Test: `tests/core/submit.test.ts`, `tests/workers/apiRequest.test.ts`

**Interfaces:**
- Consumes: `canonicalUrgencyKey` (Task 1)
- Produces: `parseSubmission(...).values.urgency` is always canonical, so the stored record and any stashed retry carry the new key.

- [ ] **Step 1: Write the failing tests**

- `submit.test.ts`: `it("accepts a form opened before the rename, storing the new key")`. `parseSubmission(submitted({ urgency: "soon" }), config)` is `ok`, and `values.urgency === "inCycle"`. Do the same for `thisWeek` → `coolDown`. A rejected submission (an unparseable URL with `urgency: "thisWeek"`) stashes `values.urgency === "coolDown"`.
- `apiRequest.test.ts`:
  - A POST with `urgency: "soon"` returns 201, and the stored record's `urgency` is `"inCycle"`.
  - A POST with `urgency: "urgent"` returns 422 with message exactly `"Unknown urgency. Use one of: blocking, inCycle, coolDown."` (Review Focus 4).
  - A POST with `urgency: "blocking"` and no note is still rejected as `note-required`.

- [ ] **Step 2: Run the tests and check they fail**

Run: `npx vitest run tests/core/submit.test.ts tests/workers/apiRequest.test.ts`
Expected: FAIL. `soon` is rejected as `invalid-urgency`.

- [ ] **Step 3: Implement**

In `parseSubmission`, set `urgency: canonicalUrgencyKey(raw[FIELD_IDS.urgency] ?? "")`. Add a one-line comment: forms opened before the rename, and older plugin copies, still send the retired keys.

- [ ] **Step 4: Run the tests and check they pass**

Run: `npm run typecheck && npm run lint && npm test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/core/submit.ts tests
git commit -m "feat: accept retired urgency keys from open forms and older plugin copies"
```

---

### Task 4: Schema step 8 → 9 for stored records and stashes

**Files:**
- Modify: `src/store/types.ts` (`CURRENT_SCHEMA_VERSION = 9`)
- Modify: `src/store/schema.ts`
- Modify: `docs/architecture-decisions.md`, if it lists the schema versions (check with grep for `schema version` / `7 → 8`)
- Test: `tests/workers/do.test.ts`

**Interfaces:**
- Consumes: `canonicalUrgencyKey`, `LEGACY_URGENCY_KEYS` (Task 1)
- Produces: `renameLegacyUrgency(state: MigratingState): MigratingState`, private to `schema.ts`

- [ ] **Step 1: Write the failing tests** (in `do.test.ts`, next to the 7 → 8 tests, following their shape)

- `"migrates version 8 state to 9, renaming soon and thisWeek on records and stashed retries, and nothing else"`:
  - Version-8 state has records with `urgency` `"soon"`, `"thisWeek"`, `"blocking"` and `null`, plus a stash whose `values.urgency` is `"thisWeek"`.
  - After `migrateState`: `schemaVersion === CURRENT_SCHEMA_VERSION`, and the records read `"inCycle"`, `"coolDown"`, `"blocking"` and `null`, with every other field `toEqual` the input.
  - The stash reads `values.urgency === "coolDown"` (Review Focus 3).
  - `buildRequestModal(config, migrated.meta.retryStash["i-1"]!.values)` marks the `coolDown` option `default: true`.
- `"renames a retired key an old build wrote back after the migration, on the next load"`: a version-9 record with `urgency: "soon"` comes out as `"inCycle"` (Review Focus 2).
- Rename `"returns already-clean version 8 state without copying it"` to version 9 and keep its `toBe` identity assertions. Clean state must not be copied.
- Update `expect(CURRENT_SCHEMA_VERSION).toBe(8)` to `9`. Leave the older steps' tests as they are, apart from expected urgency values that the new rename now rewrites when the walk passes through step 9 (e.g. the 7 → 8 stash `"soon"` now ends up as `"inCycle"`).

- [ ] **Step 2: Run the tests and check they fail**

Run: `npx vitest run tests/workers/do.test.ts`
Expected: FAIL. The version is still 8 and the keys aren't renamed.

- [ ] **Step 3: Implement**

- Widen `StoredRecord.urgency` to `PrRecord["urgency"] | keyof typeof LEGACY_URGENCY_KEYS`, and update the `StoredRecord` doc comment ("version 9 renamed two urgency keys").
- Add `renameLegacyUrgency`, modelled on `stripRetiredTeam`:
  - Check for dirty state first: any record, or any stash's `values.urgency`, whose key is in `LEGACY_URGENCY_KEYS`. Return clean state untouched.
  - Otherwise rebuild only `records` and `meta.retryStash` through `canonicalUrgencyKey`.
- Add the step `if (state.schemaVersion === 8) state = { ...renameLegacyUrgency(state), schemaVersion: 9 };`. Its comment should cover why it exists and the rollout window. An old-build Worker reading `inCycle` from the new Durable Object only loses the label until the next tick (`urgencyLevel` returns null, and every reader handles null). An old-build process writing `soon` is corrected by the every-load re-run.
- Append `renameLegacyUrgency` to the every-load line: `state = renameLegacyUrgency(stripRetiredTeam(stripRetiredScan(stripRetiredPrd(state))));`.
- Bump `CURRENT_SCHEMA_VERSION` to 9.

- [ ] **Step 4: Run the tests and check they pass**

Run: `npm run typecheck && npm run lint && npm test`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/store tests/workers/do.test.ts docs/architecture-decisions.md
git commit -m "feat: schema 9 renames stored soon/thisWeek urgency keys"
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

Fix the example line. Add three bullets, one per level, using the meanings from Global Constraints. Cool-down's bullet says it's still expected to be reviewed within the week.

- [ ] **Step 3: Update the design spec**

- Row 81: keep it, but replace 🔥 with "Blocking".
- Row 82 becomes "No level carries an icon". Plain labels throughout, and claimed rows and menus show the label where they used to show the icon (per #6).
- Row 83 becomes "Cool-down is still reviewed **within the week**", keeping the original reasoning.
- Line 194 lists the new levels.

Add a dated note under the table that points to #6 and this plan's spec. Leave the historical mockups further down as they are.

- [ ] **Step 4: Check that no old references are left**

Run: `grep -rnE '"soon"|thisWeek|This week|\bSoon\b|🧊' src config claude-plugin README.md fixtures`
Expected: matches only in `src/core/urgency.ts` (the alias map) and `src/store/schema.ts` (comments).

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

# Quiet Periods Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Skip the daily "PRs waiting for review" post on dates listed in `config.quietPeriods`.

**Architecture:** A `quietPeriods` list on `Config`, a pure `isQuietDay` helper in `src/core/time.ts`, and one extra condition on `dueToday` in `src/store/memory.ts`. Nothing else in the tick changes.

**Tech Stack:** TypeScript, Cloudflare Workers, vitest. Run commands from `pr-review-bot/`.

**Spec:** `pr-review-bot/docs/superpowers/specs/2026-12-22-quiet-periods-design.md`

## Global Constraints

- Dates are `YYYY-MM-DD`; `from` and `through` are both inclusive; "today" is `dateKey(now, config.dailyPostTimeZone)`.
- Production config ships exactly `quietPeriods: [{ from: "2026-12-23", through: "2027-01-03" }]`.
- Only the daily post is skipped. The digest, commands, claims and sync are untouched.
- A quiet day does not write `lastDailyPostDate`. Missed days are never sent later.
- Must deploy before 9am America/Chicago on 2026-12-23.

## Review Focus

- **Deploy in the middle of a break:** `lastDailyPostDate` is several days old. The next quiet day must still not post. Pinned by Task 2's "first quiet day" test, which starts from `lastDailyPostDate: null`.
- **Empty `quietPeriods`:** reminders behave exactly as before. Pinned by Task 1's `isQuietDay` empty-list test. The existing daily-post tests use the production config, so they need their own check (Task 2 Step 1 note).
- **Day after a break, first tick after 9am:** posts once. Pinned by Task 2's "day after" test.
- **Impossible date such as `2027-02-30`:** a plain regex accepts it. The config test must reject it (Task 1).
- **Late evening on the last quiet day:** in UTC it is already the next day, but in Central it is still quiet. This is covered because `today` is computed in `dailyPostTimeZone` and the post only fires after 9am local. No extra test.

---

### Task 1: `quietPeriods` config and `isQuietDay`

**Files:**
- Modify: `config/config.ts` (add `QuietPeriod` interface, `Config.quietPeriods` beside `dailyPostTimeZone`, production value)
- Modify: `src/core/time.ts` (add `isQuietDay`)
- Test: `tests/core/time.test.ts`, `tests/core/config.test.ts`

**Interfaces:**
- Produces: `export interface QuietPeriod { from: string; through: string }` in `config/config.ts`, with a doc comment saying both dates are inclusive `YYYY-MM-DD` read in `dailyPostTimeZone`; `Config.quietPeriods: QuietPeriod[]`.
- Produces: `export function isQuietDay(date: string, periods: readonly QuietPeriod[]): boolean` in `src/core/time.ts`. `date` is a `YYYY-MM-DD` local date key. It returns true when `from <= date && date <= through` for any period (plain string comparison, which is correct for zero-padded ISO dates).

- [ ] **Step 1: Write failing tests**

`tests/core/time.test.ts`, `describe("isQuietDay")`, using `const P = [{ from: "2026-12-23", through: "2027-01-03" }]`:
- `"is false the day before a period"`: `isQuietDay("2026-12-22", P)` → false
- `"is true on the first and last day"`: `"2026-12-23"` and `"2027-01-03"` → true
- `"is true across a year boundary"`: `"2026-12-31"` and `"2027-01-01"` → true
- `"is false the day after a period"`: `"2027-01-04"` → false
- `"is false for an empty list"`: `isQuietDay("2026-12-25", [])` → false

`tests/core/config.test.ts`, inside `describe("config")`:
- `"gives every quiet period real dates in order"`: for each period, both dates match `/^\d{4}-\d{2}-\d{2}$/`; each is a real calendar date (`new Date(\`${d}T00:00:00Z\`).toISOString().slice(0, 10) === d`, which rejects `2027-02-30`); and `from <= through`.
- `"is quiet over the 2026 Christmas break"`: `config.quietPeriods` contains `{ from: "2026-12-23", through: "2027-01-03" }`.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/core/time.test.ts tests/core/config.test.ts`
Expected: FAIL. `isQuietDay` is not exported, and `quietPeriods` is undefined.

- [ ] **Step 3: Implement** `QuietPeriod`, `Config.quietPeriods`, the production value, and `isQuietDay` as given under Interfaces.

- [ ] **Step 4: Run to verify they pass**

Run: `npx vitest run tests/core && npm run typecheck`
Expected: PASS, no type errors. Every `Config` literal in the tests must compile. If any test builds a full `Config` by hand, add `quietPeriods: []` to it.

- [ ] **Step 5: Commit**

```bash
git add config/config.ts src/core/time.ts tests/core/time.test.ts tests/core/config.test.ts
git commit -m "feat: quietPeriods config and isQuietDay"
```

### Task 2: Skip the daily post on quiet days, and document it

**Files:**
- Modify: `src/store/memory.ts:226-230` (the `dueToday` expression)
- Modify: `docs/operations.md` (new section)
- Test: `tests/store/memory.test.ts` (inside `describe("the daily post")`)

**Interfaces:**
- Consumes: `isQuietDay(date, periods)` from `src/core/time.ts`; `config.quietPeriods`.

- [ ] **Step 1: Write failing tests**

Use a local config so the tests stay anchored to `T0` (2026-08-31, 11:00 Central):
`const quiet = { ...config, quietPeriods: [{ from: "2026-08-31", through: "2026-09-02" }] }` and `const DAY = 86_400_000`.
Each case builds `new MemoryStore(quiet, publisher, { ...seeded(), meta: { ...seeded().meta, lastDailyPostDate: null } })` and runs `beginTick(t)` and then `finishTick({ commands: [], leaseHeldSince: t, now: t })`:
- `"posts the day before a quiet period"`: `t = T0 - DAY`, so `dailyPosted` is true and `dailies` has length 1.
- `"skips the first quiet day without marking it posted"`: `t = T0`, so `dailyPosted` is false, `dailies` has length 0, and `(await store.readState()).meta.lastDailyPostDate` is null.
- `"skips the last quiet day"`: `t = T0 + 2 * DAY`, so `dailyPosted` is false and `dailies` has length 0.
- `"posts again the day after a quiet period"`: `t = T0 + 3 * DAY`, so `dailyPosted` is true and `dailies` has length 1.
- `"still updates the digest on a quiet day"`: `t = T0`, so `patches` has length ≥ 1 and `result.digest.action` is not `"failed"`.

Note: the production config's quietPeriods (Dec 23 to Jan 3) do not include `T0`, so the existing daily-post tests keep passing unchanged. That is also the check that an unrelated period changes nothing.

- [ ] **Step 2: Run to verify they fail**

Run: `npx vitest run tests/store/memory.test.ts -t "daily post"`
Expected: the two "skips" tests FAIL because `dailyPosted` is true. The others pass.

- [ ] **Step 3: Implement**

Add `&& !isQuietDay(today, config.quietPeriods)` to `dueToday` in `src/store/memory.ts`. Update the comment above it to say that quiet days are skipped without advancing `lastDailyPostDate`, and that missed days are not sent later.

- [ ] **Step 4: Run the full suite**

Run: `npm test && npm run typecheck && npm run lint`
Expected: all PASS.

- [ ] **Step 5: Document**

Add `## Pausing the daily reminder for a break` to `docs/operations.md`, just before `## Adding a repo`. It should say:
- Add `{ from, through }` to `quietPeriods` in `config/config.ts`. Both dates are included, in America/Chicago.
- Open a PR, merge it and deploy before 9am Central on the first quiet day.
- Only the daily post stops. The pinned list keeps updating.
- Reminders resume by themselves on the first day after `through`. Missed days are not sent.
- Past periods can be deleted whenever convenient.
- Give the shipped Christmas entry as the example.

- [ ] **Step 6: Commit**

```bash
git add src/store/memory.ts tests/store/memory.test.ts docs/operations.md
git commit -m "feat: skip the daily reminder during quiet periods"
```

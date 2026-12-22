# Quiet periods for the daily reminder — design

Issue: https://github.com/paranext/discord-bots/issues/8

## Intent

The daily "PRs waiting for review" reminder posts every day at 9am Central
whenever a PR is open, including over breaks when nobody reviews. Let a
maintainer list break dates in config so the reminder stays silent then. The
first break is Dec 23, 2026 through Jan 3, 2027, so this must deploy before
9am Central on Dec 23.

## Goals

- `quietPeriods: { from: string; through: string }[]` in `Config`
  (`config/config.ts`), dates as `YYYY-MM-DD`, both ends inclusive, read in
  `dailyPostTimeZone`. Ships with `{ from: "2026-12-23", through: "2027-01-03" }`.
- On a quiet day the daily post is skipped. The pinned digest, review requests,
  claims and GitHub sync are untouched.
- Reminders resume by themselves the day after a period ends. Missed days are
  not sent later.

## Non-goals

- A `/review-pause` slash command (considered in the issue, set aside: new
  command, permissions, saved state, resume path).
- Any message announcing the pause.

## Design

- `src/store/memory.ts` daily-post block: compute `today` as now; `dueToday`
  additionally requires that `today` is not inside any quiet period. Zero-padded
  `YYYY-MM-DD` strings compare lexically, so the check is
  `from <= today && today <= through`.
- On a quiet day `lastDailyPostDate` is not advanced (the block simply doesn't
  run), so behaviour is the same whether the deploy lands before or during a
  break.
- Config test in `tests/core/config.test.ts`: every period's dates match
  `YYYY-MM-DD`, are real calendar dates, and `from <= through`.
- Store tests in `tests/store/memory.test.ts` ("the daily post"): no post on the
  first and last quiet day; posts on the day before and the day after; the
  digest still updates during a quiet period.
- `pr-review-bot/docs/operations.md`: a section on adding the next break (edit
  the list, PR, deploy before the first quiet day's 9am; old entries can be
  removed once past).

## Approaches

- **Config list (chosen):** smallest change, reviewed through a PR, meets the
  deadline.
- **Slash command:** pause from Discord without a deploy, but much larger; not
  now.

## Left to the builder

Helper placement (e.g. a small `isQuietDay` in `src/core`) and exact test
wiring, following the surrounding patterns.

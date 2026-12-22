#!/usr/bin/env bash
# PreToolUse hook: any shell command that names PR_REVIEW_BOT_KEY is about to
# post to the team's review channel, so it always goes to Claude Code's
# permission prompt. Returning "ask" (not "allow") means an allow-list rule on
# curl, or auto mode, cannot skip the developer's yes.
#
# Matching the raw stdin, not a parsed field, keeps this plain bash with no jq
# (not every teammate has it, and Windows runs this under Git Bash). A false
# positive only costs one extra prompt; a miss would post without a yes.
# The key's value is never in the input: the command names the variable, and
# the shell expands it only when the command runs.

input=$(cat)

case "$input" in
  *PR_REVIEW_BOT_KEY*)
    printf '%s\n' '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"This sends a review request to the team'"'"'s review channel. Check the PR, urgency and note before allowing."}}'
    ;;
esac

exit 0

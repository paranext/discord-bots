import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Paths from the bot's folder, and from the repository root, where the
// marketplace lives and resolves a plugin `source`.
const fromRoot = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const fromRepoRoot = (path: string) => fileURLToPath(new URL(`../../../${path}`, import.meta.url));
const hookScript = fromRoot("claude-plugin/hooks/confirm-review-request.sh");

// Runs the hook the way Claude Code does: the PreToolUse JSON arrives on stdin.
function runHook(input: unknown) {
  return spawnSync("bash", [hookScript], { input: JSON.stringify(input), encoding: "utf8" });
}

describe("confirm-review-request hook", () => {
  it("forces the permission prompt for a command that uses the key", () => {
    const result = runHook({
      tool_name: "Bash",
      tool_input: { command: 'curl -H "Authorization: Bearer $PR_REVIEW_BOT_KEY" ...' },
    });

    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout) as {
      hookSpecificOutput: { hookEventName: string; permissionDecision: string };
    };
    expect(output.hookSpecificOutput.hookEventName).toBe("PreToolUse");
    expect(output.hookSpecificOutput.permissionDecision).toBe("ask");
  });

  it("forces the prompt for a PowerShell command that uses the key", () => {
    const result = runHook({
      tool_name: "PowerShell",
      tool_input: { command: 'Invoke-RestMethod -Headers @{ Authorization = "Bearer $env:PR_REVIEW_BOT_KEY" } ...' },
    });

    expect(result.status).toBe(0);
    const output = JSON.parse(result.stdout) as { hookSpecificOutput: { permissionDecision: string } };
    expect(output.hookSpecificOutput.permissionDecision).toBe("ask");
  });

  it("stays silent for any other command, leaving the normal permission flow alone", () => {
    const result = runHook({ tool_name: "Bash", tool_input: { command: "ls" } });

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });
});

describe("plugin manifests", () => {
  const readJson = async (path: string) => JSON.parse(await readFile(path, "utf8")) as unknown;

  it("lists the plugin under the same name its own manifest uses, at a path that exists", async () => {
    const marketplace = (await readJson(fromRepoRoot(".claude-plugin/marketplace.json"))) as {
      plugins: { name: string; source: string }[];
    };
    const plugin = (await readJson(fromRoot("claude-plugin/.claude-plugin/plugin.json"))) as { name: string };

    expect(marketplace.plugins).toHaveLength(1);
    const [entry] = marketplace.plugins;
    expect(entry?.name).toBe(plugin.name);
    expect(existsSync(fromRepoRoot(entry?.source ?? "missing"))).toBe(true);
  });

  it("runs the approval hook before Bash and PowerShell commands, from a script that ships with the plugin", async () => {
    const config = (await readJson(fromRoot("claude-plugin/hooks/hooks.json"))) as {
      hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
    };

    const [entry] = config.hooks.PreToolUse;
    expect(entry?.matcher.split("|")).toContain("Bash");
    expect(entry?.matcher.split("|")).toContain("PowerShell");
    const command = entry?.hooks[0]?.command ?? "";
    const script = /\$\{CLAUDE_PLUGIN_ROOT\}\/([^"\s]+)/.exec(command)?.[1];
    expect(script).toBeDefined();
    expect(existsSync(fromRoot(`claude-plugin/${script ?? ""}`))).toBe(true);
  });
});

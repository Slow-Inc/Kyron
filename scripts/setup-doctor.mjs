#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function runTool(bin, args, extraOptions = {}) {
  if (process.platform === "win32") {
    return spawnSync("cmd.exe", ["/d", "/s", "/c", [bin, ...args].join(" ")], extraOptions);
  }
  return spawnSync(bin, args, extraOptions);
}

export function checkPrerequisites(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const bunCheck =
    options.bunVersion !== undefined
      ? { ok: Boolean(options.bunVersion), version: options.bunVersion }
      : (() => {
          const res = runTool("bun", ["--version"], { cwd, encoding: "utf8" });
          return {
            ok: res.status === 0 && Boolean(res.stdout?.trim()),
            version: res.stdout?.trim() || null,
          };
        })();

  const checks = [];

  const nodeMajor = Number.parseInt(String(nodeVersion).split(".")[0] ?? "0", 10);
  checks.push({
    name: "node",
    ok: Number.isFinite(nodeMajor) && nodeMajor >= 20,
    detail: `Node.js v${nodeVersion}`,
    recovery: "Install Node.js 20 LTS or newer from https://nodejs.org/ and reopen your shell.",
  });

  const bunMatch = bunCheck.version ? String(bunCheck.version).match(/^(\d+)\.(\d+)/) : null;
  const bunMajor = bunMatch ? Number.parseInt(bunMatch[1], 10) : 0;
  const bunMinor = bunMatch ? Number.parseInt(bunMatch[2], 10) : 0;
  const bunVersionOk = bunCheck.ok && (bunMajor > 1 || (bunMajor === 1 && bunMinor >= 1));
  checks.push({
    name: "bun",
    ok: bunVersionOk,
    detail: bunCheck.ok ? `Bun v${bunCheck.version}` : "Bun not found on PATH",
    recovery: "Install Bun 1.1+ (https://bun.sh/docs/installation) and ensure `bun` is on PATH.",
  });

  const hasNodeModules = existsSync(resolve(cwd, "node_modules"));
  checks.push({
    name: "dependencies",
    ok: hasNodeModules,
    detail: hasNodeModules ? "Workspace dependencies installed" : "node_modules directory missing",
    recovery: "Run `bun install` from the repository root.",
  });

  const hasEnvExample = existsSync(resolve(cwd, ".env.example"));
  checks.push({
    name: "env-template",
    ok: hasEnvExample,
    detail: hasEnvExample ? ".env.example present" : ".env.example missing",
    recovery: "Restore `.env.example` from git (`git checkout -- .env.example`).",
  });

  const hasLocalAiEnv = existsSync(resolve(cwd, ".env.opencode.local"));
  checks.push({
    name: "opencode-local-env",
    ok: true,
    optional: true,
    detail: hasLocalAiEnv
      ? ".env.opencode.local detected (live OpenCode Go trials enabled)"
      : ".env.opencode.local not set (seeded local/fixture mode works without it)",
    recovery:
      "For live OpenCode Go LLM calls, create `.env.opencode.local` with `OPENCODE_GO_API_KEY=...` (gitignored).",
  });

  const missingRequired = checks.filter((c) => !c.ok && !c.optional);
  return {
    ok: missingRequired.length === 0,
    checks,
    missingRequired,
  };
}

function main() {
  const args = new Set(process.argv.slice(2));
  const result = checkPrerequisites();

  for (const item of result.checks) {
    const tag = item.ok ? "[OK]" : "[MISSING]";
    console.log(`${tag} ${item.name}: ${item.detail}`);
    if (!item.ok) {
      console.log(`     Recovery: ${item.recovery}`);
    }
  }

  if (!result.ok) {
    console.error("\nSetup doctor found missing prerequisites. Follow the recovery steps above.");
    process.exit(1);
  }

  if (args.has("--smoke")) {
    console.log("\nRunning seeded API + security + restore smoke tests...");
    const smoke = runTool(
      "bunx",
      [
        "vitest",
        "run",
        "apps/api/src/app.test.ts",
        "apps/api/src/security-boundaries.test.ts",
        "apps/api/src/restore-drill.test.ts",
      ],
      { stdio: "inherit" },
    );
    if (smoke.status !== 0) {
      console.error("\nSmoke test failed. Inspect test output above and rerun `bun run verify`.");
      process.exit(smoke.status ?? 1);
    }
    console.log("\nKYRON clean-environment smoke test PASSED.");
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main();
}

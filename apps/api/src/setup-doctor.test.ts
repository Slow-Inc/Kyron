import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkPrerequisites } from "../../../scripts/setup-doctor.mjs";

const DOCTOR_SCRIPT = resolve(process.cwd(), "scripts/setup-doctor.mjs");

describe("P8-05 (#67): Clean setup doctor & actionable recovery steps", () => {
  it("passes in a configured fixture and reports actionable recovery steps when prerequisites are missing", () => {
    const cleanDir = mkdtempSync(join(tmpdir(), "kyron-doctor-ok-"));
    const emptyDir = mkdtempSync(join(tmpdir(), "kyron-doctor-missing-"));
    try {
      mkdirSync(join(cleanDir, "node_modules"));
      writeFileSync(join(cleanDir, ".env.example"), "KYRON_ENV=development\n");

      const cleanWorkspace = checkPrerequisites({
        cwd: cleanDir,
        nodeVersion: "22.15.0",
        bunVersion: "1.2.0",
      });
      expect(cleanWorkspace.ok).toBe(true);
      expect(cleanWorkspace.missingRequired).toEqual([]);

      const broken = checkPrerequisites({
        cwd: emptyDir,
        nodeVersion: "18.19.0",
        bunVersion: null,
      });
      expect(broken.ok).toBe(false);
      expect(broken.missingRequired.map((c: { name: string }) => c.name)).toEqual([
        "node",
        "bun",
        "dependencies",
        "env-template",
      ]);
      for (const missing of broken.missingRequired) {
        expect(missing.recovery.length).toBeGreaterThan(10);
      }

      const oldBun = checkPrerequisites({
        cwd: cleanDir,
        nodeVersion: "22.15.0",
        bunVersion: "1.0.30",
      });
      expect(oldBun.ok).toBe(false);
      expect(oldBun.missingRequired.map((c: { name: string }) => c.name)).toEqual(["bun"]);

      // Spawn the real CLI entry point in the missing-prerequisites dir -> non-zero exit + recovery output.
      const failRun = spawnSync(process.execPath, [DOCTOR_SCRIPT], {
        cwd: emptyDir,
        encoding: "utf8",
      });
      expect(failRun.status).toBe(1);
      expect(failRun.stdout).toContain("[MISSING] dependencies");
      expect(failRun.stdout).toContain("[MISSING] env-template");
      expect(failRun.stdout).toContain("Recovery:");

      // Spawn the real CLI entry point in the configured fixture dir -> exit 0 + [OK] checks.
      const okRun = spawnSync(process.execPath, [DOCTOR_SCRIPT], {
        cwd: cleanDir,
        encoding: "utf8",
      });
      expect(okRun.status).toBe(0);
      expect(okRun.stdout).toContain("[OK] dependencies");
      expect(okRun.stdout).toContain("[OK] env-template");
    } finally {
      rmSync(cleanDir, { recursive: true, force: true });
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkPrerequisites } from "../../../scripts/setup-doctor.mjs";

describe("P8-05 (#67): Clean setup doctor & actionable recovery steps", () => {
  it("passes in the configured workspace and reports actionable recovery steps when prerequisites are missing", () => {
    const cleanWorkspace = checkPrerequisites({
      cwd: process.cwd(),
      nodeVersion: "22.15.0",
      bunVersion: "1.2.0",
    });
    expect(cleanWorkspace.ok).toBe(true);
    expect(cleanWorkspace.missingRequired).toEqual([]);

    // Simulate a clean uninitialized directory missing node_modules, .env.example, Bun, and Node 20+.
    const emptyDir = mkdtempSync(join(tmpdir(), "kyron-doctor-"));
    try {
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
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});

import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MARKDOWNLINT = join(ROOT, "node_modules/markdownlint-cli2/markdownlint-cli2-bin.mjs");

/** Applies this repository's checkout and docs lint settings to a small throwaway repository. */
describe("checkout and docs lint settings", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "kyron-checkout-"));
    mkdirSync(join(dir, "repo"));
    for (const file of [".gitattributes", ".gitignore", ".markdownlint-cli2.jsonc"]) {
      copyFileSync(join(ROOT, file), join(dir, "repo", file));
    }
    git("init", "--quiet");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function git(...args: string[]): string {
    return execFileSync("git", args, {
      cwd: join(dir, "repo"),
      encoding: "utf8",
      // Ignore the settings of the machine running the test.
      env: { ...process.env, GIT_CONFIG_GLOBAL: join(dir, "none"), GIT_CONFIG_NOSYSTEM: "1" },
    });
  }

  function write(path: string, content: string | Buffer) {
    const target = join(dir, "repo", path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }

  it("checks out text as LF and leaves binaries alone when core.autocrlf is true", () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d0a", "hex");
    const text = "first\nsecond\n";
    const textFiles = [
      "app.ts",
      "notes.md",
      "data.json",
      "0001.sql",
      "script.py",
      "run.sh",
      "LICENSE",
    ];
    for (const file of textFiles) write(file, text);
    write("from-windows.txt", text.replaceAll("\n", "\r\n"));
    write("logo.png", png);
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-m", "x");
    git("-c", "core.autocrlf=true", "worktree", "add", "--quiet", "--detach", "../checkout");

    const checkedOut = (path: string) => readFileSync(join(dir, "checkout", path));
    for (const file of [...textFiles, "from-windows.txt"])
      expect(checkedOut(file).toString(), file).toBe(text);
    expect(checkedOut("logo.png").equals(png)).toBe(true);
  });

  it("ignores checkouts nested under .claude/worktrees", () => {
    write(".claude/worktrees/other/README.md", "# Other\n");
    write(".claude/settings.json", "{}\n");
    const untracked = git("status", "--porcelain", "--untracked-files=all");
    expect(untracked).toContain(".claude/settings.json");
    expect(untracked).not.toContain("worktrees");
  });

  it("lints the docs of the current checkout only", () => {
    const badMarkdown = "#No space after the hash\n";
    write("docs/bad.md", badMarkdown);
    write(".claude/worktrees/other/docs/nested.md", badMarkdown);
    const lint = spawnSync(process.execPath, [MARKDOWNLINT], {
      cwd: join(dir, "repo"),
      encoding: "utf8",
    });
    const output = lint.stdout + lint.stderr;
    expect(lint.status).toBe(1);
    expect(output).toContain("docs/bad.md");
    expect(output).not.toContain("nested.md");
  });
});

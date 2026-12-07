import { execFileSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cloneProjectDirectory } from "../src/project-clones";

// Scenario inputs adapted from ORCA 095b7fda52205d11ed7fe34f56f5fb04b26b0511.
// See ../../../apps/desktop/tests/desktop/orca-third-party-notices.txt.
const url = "https://example.invalid/acme/repo.git";
const roots: string[] = [];

function fixtureRoot() {
  const root = mkdtempSync(join(tmpdir(), "yomni-clone-target-"));
  roots.push(root);
  return root;
}

function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "-C",
      cwd,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { encoding: "utf8", windowsHide: true },
  );
}

function checkout(
  origin: string,
  kind: "committed" | "empty" | "interrupted" = "committed",
) {
  const root = fixtureRoot();
  const path = join(root, "repo");
  if (kind === "empty") {
    git(root, "init", "-q", "-b", "main", "source");
    git(
      root,
      "-c",
      "protocol.file.allow=always",
      "clone",
      "-q",
      "--no-local",
      "source",
      path,
    );
    git(path, "remote", "set-url", "origin", origin);
  } else {
    git(root, "init", "-q", "-b", "main", path);
    git(path, "remote", "add", "origin", origin);
    if (kind === "committed")
      git(path, "commit", "-q", "--allow-empty", "-m", "fixture");
    else
      writeFileSync(join(path, ".git", "HEAD"), "ref: refs/heads/.invalid\n");
  }
  return path;
}

async function expectPreserved(path: string, repository = url) {
  const rootIdentity = lstatSync(path);
  const launch = vi.fn(async () => {
    throw new Error("Git must not run against an existing clone target");
  });
  const result = cloneProjectDirectory(
    { parent: dirname(path), name: basename(path), repository },
    new AbortController().signal,
    () => {},
    launch,
  );
  await expect(result).rejects.toMatchObject({
    code: "targetExists",
    message: "targetExists",
  });
  expect(launch).not.toHaveBeenCalled();
  expect(lstatSync(path).birthtimeMs).toBe(rootIdentity.birthtimeMs);
}

async function expectClonePreflightReachesGit(path: string, repository = url) {
  const transportStop = new Error(
    "fixture transport stopped before Git or the network",
  );
  const launch = vi.fn(async () => {
    throw transportStop;
  });
  await expect(
    cloneProjectDirectory(
      { parent: dirname(path), name: basename(path), repository },
      new AbortController().signal,
      () => {},
      launch,
    ),
  ).rejects.toBe(transportStop);
  expect(launch).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ repository }),
    path,
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(() => lstatSync(path)).toThrow(
    expect.objectContaining({ code: "ENOENT" }),
  );
}

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("ORCA saved clone target scenarios", () => {
  it("checks a finished clone of the same repo spelled differently", async () => {
    await expectPreserved(
      checkout("git@example.invalid:acme/repo.git"),
      url.replace(/\.git$/, ""),
    );
  });

  it("checks a finished empty clone with an unborn HEAD", async () => {
    await expectPreserved(checkout(url, "empty"));
  });

  it("refuses an unborn clone without tracking metadata left during fetch", async () => {
    const path = checkout(url, "interrupted");
    git(path, "symbolic-ref", "HEAD", "refs/heads/main");
    await expectPreserved(path);
  });

  it("checks the exact unborn branch and its similar tracking key", async () => {
    const path = checkout(url, "empty");
    const branch = "release/v1.2+probe";
    git(path, "symbolic-ref", "HEAD", `refs/heads/${branch}`);
    git(path, "config", `branch.${branch}.remote`, "origin");
    git(path, "config", `branch.${branch}.merge`, `refs/heads/${branch}`);
    await expectPreserved(path);
    git(path, "config", "--unset", `branch.${branch}.remote`);
    git(path, "config", "branch.release/v1x222probe.remote", "origin");
    await expectPreserved(path);
  });

  it("refuses an empty clone with duplicate origins or incomplete tracking", async () => {
    const path = checkout(url, "empty");
    git(path, "remote", "set-url", "--add", "origin", url);
    await expectPreserved(path);
    git(path, "config", "--replace-all", "remote.origin.url", url);
    const branch = git(path, "symbolic-ref", "--short", "HEAD").trim();
    git(path, "config", "--unset", `branch.${branch}.merge`);
    await expectPreserved(path);
  });

  it("checks a finished clone with a detached HEAD", async () => {
    const path = checkout(url);
    git(path, "update-ref", "--no-deref", "HEAD", "HEAD");
    await expectPreserved(path);
  });

  it("does not reuse a folder nested inside an empty clone", async () => {
    const path = join(checkout(url, "empty"), "repo");
    mkdirSync(path);
    await expectPreserved(path);
  });

  it("refuses a finished clone of a different URL with the same folder name", async () => {
    await expectPreserved(checkout("https://example.invalid/other/repo.git"));
  });

  it("checks preflight for a missing target with a credential-bearing recorded origin", async () => {
    const path = join(fixtureRoot(), "repo");
    await expectClonePreflightReachesGit(path);
    const recordedOrigin =
      "https://synthetic-user:synthetic-secret@example.invalid/other/repo.git";
    await expectPreserved(checkout(recordedOrigin));
  });

  it("refuses a finished clone from another local path", async () => {
    await expectPreserved(
      checkout("/fixture/another/repo"),
      "/fixture/current/repo",
    );
  });

  it("refuses a checkout interrupted before cloning completed", async () => {
    await expectPreserved(checkout(url, "interrupted"));
  });

  it("does not reuse a clone with another URL listed as well", async () => {
    const path = checkout("https://example.invalid/other/repo.git");
    git(path, "remote", "set-url", "--add", "origin", url);
    await expectPreserved(path);
  });

  it("checks preflight for a missing fork with a matching upstream", async () => {
    const path = checkout("https://example.invalid/fork/repo.git");
    git(path, "remote", "add", "upstream", url);
    await expectPreserved(path);
    // The existing target guard cannot run once the checkout is gone.
    await expectClonePreflightReachesGit(join(dirname(path), "missing-fork"));
  });

  it("does not reuse a folder inside a clone of the requested URL", async () => {
    const path = join(checkout(url), "repo");
    mkdirSync(path);
    await expectPreserved(path);
  });
});

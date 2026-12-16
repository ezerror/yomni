import { afterEach, expect, it, vi } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  writeFile,
  rm,
  symlink,
  realpath,
} from "node:fs/promises";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import {
  ProfileRelocation,
  profileLocation,
  relocatePaths,
  completeProfileRelocation,
  ProfileRelocationBlockedError,
} from "../src/main/infrastructure/profile-location";
import { nativeStorageManagement } from "../src/main/platform/storage-management";

vi.mock("electron", () => ({ dialog: {}, shell: {}, session: {} }));

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "yomni-location-"));
  roots.push(home);
  const source = join(home, ".yomni");
  await mkdir(source);
  return { home, source, target: join(home, "relocated") };
}

async function registration(
  home: string,
  checkout: string,
  id: string,
  relativePaths = false,
) {
  const common = join(home, "repository", ".git");
  const admin = join(common, "worktrees", id);
  const marker = join(checkout, ".git");
  await mkdir(admin, { recursive: true });
  await mkdir(checkout, { recursive: true });
  await writeFile(
    marker,
    `gitdir: ${relativePaths ? relative(checkout, admin) : admin}\n`,
  );
  await writeFile(join(admin, "commondir"), "../..\n");
  await writeFile(
    join(admin, "gitdir"),
    `${relativePaths ? relative(admin, marker) : marker}\n`,
  );
  return marker;
}
it("starts fresh without reading old profiles and lets explicit launch paths override the saved location", async () => {
  const { home, target } = await fixture();
  expect(profileLocation(home)).toBe(join(home, ".yomni"));
  await writeFile(
    join(home, ".yomni-location.json"),
    JSON.stringify({ path: target }),
  );
  expect(profileLocation(home)).toBe(target);
  expect(profileLocation(home, join(home, "test"))).toBe(join(home, "test"));
});
it("does not migrate process reconnect records bound to the old data directory", async () => {
  const { home, source, target } = await fixture();
  const leases = join(source, "processes", "retained-pty");
  await mkdir(leases, { recursive: true });
  await writeFile(join(leases, "record.json"), "{}");
  await writeFile(join(source, "processes", "other.json"), "{}");
  const relocation = new ProfileRelocation(home, source);
  await relocation.request(target);
  await relocation.finish();
  expect(await readdir(join(target, "processes"))).toEqual(["other.json"]);
  expect(await readdir(leases)).toEqual(["record.json"]);
});
it("copies and verifies files, rebases structured paths and links, preserves prose and switches the bootstrap pointer last", async () => {
  const { home, source, target } = await fixture();
  const data = join(source, "data");
  await mkdir(data);
  const value = {
    path: join(source, "data", "image"),
    text: join(source, "data", "image"),
    nested: { root: join(source, "workspace") },
  };
  await writeFile(join(data, "state.json"), JSON.stringify(value));
  await writeFile(join(data, "payload"), Buffer.from([0, 255, 2, 8]));
  const db = new Database(join(data, "messages.sqlite"));
  db.exec("CREATE TABLE messages (payload TEXT, body TEXT)");
  db.prepare("INSERT INTO messages VALUES (?, ?)").run(
    JSON.stringify(value),
    value.text,
  );
  db.close();
  await symlink(
    data,
    join(source, "linked"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const relocation = new ProfileRelocation(home, source);
  await relocation.request(target);
  expect(profileLocation(home)).toBe(source);
  expect(await relocation.finish()).toBe(true);
  expect(profileLocation(home)).toBe(target);
  const updated = relocatePaths(value, source, target);
  expect(
    JSON.parse(await readFile(join(target, "data/state.json"), "utf8")),
  ).toEqual(updated);
  expect(await readFile(join(target, "data/payload"))).toEqual(
    Buffer.from([0, 255, 2, 8]),
  );
  expect(await realpath(join(target, "linked"))).toBe(
    await realpath(join(target, "data")),
  );
  const copied = new Database(join(target, "data/messages.sqlite"));
  const row = copied.prepare("SELECT * FROM messages").get() as {
    payload: string;
    body: string;
  };
  copied.close();
  expect(JSON.parse(row.payload)).toEqual(updated);
  expect(row.body).toBe(value.text);
  expect(JSON.parse(await readFile(join(data, "state.json"), "utf8"))).toEqual(
    value,
  );
});
it("rejects overlapping or occupied destinations and keeps the current profile when a destination changes", async () => {
  const { home, source, target } = await fixture();
  const relocation = new ProfileRelocation(home, source);
  await expect(relocation.request(join(source, "inside"))).rejects.toThrow(
    "outside",
  );
  await mkdir(target);
  await writeFile(join(target, "keep"), "keep");
  await expect(relocation.request(target)).rejects.toThrow("empty");
  await rm(join(target, "keep"));
  await relocation.request(target);
  await writeFile(join(target, "keep"), "keep");
  await expect(relocation.finish()).rejects.toThrow("Destination changed");
  expect(profileLocation(home)).toBe(source);
});
it("persists the move request after draining and finishes it before the next process opens storage", async () => {
  const { home, source, target } = await fixture();
  await writeFile(
    join(source, "saved.json"),
    JSON.stringify({ path: join(source, "files") }),
  );
  const relocation = new ProfileRelocation(home, source);
  await relocation.request(target);
  await relocation.prepareRestart();
  expect(profileLocation(home)).toBe(source);
  await completeProfileRelocation(home);
  expect(profileLocation(home)).toBe(target);
  expect(
    JSON.parse(await readFile(join(target, "saved.json"), "utf8")).path,
  ).toBe(join(target, "files"));
  await expect(
    readFile(join(home, ".yomni-relocation.json")),
  ).rejects.toThrow();
  await completeProfileRelocation(home);
});

it("keeps installed data out of the default development profile and its aliases", async () => {
  const { home, source } = await fixture();
  const development = join(home, ".yomni-dev");
  const alias = join(home, "alias");
  const relocation = new ProfileRelocation(home, source);
  await expect(relocation.request(development)).rejects.toThrow("Yomni Dev");
  await expect(readdir(development)).rejects.toMatchObject({ code: "ENOENT" });
  await mkdir(development);
  await symlink(
    development,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  await expect(relocation.request(join(alias, "child"))).rejects.toThrow(
    "Yomni Dev",
  );
  const plan = join(home, ".yomni-relocation.json");
  await writeFile(plan, JSON.stringify({ source, destination: alias }));
  await expect(completeProfileRelocation(home)).rejects.toThrow("Yomni Dev");
  expect(profileLocation(home)).toBe(source);
  expect(await readdir(development)).toEqual([]);
  await expect(readFile(plan)).rejects.toMatchObject({ code: "ENOENT" });
});

const layouts = [
  "data/plugins/storage/yomni.worktrees/interactive-worktrees/id/repository",
  "data/plugins/storage/yomni.worktrees/worktrees/task-id",
  "arbitrary/moved/path/repository",
];

it.each(layouts)(
  "blocks relocation of a registered worktree at %s",
  async (path) => {
    const { home, source, target } = await fixture();
    const marker = await registration(home, join(source, path), "id", true);
    const gitfile = await readFile(marker, "utf8");
    const relocation = new ProfileRelocation(home, source);

    await expect(relocation.request(target)).rejects.toMatchObject({
      reason: "registered-worktrees",
    });
    expect(relocation.pending).toBe(false);
    expect(profileLocation(home)).toBe(source);
    expect(await readdir(target)).toEqual([]);
    expect(await readFile(marker, "utf8")).toBe(gitfile);
  },
);

it("retains the legacy directory guard", async () => {
  const { home, source, target } = await fixture();
  await mkdir(join(source, "worktrees"));
  await writeFile(join(source, "worktrees", "legacy-entry"), "legacy");
  await expect(
    new ProfileRelocation(home, source).request(target),
  ).rejects.toBeInstanceOf(ProfileRelocationBlockedError);
});

it("returns the worktree block through the native storage service", async () => {
  const { home, source, target } = await fixture();
  await registration(home, join(source, layouts[0]!), "interactive");
  const relocation = new ProfileRelocation(home, source);
  const restart = vi.fn();
  const { provider } = nativeStorageManagement(relocation, restart);
  const result = await provider.methods.configure!.call(
    { id: "profile", path: target },
    { caller: "test", depth: 0, signal: new AbortController().signal },
  );

  expect(result).toEqual({ blockedReason: "registered-worktrees" });
  expect(relocation.pending).toBe(false);
  expect(restart).not.toHaveBeenCalled();
});

it("ignores empty directories, stale Git file copies, and ordinary repositories", async () => {
  const { home, source, target } = await fixture();
  await mkdir(join(source, "worktrees"));
  await mkdir(join(source, "ordinary", ".git"), { recursive: true });
  const marker = await registration(
    home,
    join(home, "external-checkout"),
    "id",
  );
  await mkdir(join(source, "old-checkout"));
  await writeFile(join(source, "old-checkout", ".git"), await readFile(marker));
  const relocation = new ProfileRelocation(home, source);

  expect(await relocation.request(target)).toBe(true);
  expect(await relocation.finish()).toBe(true);
  expect(profileLocation(home)).toBe(target);
});

it("checks again before copying and clears the rejected restart plan", async () => {
  const { home, source, target } = await fixture();
  await writeFile(join(source, "keep"), "unchanged");
  const relocation = new ProfileRelocation(home, source);
  await relocation.request(target);
  await relocation.prepareRestart();
  await registration(home, join(source, layouts[0]!), "interactive");
  await registration(home, join(source, layouts[1]!), "task");

  await expect(relocation.finish()).rejects.toBeInstanceOf(
    ProfileRelocationBlockedError,
  );
  await expect(completeProfileRelocation(home)).rejects.toBeInstanceOf(
    ProfileRelocationBlockedError,
  );
  expect(await readdir(target)).toEqual([]);
  expect(profileLocation(home)).toBe(source);
  expect(await readFile(join(source, "keep"), "utf8")).toBe("unchanged");
  await expect(
    readFile(join(home, ".yomni-relocation.json")),
  ).rejects.toMatchObject({ code: "ENOENT" });
});

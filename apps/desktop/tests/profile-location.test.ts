import { afterEach, expect, it } from "vitest";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  symlink,
  realpath,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import Database from "better-sqlite3";
import {
  ProfileRelocation,
  profileLocation,
  relocatePaths,
  completeProfileRelocation,
} from "../src/main/infrastructure/profile-location";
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

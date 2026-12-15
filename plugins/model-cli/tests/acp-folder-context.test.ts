import { afterEach, beforeEach, it, expect } from "vitest";
import { mkdtemp, writeFile, readFile, rm, access } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { workspaceInstructions } from "../src/protocols/acp-folder-context";

let root: string, path: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "yomni-acp-folder-"));
  path = join(root, "QWEN.md");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const rules = (text?: string, signal = new AbortController().signal) =>
  workspaceInstructions(root, "QWEN.md", text, signal);

it("lets overlapping goals share rules and waits for the last reader before switching modes", async () => {
  const [a, b] = await Promise.all([rules("first"), rules("first")]);
  const controller = new AbortController();
  const wait = rules(undefined, controller.signal);
  const rejected = expect(wait).rejects.toThrow(/aborted/);
  await a.release();
  await a.release();
  expect((await readFile(path, "utf8")).match(/first/g)).toHaveLength(1);
  controller.abort();
  await rejected;
  const next = rules();
  await b.release();
  const normal = await next;
  await expect(access(path)).rejects.toMatchObject({ code: "ENOENT" });
  await normal.release();
});
it("preserves manual changes inside a generated block across later runs", async () => {
  const a = await rules("first");
  const changed = (await readFile(path, "utf8")).replace(
    "first",
    "my manual edits",
  );
  await writeFile(path, changed);
  await a.release();
  expect(await readFile(path, "utf8")).toEqual(changed);
  const b = await rules("second");
  expect(await readFile(path, "utf8")).toContain("my manual edits");
  await b.release();
  expect(await readFile(path, "utf8")).toEqual(changed);
});
it.each([
  "",
  "prior",
  "prior  \n",
  "before\r\n\r\n",
  "中文\n<!-- yomni:begin -->\nnotes",
])("preserves exact bytes %j", async (body) => {
  await writeFile(path, body);
  const a = await rules("goal");
  await a.release();
  expect(await readFile(path, "utf8")).toEqual(body);
});

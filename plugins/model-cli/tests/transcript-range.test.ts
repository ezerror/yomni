import { execFileSync } from "node:child_process";
import { appendFileSync, renameSync, truncateSync, writeFileSync } from "node:fs";
import { mkdtemp, open, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openTranscript, readTranscriptRange, transcriptChunkBytes } from "../src/transcript-range";
import { scanFileRegionsBackwardAsync } from "../src/transcript-regions";
import { readClaudeTranscriptTailText } from "../src/protocols/claude-transcript-tail-text";
import { readClaudeToolReturnWithoutRequest } from "../src/protocols/claude-tool-return-without-request";

let directory:string, path:string;
beforeEach(async()=>{
  directory=await mkdtemp(join(tmpdir(),"yomni-history-range-"));
  path=join(directory,"chat.jsonl");
});
afterEach(async()=>{await rm(directory,{recursive:true,force:true});});

it("combines Claude tail bytes before decoding a split UTF-8 scalar",async()=>{
  const text="x".repeat(transcriptChunkBytes-1)+"🌲中文";
  await writeFile(path,"prefix"+text);
  expect(await readClaudeTranscriptTailText(path,Buffer.byteLength(text))).toBe(text);
});

it.each(["cut", "aligned", "complete"])("only trusts a complete api-request at the Claude diagnostic limit (%s)", async mode => {
  const now = Date.now();
  const tail = [
    { type: "api-request" },
    { type: "assistant", message: { id: "a", stop_reason: "tool_use", content: [{ type: "tool_use", id: "t" }] } },
    { type: "user", timestamp: new Date(now - 9000).toISOString(), message: {
      content: [{ type: "tool_result", tool_use_id: "t", content: "done" }],
    } },
  ].map(row => JSON.stringify(row)).join("\n") + "\n";
  const prefix = mode === "aligned" ? "prior\n" : mode === "cut" ? "unrelated prefix " : "";
  const data = tail + " ".repeat(512 * 1024 - Buffer.byteLength(tail) - 1) + "\n";
  await writeFile(path, prefix + data);
  const at = await readClaudeToolReturnWithoutRequest({
    transcriptPath: path, stillWanted: () => true, quietMs: 100, now, toolIds: ["t"],
  });
  expect(at).toBe(mode === "cut" ? null : now - 9000);
});

it.each([1, 2, 5, 8, 17, 1024])("preserves byte offsets and skips fully seen JSONL records at chunk size %d", async chunkBytes => {
  const rows = ["seen🌲", "已读", "half-中文🌲", "next", "last"];
  const text = rows.join("\n") + "\n";
  const data = Buffer.from(text);
  await writeFile(path, text);
  for (const floor of [0, data.indexOf("half-"), data.indexOf("half-") + 6, data.indexOf("next") - 1, data.length]) {
    const observed: string[][] = [];
    const slices: [number, Buffer][] = [];
    const errors = vi.fn();
    await scanFileRegionsBackwardAsync(path, { floor, chunkBytes, maxScanBytes: 5000 }, (region, at) => {
      slices.push([at, region]);
      observed.push(region.toString().split("\n").filter(Boolean));
      return undefined;
    }, () => true, errors);
    expect(errors).not.toHaveBeenCalled();
    for (const [at, region] of slices) expect(region).toEqual(data.subarray(at, at + region.length));
    const first = floor === 0 ? 0 : floor === data.length ? rows.length : 2;
    expect(observed.reverse().flat()).toEqual(rows.slice(first));
  }
});

it("stops at a match, drops leading fragments and honors cancellation while scanning backward", async () => {
  await writeFile(path, "中文".repeat(900) + "\nold\nmatch\nlatest\n");
  const limits = { chunkBytes: 3, maxScanBytes: 100 };
  const seen: string[] = [];
  const result = await scanFileRegionsBackwardAsync(path, limits, (region, at) => {
    seen.push(region.toString());
    return region.includes("match") ? at : undefined;
  });
  expect(result).toBe(5405);
  expect(seen).toEqual(["latest", "match"]);
  const complete: string[] = [];
  await scanFileRegionsBackwardAsync(path, limits, region => {
    complete.push(region.toString());
    return undefined;
  });
  expect(complete).toEqual(["latest", "match", "old"]);
  const stop = vi.fn(() => undefined);
  await scanFileRegionsBackwardAsync(path, limits, stop, () => stop.mock.calls.length === 0);
  expect(stop).toHaveBeenCalledOnce();
});

it.each(["replace", "append", "truncate"])("discards an unstable reverse scan after a concurrent %s", async operation => {
  await writeFile(path, "first\nsecond\nlast\n");
  const err = vi.fn();
  const match = await scanFileRegionsBackwardAsync(path, { chunkBytes: 7, maxScanBytes: 100 }, () => {
    if (operation === "replace") {
      writeFileSync(path + ".new", "other\nsecond\nlast\n");
      renameSync(path + ".new", path);
    } else if (operation === "append") appendFileSync(path, "extra\n");
    else truncateSync(path, 2);
    return "stale";
  }, () => true, err);
  expect(match).toBeUndefined();
  expect(err).toHaveBeenCalledOnce();
});

it("rejects non-files before transcript reads and distinguishes missing files from an empty match", async () => {
  await expect(openTranscript(directory)).rejects.toThrow();
  await expect(readClaudeTranscriptTailText(directory, 128)).resolves.toBeNull();
  const visit = vi.fn(), error = vi.fn();
  const limits = { chunkBytes: 4, maxScanBytes: 20 };
  await scanFileRegionsBackwardAsync(path, limits, visit, () => true, error);
  expect(error).toHaveBeenCalledOnce();
  await writeFile(path, "");
  await scanFileRegionsBackwardAsync(path, limits, visit, () => true, error);
  expect(error).toHaveBeenCalledOnce();
  expect(visit).not.toHaveBeenCalled();
});

if (process.platform !== "win32") {
  it("rejects a writer-less FIFO and its symlink without waiting for a writer", async () => {
    execFileSync("mkfifo", [path]);
    await symlink(path, path + ".link");
    for (const file of [path, path + ".link"]) {
      await expect(openTranscript(file)).rejects.toThrow(/unavailable/);
      expect(await readClaudeTranscriptTailText(file, 128)).toBeNull();
    }
  }, 4000);
}

it("restarts at zero when a larger file takes the same path",async()=>{
  await writeFile(path,"a");
  const first=await open(path,"r");
  const cursor=await readTranscriptRange(first,0).finally(()=>first.close());
  await writeFile(path+".next","a different file");
  await rename(path+".next",path);
  const second=await open(path,"r");
  try {
    const result=await readTranscriptRange(second,cursor.nextByteOffset,cursor.fileIdentity);
    expect(result).toMatchObject({nextByteOffset:0,reset:true,hasMore:true});
    expect(result.bytes.length).toBe(0);
  } finally {await second.close();}
});

it("discards bytes when truncation races a successful read",async()=>{
  await writeFile(path,"old contents");
  const file=await open(path,"r+");
  try {
    const before=await file.stat();
    const stat=file.stat.bind(file);
    vi.spyOn(file,"stat").mockImplementationOnce(async()=>before).mockImplementationOnce(async()=>{
      await file.truncate(1);
      return stat();
    });
    const result=await readTranscriptRange(file,0);
    expect(result).toMatchObject({reset:true,nextByteOffset:0,fileSize:1});
    expect(result.bytes.length).toBe(0);
  } finally {await file.close();}
});

it.each([-1,1.5,Number.MAX_SAFE_INTEGER+1])("refuses an invalid byte offset %s",async offset=>{
  await writeFile(path,"test");
  const file=await open(path,"r");
  try {await expect(readTranscriptRange(file,offset)).rejects.toThrow(/range/);}
  finally {await file.close();}
});

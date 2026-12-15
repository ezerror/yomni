import { mkdtemp, open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readTranscriptRange, transcriptChunkBytes } from "../src/transcript-range";
import { readClaudeTranscriptTailText } from "../src/protocols/claude-transcript-tail-text";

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

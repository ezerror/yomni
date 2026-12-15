import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { transcriptCursor, transcriptLines } from "../src/transcript-lines";
import { expect, it } from "vitest";
import { scanSessionHistory, type HistoryRecord } from "../src/session-history";

const limit = 10 * 1024 * 1024;
const id = "aaad0000-bbbb-4ccc-8ddd-eeeeeeeeeeee";

it.each(["pi","kiro"])("marks partial %s history on fresh and cached scans and keeps complete neighbours", async agent => {
  const home = await mkdtemp(join(tmpdir(),"bounded-history-"));
  try {
    const pi = agent === "pi";
    const dir = join(home,pi?".pi/agent/sessions":".kiro/sessions/cli");
    await mkdir(dir,{recursive:true});
    const path = join(dir,id);
    if (!pi) await writeFile(path+".json",JSON.stringify({session_id:id,cwd:home}));
    const message = (text:string) => JSON.stringify(pi
      ? {type:"message",message:{role:"user",content:text}}
      : {kind:"Prompt",data:{content:[{kind:"text",data:text}]}});
    const head = pi ? JSON.stringify({type:"session",id,cwd:home})+"\r\n" : "";
    const entries = new Map<string,{fingerprint:string;records:HistoryRecord[]}>();
    const scan = () => scanSessionHistory(new AbortController().signal,home,{},new Set([agent]),{
      read:key=>entries.get(key), write:(key,fingerprint,records)=>{entries.set(key,{fingerprint,records});},prune:()=>{},
    });
    const log = path+".jsonl";
    await writeFile(log,head+[message("一"),message("🦀".repeat(limit/4)),message("二")].join("\r\n"));
    for (let n=0;n<2;n++) {
      const result = await scan();
      expect(result.records).toHaveLength(1);
      expect(result.partial).toBe(true);
      expect(result.records[0]!.skippedRecords).toEqual([{
        byteOffset:Buffer.byteLength(head+message("一")+"\r\n"),
        approximateBytes:limit+Buffer.byteLength(message(""))+1,
      }]);
      expect(result.records[0]!.messages.map(m=>m.text)).toEqual(["一","二"]);
    }
    await writeFile(log,head+message("三"));
    const next = await scan();
    expect(next.partial).toBe(false);
    expect(next.records[0]!.messages.map(m=>m.text)).toEqual(["三"]);
  } finally { await rm(home,{recursive:true,force:true,maxRetries:3}); }
});

it("retains the last complete byte offset through split multibyte input", async () => {
  const state = transcriptCursor(37);
  const bytes = Buffer.from("中文🦀\r\n\nabc\rxyz\n半");
  const seen: string[] = [];
  for await (const row of transcriptLines(Readable.from([...bytes].map(n=>Buffer.from([n]))),state)) seen.push(row);
  expect(seen).toEqual(["中文🦀","","abc\rxyz"]);
  expect(state).toEqual({bytesRead:bytes.length,consumedThrough:37+bytes.length-3,
    trailingPartialLine:"半",skippedRecords:[]});
});

it("cancels before a second row in the same chunk and releases the reader", async () => {
  const controller = new AbortController();
  const stream = Readable.from([Buffer.from("a\nb\n")]);
  const rows = transcriptLines(stream,transcriptCursor(),controller.signal);
  expect((await rows.next()).value).toBe("a");
  controller.abort();
  await expect(rows.next()).rejects.toMatchObject({name:"AbortError"});
  expect(stream.destroyed).toBe(true);
});

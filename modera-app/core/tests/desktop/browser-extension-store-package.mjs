import { build } from "esbuild";
import electron from "electron";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Explicit integration probe: installs and removes the real package in a disposable session.
const root = await mkdtemp(join(tmpdir(), "browser-store-package-"));
const output = resolve("artifacts/desktop/browser-extension-store-package");
await mkdir(output, { recursive: true });
const main = join(root, "main.cjs");
await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: "ts",
    contents: `
import {app,session} from 'electron';
import {join} from 'node:path';
import {writeFile,readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {BrowserExtensions} from './core/apps/desktop/src/main/web-preview/browser-extensions';
const root=${JSON.stringify(root)},output=${JSON.stringify(output)};
app.setPath('userData',join(root,'data'));
app.whenReady().then(async()=>{
 const ses=session.fromPartition('persist:store-package');
 const manager=new BrowserExtensions(join(root,'extensions'));
 const result={checks:[],warnings:[]};
 process.on('warning',warning=>result.warnings.push(warning.message));
 const fetch=ses.fetch.bind(ses);
 ses.fetch=async(...args)=>{
   const response=process.env.MODERA_EXTENSION_CRX ? new Response(await readFile(process.env.MODERA_EXTENSION_CRX)) : await fetch(...args);
   const bytes=Buffer.from(await response.clone().arrayBuffer());
   result.bytes=bytes.length;result.sha256=createHash('sha256').update(bytes).digest('hex');return response;
 };
 try {
  const id='bgnkhhnnamicmpeenaelnjfhikgbkllg';
  const items=await manager.install(ses,{source:'store',id},{approve:async manifest=>{result.confirmationName=manifest.name;return true;}});
  assert.equal(items[0].id,id);assert.equal(items[0].loaded,true);
  result.checks.push('real AdGuard CRX identity, extraction, confirmation and load');
  result.installed={id:items[0].id,name:items[0].name,version:items[0].version,loaded:items[0].loaded};
  await manager.remove(ses,id);assert.deepEqual(await manager.list(ses),[]);
  result.checks.push('real package unload and removal after service-worker file handles release');
  result.passed=true;
 }catch(error){result.passed=false;result.error=String(error.stack||error);result.cause=String(error.cause?.stack||'');}
 await writeFile(join(output,'result.json'),JSON.stringify(result,null,2));app.exit(result.passed?0:1);
}).catch(error=>{console.error(error);app.exit(1)});
`,
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  external: ["electron"],
  outfile: main,
});
try {
  const result = await new Promise((resolveRun, reject) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(electron, [main], {
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let log = "";
    child.stdout.on("data", (chunk) => (log += chunk));
    child.stderr.on("data", (chunk) => (log += chunk));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Real extension package probe timed out"));
    }, 120000);
    child.once("error", reject);
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolveRun({ code, log });
    });
  });
  await writeFile(join(output, "runtime.log"), result.log);
  console.log(await readFile(join(output, "result.json"), "utf8"));
  if (result.code) process.exitCode = 1;
} finally {
  await rm(root, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
}

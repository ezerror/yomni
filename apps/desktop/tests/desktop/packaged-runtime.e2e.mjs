import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile, mkdtemp } from "node:fs/promises";
import { resolve, join } from "node:path";
import { build } from "esbuild";
const product = resolve(process.argv[2]);
const executable = process.argv[3]
  ? resolve(process.argv[3])
  : join(product, "Yomni.exe");
const evidence = await mkdtemp(resolve("artifacts/packaged-runtime-"));
const searchFixture = join(evidence, "search.txt");
await writeFile(searchFixture, "yomni packaged search fixture");
const fixtures = join(evidence, "fixtures.cjs");
await build({
  entryPoints: ["tests/attachment-files.ts"],
  bundle: true,
  platform: "node",
  format: "cjs",
  outfile: fixtures,
});
const script = join(evidence, "probe.cjs");
await writeFile(
  script,
  `
const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { Worker } = require("node:worker_threads");
const { execFileSync } = require("node:child_process");
const { existsSync, readFileSync, realpathSync } = require("node:fs");
const path = require("node:path");
const product = process.argv[2];
const runtime = createRequire(path.join(product, "resources/app/package.json"));
const {makePdf,makeDocx} = require(${JSON.stringify(fixtures)});
(async () => {
 const Database = runtime("better-sqlite3");
 const db = new Database(":memory:"); assert.equal(db.prepare("select 42 as value").get().value,42); db.close();
 const search = createRequire(path.join(product,"resources/plugins/search/package.json"));
 const rg = await import(require("node:url").pathToFileURL(search.resolve("@vscode/ripgrep")).href);
 assert.match(execFileSync(rg.rgPath,["--version"],{encoding:"utf8"}),/ripgrep/);
 assert.equal(execFileSync(rg.rgPath,["--fixed-strings","packaged search",${JSON.stringify(searchFixture)}],{encoding:"utf8"}).trim(),"yomni packaged search fixture");
 assert.match(runtime("esbuild").transformSync("const value: number = 42",{loader:"ts"}).code,/42/);
 const pty = runtime("node-pty").spawn("cmd.exe",["/d","/c","echo YOMNI_PTY_OK"],{cwd:product,env:process.env});
 let output="";
 await new Promise((resolve,reject) => { const timer=setTimeout(()=>{pty.kill();reject(new Error("PTY timeout"));},10000);pty.onData(text=>output+=text);pty.onExit(()=>{clearTimeout(timer);resolve();}); });
 assert.match(output,/YOMNI_PTY_OK/);
 const plugins = path.join(product, "resources/plugins");
 const signal = new AbortController().signal;
 const layout = JSON.parse(readFileSync(path.join(plugins, "layout.json"), "utf8"));
 const rootOf = (name) => path.join(product, "resources", layout.archived.includes(name) ? "plugins.asar" : "plugins", name);
 for (const name of ["browser", "skills", "local-embeddings", "content", "history-search", "filesystem", "ssh"]) {
   const root = rootOf(name);
   const plugin = createRequire(path.join(root, "package.json"));
   assert.equal(typeof plugin("./dist/index.cjs").activate, "function", name);
   const zod = plugin("zod");
   assert.equal(zod.z.string().parse("ok"), "ok");
   if (!existsSync(path.join(root, "node_modules/zod")))
     assert.equal(plugin.resolve("zod/package.json"), runtime.resolve("zod/package.json"));
 }
 const browserRoot = rootOf("browser");
 const browserManifest = JSON.parse(readFileSync(path.join(browserRoot, "yomni-manifest.json"), "utf8"));
 const browserSettings = browserManifest.frontends.settings;
 assert.match(readFileSync(realpathSync(path.join(browserRoot, browserSettings.root, browserSettings.entry)), "utf8"), /<html/i);
 const catalogCleanup = [];
 const embedding = await require(path.join(rootOf("local-embeddings"), "dist/index.cjs")).activate({
   signal, storagePath: __dirname, lifetime: { defer: (close) => catalogCleanup.push(close), finalize: (close) => catalogCleanup.push(close) }
 });
 try {
   const models = await embedding.services["yomni.local-embeddings.catalog"].methods.list.call({}, { signal });
   assert.ok(models.length > 0);
 } finally { for (const close of catalogCleanup.reverse()) await close(); }
 const cleanup = [];
 const pdf = require(path.join(plugins, "pdf-text/dist/index.cjs"));
 const { services } = await pdf.activate({ signal, lifetime: { defer: close => cleanup.push(close) } });
 try {
  for (const layout of ["flow", "lines"]) {
   const result = await services["yomni.pdf-text.parser"].methods.extract.call({ bytes: makePdf("YOMNI_PDF_OK"), layout }, { signal });
   assert.equal(result.pages, 1);
   assert.match(result.text, /YOMNI_PDF_OK/);
  }
  for (const owner of ["content", "filesystem"])
   assert.equal(existsSync(path.join(plugins, owner, "node_modules/pdfjs-dist")), false);
 } finally {
  for (const close of cleanup) await close();
 }
 const bytes = await makeDocx("YOMNI_DOCX_OK");
 const mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
 const docx = await new Promise((resolve,reject)=>{
   const worker=new Worker(path.join(plugins,"content/dist/attachment-text.worker.cjs"),{workerData:{metadata:{id:"docx",name:"Evidence.docx",mimeType,size:bytes.length},bytes}});
   const timer=setTimeout(()=>{worker.terminate();reject(new Error("Extraction timeout"));},20000);
   worker.once("error",reject);worker.once("message",message=>{clearTimeout(timer);worker.terminate();if(!message.ok)reject(new Error(message.error));else resolve(message.result);});
 });
 assert.match(docx.text, /YOMNI_DOCX_OK/);
 const imageRoot = rootOf("filesystem");
 const imageWorker = new Worker(path.join(imageRoot,"dist/media.worker.cjs"), {workerData:{resourcePath:imageRoot}});
 try {
   const { once } = require("node:events");
   const reply = once(imageWorker, "message", {signal: AbortSignal.timeout(20000)});
   const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAB9AAAAAKCAYAAADsOsW+AAAAb0lEQVR4Ae3BAQEAIADDoPn+nTWIwLl1AwAAAAAAAIDPLQAAAAAAAACgBQAAAAAAAAC0AAAAAAAAAIAWAAAAAAAAANACAAAAAAAAAFoAAAAAAAAAQAsAAAAAAAAAaAEAAAAAAAAALQAAAAAAAACgBzEjAhJMafSrAAAAAElFTkSuQmCC", "base64");
   imageWorker.postMessage({bytes:png,extension:"png"});
   const [message] = await reply;
   assert.ifError(message.error);
   assert.equal(message.value.originalWidth, 2000);
   assert.equal(message.value.width, 1600);
   assert.equal(message.value.images[0].mimeType,"image/png");
 } finally { await imageWorker.terminate(); }
 process.stdout.write(JSON.stringify({passed:true,sqlite:true,ripgrep:true,esbuild:true,pty:true,pdf:true,docx:true,pluginResolution:true,browserSettings:true,embeddingCatalog:true,imageResize:true}), () => process.exit(0));
})().catch(error=>{console.error(error);process.exit(1);});
`,
);
try {
  const result = await promisify(execFile)(executable, [script, product], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NODE_PATH: "" },
    windowsHide: true,
    timeout: 60000,
  });
  await writeFile(join(evidence, "result.json"), result.stdout);
  console.log(result.stdout.trim() + " Evidence: " + evidence);
} catch (cause) {
  await writeFile(join(evidence, "failure.txt"), String(cause.stderr ?? cause));
  throw cause;
}

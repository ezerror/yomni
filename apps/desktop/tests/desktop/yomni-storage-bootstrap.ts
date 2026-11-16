import { app, BrowserWindow, protocol, session } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { migrateBrowserStorage } from "../../src/main/infrastructure/browser-storage-migration";

const root = process.env.YOMNI_MIGRATION_FIXTURE!;
const userData = join(root, "runtime/electron");
mkdirSync(userData, { recursive: true });
writeFileSync(join(root, ".yomni-migration-v1.json"), '{"version":1,"source":"legacy"}');
writeFileSync(join(userData, "Local State"), "{}");
app.setPath("userData", userData);
app.on("window-all-closed", () => {});
protocol.registerSchemesAsPrivileged(["pal-plugin-ui", "yomni-plugin-ui"].map(scheme => ({scheme, privileges: {standard: true, secure: true, supportFetchAPI: true}})));
const blank = () => new Response("<!doctype html><meta charset=utf-8>", {headers: {"Content-Type":"text/html"}});
async function main() {
await app.whenReady();
try {
  const oldPartition = "persist:old-plugin", newPartition = "persist:new-plugin";
  const source = session.fromPartition(oldPartition);
  source.protocol.handle("pal-plugin-ui", blank);
  const old = new BrowserWindow({show:false,webPreferences:{session:source,sandbox:true,contextIsolation:true,nodeIntegration:false}});
  await old.loadURL("pal-plugin-ui://old/index.html");
  await old.webContents.executeJavaScript(`(async()=>{
    localStorage.setItem('pal.theme',JSON.stringify({mode:'dark',palette:'pal'}));
    const open=name=>new Promise((resolve,reject)=>{const r=indexedDB.open(name,1);r.onupgradeneeded=()=>r.result.createObjectStore('workspaces');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
    for(const name of ['pal-panel-workspaces','thoughtdag-user-documents']){
      const db=await open(name),value={owner:'pal.filesystem',text:'pal.user prose',blob:new Blob(['内容'],{type:'text/plain'}),bytes:new Uint8Array([1,255])};value.self=value;
      await new Promise((resolve,reject)=>{const tx=db.transaction('workspaces','readwrite');tx.objectStore('workspaces').put(value,'workspace');tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});db.close();
    }
  })()`);
  old.destroy();
  source.protocol.unhandle("pal-plugin-ui");
  await migrateBrowserStorage({userData,sourcePartition:oldPartition,targetPartition:newPartition,oldOrigin:"pal-plugin-ui://old",newOrigin:"yomni-plugin-ui://new"});
  const target=session.fromPartition(newPartition);
  target.protocol.handle("yomni-plugin-ui",blank);
  const current=new BrowserWindow({show:false,webPreferences:{session:target,sandbox:true,contextIsolation:true,nodeIntegration:false}});
  await current.loadURL("yomni-plugin-ui://new/index.html");
  const result=await current.webContents.executeJavaScript(`(async()=>{
    const output={theme:JSON.parse(localStorage.getItem('yomni.theme')),databases:[]};
    for(const name of ['yomni-panel-workspaces','thoughtdag-user-documents']){
      const db=await new Promise((resolve,reject)=>{const r=indexedDB.open(name);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
      const value=await new Promise((resolve,reject)=>{const r=db.transaction('workspaces').objectStore('workspaces').get('workspace');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
      output.databases.push({name,owner:value.owner,text:value.text,blob:await value.blob.text(),bytes:Array.from(value.bytes),cyclic:value.self===value});db.close();
    }return output;
  })()`);
  assert.deepEqual(result.theme,{mode:"dark",palette:"yomni"});
  assert.equal(result.databases[0].owner,"yomni.filesystem");
  assert.equal(result.databases[1].owner,"pal.filesystem");
  for(const db of result.databases){assert.equal(db.cyclic,true);assert.equal(db.blob,"内容");assert.equal(db.text,"pal.user prose");assert.deepEqual(db.bytes,[1,255]);}
  current.destroy();
  await migrateBrowserStorage({userData,sourcePartition:oldPartition,targetPartition:newPartition,oldOrigin:"pal-plugin-ui://old",newOrigin:"yomni-plugin-ui://new"});
  writeFileSync(join(root,"result.json"),JSON.stringify({passed:true,checks:["localStorage namespace and theme","IndexedDB schema and metadata","independent partition and origin","cyclic objects, blobs and binary data","user prose unchanged","idempotent restart"]},null,2));
  console.log("Yomni browser storage migration passed");
  app.exit(0);
} catch(error){console.error(error);app.exit(1);}
}
void main().catch(error=>{console.error(error);app.exit(1);});

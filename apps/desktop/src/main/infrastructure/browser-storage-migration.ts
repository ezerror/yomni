import { BrowserWindow, session, type Session } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { migrateYomniMetadata, yomniIdentity } from "./yomni-migration";

import { browserStorageCodec } from "./browser-storage-codec";

const pending = new Map<string, Promise<void>>();
let migrationQueue = Promise.resolve();
const exportStorage = `(async () => {
  ${browserStorageCodec}
  const databases = [];
  for (const info of await indexedDB.databases()) {
    if (!info.name) continue;
    const db = await new Promise((resolve, reject) => { const r = indexedDB.open(info.name); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
    try {
      const stores = [];
      for (const name of db.objectStoreNames) {
        const tx = db.transaction(name, 'readonly'), store = tx.objectStore(name);
        const read = request => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
        const [keys, values] = await Promise.all([read(store.getAllKeys()), read(store.getAll())]);
        stores.push({ name, keyPath: store.keyPath, autoIncrement: store.autoIncrement, indexes: Array.from(store.indexNames).map(name => { const i = store.index(name); return { name, keyPath: i.keyPath, unique: i.unique, multiEntry: i.multiEntry }; }), keys: await Promise.all(keys.map(pack)), values: await Promise.all(values.map(pack)) });
      }
      databases.push({ name: db.name, version: db.version, stores });
    } finally { db.close(); }
  }
  return { local: Object.fromEntries(Object.keys(localStorage).map(key => [key, localStorage.getItem(key)])), databases };
})()`;

async function transfer(
  source: Session,
  target: Session,
  oldOrigin: string,
  newOrigin: string,
) {
  const schemes = [
    [source, new URL(oldOrigin).protocol.slice(0, -1)],
    [target, new URL(newOrigin).protocol.slice(0, -1)],
  ] as const;
  const handlers: (readonly [Session, string])[] = [];
  const windows: BrowserWindow[] = [];
  try {
    for (const [ses, scheme] of schemes) {
      if (!(await ses.protocol.isProtocolHandled(scheme))) {
        ses.protocol.handle(
          scheme,
          () =>
            new Response("<!doctype html><meta charset=utf-8>", {
              headers: { "Content-Type": "text/html" },
            }),
        );
        handlers.push([ses, scheme]);
      }
    }
    const open = async (ses: Session, origin: string) => {
      const window = new BrowserWindow({
        show: false,
        webPreferences: {
          session: ses,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      windows.push(window);
      await window.loadURL(origin + "/.yomni-migrate");
      return window.webContents;
    };
    const destination = await open(target, newOrigin);
    if (
      await destination.executeJavaScript(
        'localStorage.getItem("yomni.migration.storage.v1") === "done"',
      )
    )
      return;
    const origin = await open(source, oldOrigin);
    const snapshot = (await origin.executeJavaScript(exportStorage)) as {
      local: Record<string, string>;
      databases: { name: string; version: number; stores: unknown[] }[];
    };
    const local: Record<string, string> = {};
    for (const [key, text] of Object.entries(snapshot.local)) {
      let value = text;
      try {
        value = JSON.stringify(
          migrateYomniMetadata(JSON.parse(text), ["", ""]),
        );
      } catch {
        /* opaque user strings stay intact */
      }
      local[yomniIdentity(key)] = value;
    }
    const payload = {
      local,
      databases: snapshot.databases.map((db) => ({
        ...db,
        name:
          db.name === "pal-panel-workspaces"
            ? "yomni-panel-workspaces"
            : db.name,
        stores:
          db.name === "pal-panel-workspaces"
            ? migratePanelGraphs(db.stores)
            : db.stores,
      })),
    };
    await destination.executeJavaScript(`(async payload => {
      ${browserStorageCodec}
      for (const [key, value] of Object.entries(payload.local)) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
      for (const info of payload.databases) {
        const db = await new Promise((resolve,reject) => {
          const r = indexedDB.open(info.name, info.version);
          r.onupgradeneeded = () => { for (const s of info.stores) { const store = r.result.createObjectStore(s.name, { keyPath:s.keyPath, autoIncrement:s.autoIncrement }); for (const i of s.indexes) store.createIndex(i.name,i.keyPath,{unique:i.unique,multiEntry:i.multiEntry}); } };
          r.onsuccess=()=>resolve(r.result); r.onerror=()=>reject(r.error);
        });
        try { if(info.stores.length) await new Promise((resolve,reject) => {
          const tx=db.transaction(info.stores.map(s=>s.name),'readwrite');
          tx.oncomplete=()=>resolve(); tx.onerror=()=>reject(tx.error); tx.onabort=()=>reject(tx.error);
          for(const s of info.stores){const store=tx.objectStore(s.name);s.values.forEach((value,i)=>{const v=unpack(value),key=unpack(s.keys[i]),request=store.get(key);request.onsuccess=()=>{if(request.result===undefined){if(s.keyPath===null)store.put(v,key);else store.put(v);}};});}
        }); } finally { db.close(); }
      }
      localStorage.setItem('yomni.migration.storage.v1','done');
    })(${JSON.stringify(payload)})`);
    await target.flushStorageData();
  } finally {
    for (const window of windows) if (!window.isDestroyed()) window.destroy();
    for (const [ses, scheme] of handlers) ses.protocol.unhandle(scheme);
  }
}

/** Per-origin migration runs before its first frontend script, including independent plugin partitions. */
export function migrateBrowserStorage(input: {
  userData: string;
  sourcePartition?: string;
  targetPartition?: string;
  oldOrigin: string;
  newOrigin: string;
}) {
  const marker = join(
    dirname(dirname(input.userData)),
    ".yomni-migration-v1.json",
  );
  if (
    !existsSync(marker) ||
    JSON.parse(readFileSync(marker, "utf8")).fresh ||
    !existsSync(join(input.userData, "Local State"))
  )
    return;
  const key = `${input.targetPartition ?? "default"}|${input.newOrigin}`;
  let operation = pending.get(key);
  if (!operation) {
    operation = migrationQueue
      .then(() =>
        transfer(
          input.sourcePartition
            ? session.fromPartition(input.sourcePartition)
            : session.defaultSession,
          input.targetPartition
            ? session.fromPartition(input.targetPartition)
            : session.defaultSession,
          input.oldOrigin,
          input.newOrigin,
        ),
      )
      .catch((error) => {
        pending.delete(key);
        throw error;
      });
    migrationQueue = operation.catch(() => {});
    pending.set(key, operation);
  }
  return operation;
}

function migratePanelGraphs(stores: unknown[]) {
  const next = structuredClone(stores) as {
    keys: { root: number; nodes: any[] }[];
    values: { nodes: any[] }[];
  }[];
  for (const store of next) {
    for (const graph of store.keys) {
      const root = graph.nodes[graph.root];
      if (root?.t === "value" && typeof root.v === "string")
        root.v = yomniIdentity(root.v);
    }
    for (const graph of store.values)
      for (const node of graph.nodes) {
        if (node.t !== "object") continue;
        for (const [field, index] of node.entries) {
          const child = graph.nodes[index];
          if (child?.t === "value")
            child.v = migrateYomniMetadata(child.v, ["", ""], field);
        }
      }
  }
  return next;
}

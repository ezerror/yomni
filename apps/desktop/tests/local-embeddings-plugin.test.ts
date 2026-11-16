import { afterEach, describe, expect, it, vi } from "vitest";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { delimiter, join, relative, isAbsolute } from "node:path";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import type { ServiceHandle, PluginManifest } from "@yomni/contracts/plugin";
import { PluginRuntime } from "@yomni/plugin-host";
import { createPublicCapabilities } from "../../../packages/plugin-sdk/src/public-capabilities";
import { LocalEmbeddingsClient } from "../../../packages/plugin-sdk/src/local-embeddings";
import { TaskGateway } from "@yomni/plugin-host";
import type { PublicSource } from "../src/main/public-capabilities/source";
import { localPluginSource } from "../src/main/plugins/local-plugin-source";

const localId = "yomni.local-embeddings";
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanups.splice(0).reverse()) await close();
});
/** The actual package spawns this executable. Only uv's download/model setup is substituted. */
async function installUvShim(directory: string) {
  await mkdir(directory);
  if (process.platform === "win32") {
    const source = join(directory, "Uv.cs");
    await writeFile(
      source,
      String.raw`
using System;
using System.IO;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Web.Script.Serialization;
class Uv {
  static void Main() {
    var root = AppDomain.CurrentDomain.BaseDirectory;
    File.AppendAllText(Path.Combine(root, "started.txt"), Process.GetCurrentProcess().Id + "\n");
    if (File.Exists(Path.Combine(root, "stall"))) Thread.Sleep(Timeout.Infinite);
    var json = new JavaScriptSerializer();
    Console.WriteLine("{\"ready\":true}");
    string line;
    while ((line = Console.ReadLine()) != null) {
      var request = json.Deserialize<Dictionary<string, object>>(line);
      var vectors = new List<double[]>();
      foreach (var text in (ArrayList)request["texts"]) vectors.Add(new double[]{0.1,0.2});
      Console.WriteLine(json.Serialize(new { id = request["id"], vectors = vectors }));
    }
  }
}`,
    );
    await promisify(execFile)(
      join(
        process.env.SystemRoot ?? "C:/Windows",
        "Microsoft.NET/Framework64/v4.0.30319/csc.exe",
      ),
      [
        "/nologo",
        "/r:System.Web.Extensions.dll",
        `/out:${join(directory, "uv.exe")}`,
        source,
      ],
      { windowsHide: true },
    );
  } else {
    const path = join(directory, "uv");
    await writeFile(
      path,
      `#!/usr/bin/env node\nconst fs=require('node:fs'),path=require('node:path');const root=__dirname;fs.appendFileSync(path.join(root,'started.txt'),process.pid+'\\n');if(fs.existsSync(path.join(root,'stall')))setInterval(()=>{},1000);else{console.log(JSON.stringify({ready:true}));require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const r=JSON.parse(line);console.log(JSON.stringify({id:r.id,vectors:r.texts.map(()=>[0.1,0.2])}))});}\n`,
    );
    await chmod(path, 0o755);
  }
  return {
    async started() {
      return readFile(join(directory, "started.txt"), "utf8").then(
        (text) => text.trim().split(/\s+/).map(Number),
        () => [] as number[],
      );
    },
    async stall(value: boolean) {
      if (value) await writeFile(join(directory, "stall"), "");
      else await rm(join(directory, "stall"), { force: true });
    },
    exited(pid: number) {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    },
  };
}
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "yomni-local-embedding-runtime-"));
  const shimDirectory = join(root, "bin");
  const processes = await installUvShim(shimDirectory);
  const originalPath = process.env.PATH;
  process.env.PATH = `${shimDirectory}${delimiter}${originalPath ?? ""}`;
  const [modelsSource, localSource] = await Promise.all([
    localPluginSource(
      fileURLToPath(new URL("../../../plugins/models", import.meta.url)),
    ),
    localPluginSource(
      fileURLToPath(
        new URL("../../../plugins/local-embeddings", import.meta.url),
      ),
    ),
  ]);
  const localManifest = localSource.manifest;
  const modelsManifest = modelsSource.manifest;
  const enabled = new Set([modelsManifest.id, localId, "test.consumer"]);
  let runtime!: PluginRuntime;
  let gateway!: TaskGateway;
  runtime = new PluginRuntime(
    [
      {
        context(entry) {
          return {
            public: () => {
              const signal = entry.lifetime!.signal;
              const source: PublicSource = {
                id: `${entry.source.manifest.id}.activation`,
                owner: entry.source.manifest.id,
                label: entry.source.manifest.name,
                signal,
                taskSignal: signal,
                window: undefined,
                visible: () => false,
                admits: () => true,
                context: { sessionId: "", runId: "", signal },
                request: {
                  id: entry.source.manifest.id,
                  sessionId: "",
                  locale: "en",
                },
              };
              return createPublicCapabilities(
                (operation, input) => gateway.call(source, operation, input),
                () => () => {},
              );
            },
          };
        },
      },
    ],
    (id) => enabled.has(id),
    async (id) => join(root, id),
  );
  gateway = new TaskGateway(runtime);
  cleanups.push(async () => {
    try {
      await runtime.close();
    } finally {
      process.env.PATH = originalPath;
    }
    const part = relative(tmpdir(), root);
    if (!part || part.startsWith("..") || isAbsolute(part))
      throw new Error("Unsafe cleanup");
    await rm(root, { recursive: true, force: true });
  });
  runtime.add(modelsSource);
  runtime.add(localSource);
  let handles: Readonly<Record<string, ServiceHandle>> = {};
  const consumer: PluginManifest = {
    apiVersion: 1,
    id: "test.consumer",
    name: "Consumer",
    version: "1",
    main: "test.js",
    declarations: {},
    permissions: ["yomni.models.read", "yomni.models.write", "yomni.models.generate"],
    consumes: {
      catalog: {
        contract: "yomni.models.local-embeddings.catalog",
        apiVersion: 1,
        autoBind: true,
      },
      operations: {
        contract: "yomni.models.local-embeddings.operations",
        apiVersion: 1,
        autoBind: true,
      },
      inference: {
        contract: "yomni.models.local-embeddings.inference",
        apiVersion: 1,
        autoBind: true,
      },
    },
  };
  runtime.add({
    manifest: consumer,
    load: async () => ({
      activate: async (host) => {
        handles = host.services!;
      },
    }),
  });
  await runtime.reconcile(enabled);
  expect(
    runtime
      .list()
      .filter((row) => enabled.has(row.manifest.id))
      .map((row) => [row.manifest.id, row.state, row.error]),
  ).toEqual(
    expect.arrayContaining([
      [localId, "active", undefined],
      [consumer.id, "active", undefined],
    ]),
  );
  const client = () => new LocalEmbeddingsClient(handles);
  return { root, runtime, enabled, client, processes };
}
const model = "BAAI/bge-base-en-v1.5";
describe("local embedding plugin through public runtime and plugin tasks", () => {
  it("installs in one owner-bound project-free task, persists data, serves vectors and awaits worker exit on disable", async () => {
    const f = await fixture();
    const changed = f.runtime.services
      .hostHandle(
        { provider: localId, service: "yomni.local-embeddings.catalog" },
        { contract: "yomni.models.local-embeddings.catalog", apiVersion: 1 },
      )
      .subscribe("changed");
    const first = changed.next();
    await Promise.all([f.client().install(model), f.client().install(model)]);
    expect((await first).done).toBe(false);
    expect(f.runtime.tasks.list()).toMatchObject([
      {
        owner: localId,
        scope: "plugin",
        binding: {},
        status: "succeeded",
      },
    ]);
    expect(await f.processes.started()).toHaveLength(1);
    expect(await f.client().embed(model, ["one", "two"])).toEqual([
      [0.1, 0.2],
      [0.1, 0.2],
    ]);
    const path = join(f.root, localId, "embeddings", "installed.json");
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual([model]);
    await changed.return!();
    f.enabled.delete(localId);
    await f.runtime.reconcile(f.enabled);
    expect((await f.processes.started()).every(f.processes.exited)).toBe(true);
    f.enabled.add(localId);
    await f.runtime.reconcile(f.enabled);
    expect(
      (await f.client().list()).find((row) => row.id === model),
    ).toMatchObject({ installed: true, enabled: true });
    expect(await f.processes.started()).toHaveLength(1);
    await f.client().setEnabled(model, false);
    await expect(f.client().embed(model, ["one"])).rejects.toThrow(
      "Download and enable",
    );
  });
  it("task cancellation stops an initializing process and allows a clean retry", async () => {
    const f = await fixture();
    await f.processes.stall(true);
    const installing = f
      .client()
      .install(model)
      .catch((error) => error);
    await vi.waitFor(async () =>
      expect(await f.processes.started()).toHaveLength(1),
    );
    const task = f.runtime.tasks.list()[0]!;
    expect(task.scope).toBe("plugin");
    f.runtime.tasks.cancel(task.id);
    expect(await installing).toBeInstanceOf(Error);
    expect(f.processes.exited((await f.processes.started())[0]!)).toBe(true);
    expect(
      (await f.client().list()).find((row) => row.id === model),
    ).toMatchObject({ installed: false, installing: false });
    await f.processes.stall(false);
    await f.client().install(model);
    expect(
      (await f.client().list()).find((row) => row.id === model)?.installed,
    ).toBe(true);
  });
  it("provider shutdown cancels a live install and closes its real process before reconciliation completes", async () => {
    const f = await fixture();
    await f.processes.stall(true);
    const installing = f
      .client()
      .install(model)
      .catch((error) => error);
    await vi.waitFor(async () =>
      expect(await f.processes.started()).toHaveLength(1),
    );
    f.enabled.delete(localId);
    await f.runtime.reconcile(f.enabled);
    expect(await installing).toBeInstanceOf(Error);
    expect(f.processes.exited((await f.processes.started())[0]!)).toBe(true);
    await expect(
      readFile(join(f.root, localId, "embeddings", "installed.json"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
});

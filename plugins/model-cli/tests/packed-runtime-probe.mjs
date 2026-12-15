import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [mode, archive] = process.argv.slice(2);
if (mode === "--worker") {
  const root = resolve(archive);
  const module = await import(
    pathToFileURL(join(root, "package/dist/index.cjs")).href
  );
  const activate = module.activate ?? module.default?.activate;
  const controller = new AbortController();
  const jobs = [];
  const publications = [];
  const result = await activate({
    pluginId: "yomni.model-cli",
    resourcePath: join(root, "package"),
    catalog: { list: () => [], async *changes() {} },
    grantedPermissions: new Set(),
    storagePath: join(root, "state"),
    signal: controller.signal,
    lifetime: {
      defer: (callback) => jobs.push(callback),
      finalize: () => () => {},
    },
    services: {
      registry: { call: async (_method, value) => publications.push(value) },
    },
  });
  const context = {
    caller: "example.pack-consumer",
    callerAuthority: {
      pluginId: "example.pack-consumer",
      manifest: { id: "example.pack-consumer" },
      grantedPermissions: ["yomni.process.spawn", "yomni.models.generate"],
      signal: controller.signal,
      available: () => !controller.signal.aborted,
    },
    signal: controller.signal,
    ownerSignal: controller.signal,
    depth: 1,
    projectId: "project",
    sessionId: randomUUID(),
  };
  const connection = await result.services[
    "yomni.model-cli.operations"
  ].methods.save.call(
    {
      name: "Packed CLI",
      adapterId: "codex",
      executable: join(root, "complete.cjs"),
      authentication: "isolated-cli",
      enabled: true,
      models: ["fixture"],
    },
    context,
  );
  const info = await result.services[
    "yomni.model-cli.operations"
  ].methods.inspect.call({ id: connection.id }, context);
  assert.equal(info.account.label, "fixture@example.test");
  const events = [];
  for await (const event of result.services[
    "yomni.model-cli.runtime"
  ].methods.run.stream(
    {
      profileId: connection.id,
      selection: {
        profileId: connection.id,
        model: "fixture",
        reasoningEffort: "none",
      },
      request: {
        projectId: context.projectId,
        sessionId: context.sessionId,
        runId: randomUUID(),
        workspacePath: root,
        messages: [
          {
            id: randomUUID(),
            role: "user",
            content: "Hello",
            createdAt: new Date().toISOString(),
          },
        ],
        tools: [],
      },
    },
    context,
  ))
    events.push(event);
  assert(
    events.some(
      (event) => event.type === "text-delta" && event.text === "native answer",
    ),
  );
  assert.equal(events.at(-1)?.type, "completed");
  const dir = join(root, ".cline", "data", "sessions", "packed");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "packed.json"), JSON.stringify({
    session_id: "packed", workspace_root: root, prompt: "summary",
  }));
  await writeFile(join(dir, "packed.messages.json"), JSON.stringify({
    messages: [{ role: "user", content: "first" }, { role: "assistant", content: "from companion" }],
  }));
  const history = await result.services["yomni.model-cli.session-history"].methods.list.call({}, context);
  const entry = history.find(row => row.agent === "cline");
  assert.equal(entry?.preview, "from companion");
  assert.equal(entry.messageCount, 2);
  assert(
    publications
      .findLast((entry) => entry.id === "connections" && entry.kind === "cli")
      .profiles.some((profile) => profile.id === connection.id),
  );
  controller.abort();
  for (const close of jobs.reverse()) await close();
  console.log(
    JSON.stringify({
      runtime: process.versions.electron ? "electron" : "node",
      activation: true,
      protocol: "codex-app-server",
      outsideRepository: root,
      events: events.length,
      historyMessages: entry.messageCount,
    }),
  );
} else {
  if (!mode) throw new Error("Expected the npm archive path");
  const source = await realpath(resolve(mode));
  const root = await mkdtemp(join(tmpdir(), "yomni-cli-packed-"));
  try {
    execFileSync("tar", ["-xf", source, "-C", root], { windowsHide: true });
    await copyFile(fileURLToPath(import.meta.url), join(root, "probe.mjs"));
    await copyFile(
      fileURLToPath(new URL("./fixtures/mock-codex.cjs", import.meta.url)),
      join(root, "complete.cjs"),
    );
    const require = createRequire(import.meta.url);
    const runtime =
      archive === "--electron" ? require("electron") : process.execPath;
    execFileSync(runtime, [join(root, "probe.mjs"), "--worker", root], {
      cwd: root,
      windowsHide: true,
      stdio: "inherit",
      env: {
        PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec,
        PATHEXT: process.env.PATHEXT, TEMP: root, TMP: root, TMPDIR: root,
        HOME: root, USERPROFILE: root, LOCALAPPDATA: root, APPDATA: root,
        YOMNI_AGENT_HISTORY_HOME: root, ELECTRON_RUN_AS_NODE: "1", NODE_PATH: "",
      },
    });
    console.log(
      JSON.stringify({
        archive: source,
        sha256: createHash("sha256")
          .update(await readFile(source))
          .digest("hex"),
      }),
    );
  } finally {
    const target = resolve(root),
      child = relative(resolve(tmpdir()), target);
    if (
      !child ||
      child.startsWith("..") ||
      isAbsolute(child) ||
      dirname(target) !== resolve(tmpdir())
    )
      throw new Error("Unsafe packed probe cleanup");
    await rm(target, { recursive: true, force: true });
  }
}

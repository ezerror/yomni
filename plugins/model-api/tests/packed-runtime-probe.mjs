import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  mkdir,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const [mode, target, accountArchive] = process.argv.slice(2);
if (mode === "--worker") {
  const root = resolve(target);
  const receipt = JSON.parse(
    await readFile(join(root, "receipt.json"), "utf8"),
  );
  const pluginRoot = await realpath(
    join(root, "node_modules", receipt.packageName),
  );
  const dependency = await realpath(
    join(dirname(dirname(pluginRoot)), "@earendil-works/pi-ai"),
  );
  assert(
    !relative(root, dependency).startsWith(".."),
    "pi-ai must resolve inside the extracted installation",
  );
  const module = await import(
    pathToFileURL(join(pluginRoot, "dist/index.cjs")).href
  );
  const activate = module.activate ?? module.default?.activate;
  const controller = new AbortController();
  const cleanups = [];
  const host = {
    pluginId: "yomni.model-api",
    storagePath: join(root, "data"),
    signal: controller.signal,
    lifetime: { defer: (fn) => cleanups.push(fn), finalize: () => () => {} },
    services: { registry: { call: async () => {} } },
  };
  const contributions = await activate(host);
  const inference =
    contributions.services["yomni.model-api.inference"].methods.generate;
  const attempts = [];
  globalThis.fetch = async (url) => {
    attempts.push(String(url));
    const anthropic = String(url).endsWith("/messages");
    return new Response(
      anthropic
        ? 'event: message_start\ndata: {"type":"message_start","message":{"id":"m","type":"message","role":"assistant","model":"fixture","content":[],"usage":{"input_tokens":2,"output_tokens":0}}}\n\nevent: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\nevent: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"anthropic"}}\n\nevent: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\nevent: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n'
        : 'data: {"choices":[{"delta":{"content":"openai"},"finish_reason":null}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  for (const protocol of ["openai-chat", "anthropic-messages"]) {
    const profile = {
      id: protocol,
      protocol,
      name: protocol,
      enabled: true,
      hasApiKey: true,
      baseUrl: "https://fixture.invalid/v1",
      models: ["fixture"],
      defaultModel: "fixture",
      updatedAt: "2026-11-01T00:00:00Z",
      modelBudgets: {
        fixture: { contextWindowTokens: 100000, maxOutputTokens: 1000 },
      },
    };
    host.services.selection = {
      call: async () => ({
        profile,
        provider: {
          owner: host.pluginId,
          id: "api",
          service: {
            id: "yomni.model-api.inference",
            contract: "yomni.models.inference",
            apiVersion: 1,
          },
        },
      }),
    };
    host.services.credentials = {
      call: async () => ({ profile, apiKey: "probe-secret" }),
    };
    const output = [];
    for await (const event of inference.stream(
      {
        profileId: protocol,
        model: "fixture",
        reasoningEffort: "none",
        messages: [{ id: "u", role: "user", content: "Hello", createdAt: "" }],
        tools: [],
      },
      { caller: "probe", signal: controller.signal, depth: 0 },
    ))
      output.push(event);
    assert.equal(output.at(-1)?.type, "completed", JSON.stringify(output));
    assert(
      output.some(
        (event) =>
          event.type === "text-delta" &&
          event.text === (protocol === "openai-chat" ? "openai" : "anthropic"),
      ),
    );
  }
  controller.abort();
  for (const cleanup of cleanups.reverse()) await cleanup();
  console.log(
    JSON.stringify({
      runtime: process.versions.electron ? "electron" : "node",
      pi: JSON.parse(await readFile(join(dependency, "package.json"), "utf8"))
        .version,
      activation: true,
      protocols: attempts,
      outsideRepository: root,
    }),
  );
  if (accountArchive) {
    const accountRoot = join(root, "account-probe");
    // npm package extraction reuses only the already verified local production dependency tree.
    execFileSync("tar", ["-xf", resolve(accountArchive), "-C", root], {
      windowsHide: true,
    });
    await mkdir(join(root, "node_modules/@earendil-works"), {
      recursive: true,
    });
    await symlink(
      dependency,
      join(root, "node_modules/@earendil-works/pi-ai"),
      "junction",
    );
    const accountModule = await import(
      pathToFileURL(join(root, "package/dist/index.cjs")).href
    );
    const account = accountModule.default ?? accountModule;
    const stop = new AbortController();
    const jobs = [];
    const contribution = await account.activate({
      ...host,
      pluginId: "yomni.model-accounts",
      storagePath: accountRoot,
      signal: stop.signal,
      lifetime: { defer: (fn) => jobs.push(fn), finalize: () => () => {} },
      services: { registry: { call: async () => {} } },
    });
    const vendors = await contribution.services[
      "yomni.model-accounts.catalog"
    ].methods.list.call({}, { signal: stop.signal, caller: "probe", depth: 0 });
    assert(
      vendors.length > 0,
      "The real pi-ai OAuth registry must load in the CJS account plugin",
    );
    stop.abort();
    for (const job of jobs.reverse()) await job();
    console.log(
      JSON.stringify({
        accountsActivation: true,
        oauthProviders: vendors.map((vendor) => vendor.id),
      }),
    );
  }
} else if (mode === "--archive" && target) {
  const root = await mkdtemp(join(tmpdir(), "yomni-api-packed-"));
  try {
    execFileSync("tar", ["-xf", resolve(target), "-C", root], {
      windowsHide: true,
    });
    const receipt = JSON.parse(
      await readFile(join(root, "receipt.json"), "utf8"),
    );
    assert.deepEqual(receipt.blockedScripts, []);
    // Use the host's normal receipt-link restoration, bundled only as test setup.
    const { build } = await import("esbuild");
    const setup = join(root, "installation-layout.mjs");
    await build({
      entryPoints: [
        fileURLToPath(
          new URL(
            "../../../apps/desktop/src/main/plugins/packages/installation-layout.ts",
            import.meta.url,
          ),
        ),
      ],
      outfile: setup,
      bundle: true,
      platform: "node",
      format: "esm",
      logLevel: "error",
    });
    const { restoreInstallationLinks } = await import(
      pathToFileURL(setup).href
    );
    await restoreInstallationLinks(root, receipt.links);
    execFileSync(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        "--worker",
        root,
        ...(accountArchive ? [resolve(accountArchive)] : []),
      ],
      {
        cwd: root,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: "inherit",
        windowsHide: true,
      },
    );
  } finally {
    const checked = relative(tmpdir(), root);
    assert(checked && !checked.startsWith("..") && !isAbsolute(checked));
    await rm(root, { recursive: true, force: true });
  }
} else
  throw new Error(
    "Usage: node packed-runtime-probe.mjs --archive <offline.yomni.tgz> [accounts.npm.tgz]",
  );

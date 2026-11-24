import {
  toolProviderFixture,
  readPluginManifest,
} from "../../../tools/test-fixtures/tool-provider-client.mjs";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
let activation;
export async function pluginFixture(options = {}) {
  if (!activation) {
    const bundle = await build({
      entryPoints: ["src/index.ts"],
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
    });
    activation = (
      await import(
        "data:text/javascript;base64," +
          Buffer.from(bundle.outputFiles[0].contents).toString("base64")
      )
    ).activate;
  }
  const root =
    options.root ?? (await mkdtemp(join(tmpdir(), "knowledge-filesystem-")));
  const host = {
    storagePath: root,
    signal: new AbortController().signal,
    invalidateUi() {},
    ...options.host,
  };
  const provider = await toolProviderFixture(
    activation,
    host,
    await readPluginManifest(new URL("..", import.meta.url)),
  );
  const plugin = provider.contributions,
    ui = plugin.renderers[0];
  const context = (projectId = "project-a", sessionId = "") => ({
    projectId,
    sessionId,
    runId: "test-run",
    signal: new AbortController().signal,
  });
  const act = async (id, value, projectId = "project-a") => {
    await ui.act(
      {
        id,
        ...(value === undefined
          ? {}
          : {
              value: typeof value === "string" ? value : JSON.stringify(value),
            }),
      },
      context(projectId),
    );
    return (await ui.render({}, context(projectId))).data;
  };
  const state = async (projectId = "project-a") =>
    (await ui.render({}, context(projectId))).data;
  return {
    root,
    host,
    plugin,
    provider,
    ui,
    context,
    act,
    state,
    restart: () => pluginFixture({ root, host: options.host }),
    close: async () => {
      await provider.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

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
  const host = { storagePath: root, invalidateUi() {}, ...options.host };
  const plugin = await activation(host),
    ui = plugin.ui[0];
  const context = (projectId = "project-a", sessionId = "") => ({
    projectId,
    sessionId,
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
    ui,
    context,
    act,
    state,
    restart: () => pluginFixture({ root, host: options.host }),
    close: () => rm(root, { recursive: true, force: true }),
  };
}

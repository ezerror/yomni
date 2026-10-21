import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { gzipSync } from "node:zlib";
import { ToolRegistry } from "@modera/agent-host";
import type { PluginManifest, PluginMarketEntry } from "@modera/contracts";
import { PluginService } from "../apps/desktop/src/main/plugins/plugin-service";
import { PluginMarket } from "../apps/desktop/src/main/plugins/plugin-market";
import { resolveInstallPlan } from "../apps/desktop/src/main/plugins/plugin-install-plan";
import { digest } from "../apps/desktop/src/main/plugins/plugin-package";
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanup.splice(0).reverse()) await fn();
});
const compatibility = {
  minHostVersion: "0.1.0",
  maxHostVersion: "999999.0.0",
  platforms: ["any"],
};
function pack(name: string, extra: Partial<PluginManifest> = {}) {
  const manifest: PluginManifest = {
    declarations: {},
    apiVersion: 1,
    id: `modera.${name}`,
    name,
    version: "1.0.0",
    main: "dist/index.cjs",
    permissions: [],
    ...extra,
  };
  const repository = `modera-ai/plugin-${name}`;
  const files = {
    "plugin.json": Buffer.from(JSON.stringify(manifest)).toString("base64"),
    "dist/index.cjs": Buffer.from(
      `exports.activate=async()=>{const services=${JSON.stringify(manifest.provides ?? {})}; for(const value of Object.values(services)) value.methods={ping:{call:async()=>true}};return {services};};`,
    ).toString("base64"),
  };
  const bytes = gzipSync(JSON.stringify({ format: 1, compatibility, files }));
  const entry: PluginMarketEntry = {
    manifest,
    repository,
    tag: `v${manifest.version}`,
    url: `https://github.com/${repository}/releases/download/v${manifest.version}/plugin.moderax`,
    assetApiUrl: `https://api.github.com/repos/${repository}/releases/assets/2`,
    sha256: digest(bytes),
    bytes: bytes.length,
    notes: "",
    ...compatibility,
  };
  return { manifest, entry, bytes };
}
const role = pack("subagents", {
  permissions: ["pal.storage.read"],
  provides: {
    "modera.subagents.roles": { contract: "modera.agent-roles", apiVersion: 1 },
  },
});
const interaction = pack("interaction");
const board = pack("dependency-root", {
  dependencies: [
    { id: role.manifest.id, version: "1.0.0" },
    { id: interaction.manifest.id, version: "1.0.0" },
  ],
  consumes: { roles: { contract: "modera.agent-roles", apiVersion: 1 } },
});
async function setup(
  packs = [board, role, interaction],
  remoteProject = false,
) {
  const root = await mkdtemp(join(tmpdir(), "modera-dependencies-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project");
  await mkdir(project);
  const published = new Map(
    packs.map((item) => [item.entry.repository!, item]),
  );
  const history = new Map(
    packs.map((item) => [item.entry.repository! + "/" + item.entry.tag!, item]),
  );
  const selected = new Map<string, ReturnType<typeof pack>>();
  let corrupt: string | undefined;
  let withdrawn: string | undefined;
  const request = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    if (url.pathname === "/search/repositories")
      return Response.json({ items: [] });
    const match = url.pathname.match(
      /^\/repos\/(modera-ai\/plugin-[^/]+)\/releases\/(latest|tags\/v[^/]+|assets\/[12])$/,
    );
    if (!match) return new Response("unknown", { status: 404 });
    const repo = match[1]!;
    const current = published.get(repo);
    const route = match[2]!;
    const value = route.startsWith("tags/")
      ? current?.entry.tag === route.slice(5)
        ? current
        : history.get(repo + "/" + route.slice(5))
      : route === "latest"
        ? current
        : (selected.get(repo) ?? current);
    if (route === "latest" || route.startsWith("tags/")) {
      if (value) selected.set(repo, value);
    }
    if (!value || withdrawn === repo)
      return new Response("withdrawn", { status: 410 });
    if (match[2] === "latest" || match[2]!.startsWith("tags/"))
      return Response.json({
        tag_name: value.entry.tag,
        draft: false,
        prerelease: false,
        assets: [
          {
            name: "plugin-release.json",
            size: 5000,
            url: `https://api.github.com/repos/${repo}/releases/assets/1`,
            browser_download_url: `https://github.com/${repo}/releases/download/${value.entry.tag}/plugin-release.json`,
          },
          {
            name: "plugin.moderax",
            size: value.bytes.length,
            url: value.entry.assetApiUrl,
            browser_download_url: value.entry.url,
          },
        ],
      });
    if (match[2] === "assets/1")
      return Response.json({
        format: 1,
        repository: repo,
        tag: value.entry.tag,
        entries: [
          {
            manifest: value.manifest,
            url: value.entry.url,
            sha256: value.entry.sha256,
            bytes: value.entry.bytes,
            notes: "",
            ...compatibility,
          },
        ],
      });
    return new Response(
      new Uint8Array(corrupt === repo ? Buffer.from("corrupt") : value.bytes),
    );
  }) as typeof fetch;
  const service = new PluginService(
    join(root, "plugins.json"),
    join(root, "storage"),
    new ToolRegistry(),
    [],
    {
      projects: () => [
        {
          id: "p",
          path: remoteProject ? "ssh://offline/opt/project" : project,
        },
      ],
      configurationWorkspace: async () => project,
    },
  );
  await writeFile(
    join(root, "config.yml"),
    JSON.stringify({
      version: 1,
      profiles: {
        default: {
          services: {
            [board.manifest.id]: {
              roles: {
                provider: role.manifest.id,
                service: "modera.subagents.roles",
              },
            },
          },
        },
      },
    }),
  );
  await service.initialize();
  cleanup.push(() => service.close());
  const market = new PluginMarket(
    join(root, "market"),
    service,
    "0.1.0",
    false,
    undefined,
    request,
    0,
  );
  await market.initialize();
  await market.configure({
    mode: "github",
    repositories: packs.map((item) => item.entry.repository!),
    autoUpdate: false,
  });
  await market.snapshot(true);
  const select = async (id = board.manifest.id) => {
    const entry = (await market.snapshot()).entries.find(
      (item) => item.manifest.id === id,
    )!;
    return market.planInstall(id, entry.sha256);
  };
  return {
    root,
    project,
    service,
    market,
    select,
    published,
    history,
    request,
    corrupt: (repo: string) => {
      corrupt = repo;
    },
    withdraw: (repo: string) => {
      withdrawn = repo;
    },
  };
}
it("installs packages and edits project settings without accessing an offline SSH workspace", async () => {
  const f = await setup(undefined, true);
  await f.market.confirmInstall((await f.select()).token);
  await f.service.setEnabled(board.manifest.id, "p", true);
  expect(
    f.service
      .list("p")
      .plugins.find((item) => item.manifest.id === board.manifest.id)
      ?.effectiveEnabled,
  ).toBe(true);
  expect(await readFile(await f.service.config.target("p"), "utf8")).toContain(
    board.manifest.id,
  );
  await f.service.uninstall(board.manifest.id);
});
it("resolves transitive shared dependencies once, skips optional dependencies and validates service APIs", () => {
  const shared = pack("shared");
  const dependency = { id: shared.manifest.id, version: "1.0.0" };
  const a = pack("a", { dependencies: [dependency] }),
    b = pack("b", { dependencies: [dependency] });
  const root = pack("root", {
    dependencies: [
      { id: a.manifest.id, version: "1.0.0" },
      { id: b.manifest.id, version: "1.0.0" },
      { id: "modera.optional", version: "1.0.0", optional: true },
    ],
  });
  expect(
    resolveInstallPlan(
      root.entry,
      [root, a, b, shared].map((item) => item.entry),
      [],
      () => true,
    ).map((item) => item.manifest.id),
  ).toEqual([
    shared.manifest.id,
    a.manifest.id,
    b.manifest.id,
    root.manifest.id,
  ]);
  const bad = pack("subagents", {
    provides: {
      "modera.subagents.roles": {
        contract: "modera.agent-roles",
        apiVersion: 2,
      },
    },
  });
  expect(() =>
    resolveInstallPlan(
      board.entry,
      [board.entry, bad.entry, interaction.entry],
      [],
      () => true,
      [
        {
          [board.manifest.id]: {
            roles: {
              provider: role.manifest.id,
              service: "modera.subagents.roles",
            },
          },
        },
      ],
    ),
  ).toThrow("Service interface incompatible");
});
it("rejects missing, cyclic, conflicting and host-incompatible dependencies", () => {
  expect(() =>
    resolveInstallPlan(board.entry, [board.entry], [], () => true),
  ).toThrow("Dependency unavailable");
  const a = pack("a", { dependencies: [{ id: "modera.b", version: "1.0.0" }] }),
    b = pack("b", { dependencies: [{ id: "modera.a", version: "1.0.0" }] });
  expect(() =>
    resolveInstallPlan(a.entry, [a.entry, b.entry], [], () => true),
  ).toThrow("Circular dependency");
  const conflict = pack("interaction", {
    dependencies: [{ id: role.manifest.id, version: "2.0.0" }],
  });
  expect(() =>
    resolveInstallPlan(
      board.entry,
      [board.entry, role.entry, conflict.entry],
      [],
      () => true,
    ),
  ).toThrow("version conflict");
  const unsupported = pack("subagents", {
    requiresHost: { "extension.future": 1 },
  });
  expect(() =>
    resolveInstallPlan(
      board.entry,
      [board.entry, unsupported.entry, interaction.entry],
      [],
      () => true,
    ),
  ).toThrow("Dependency unavailable");
});
it("reviews the full set, grants it once, enables dependencies and blocks uninstall even for disabled consumers", async () => {
  const f = await setup();
  const plan = await f.select();
  expect(plan.items.map((item) => item.manifest.id)).toEqual([
    role.manifest.id,
    interaction.manifest.id,
    board.manifest.id,
  ]);
  expect(plan.items[0]?.permissions).toEqual(["pal.storage.read"]);
  expect(f.service.list("p").plugins).toHaveLength(0);
  await f.market.confirmInstall(plan.token);
  expect(
    (await f.market.snapshot()).installations?.map((item) => item.phase),
  ).toEqual(["completed", "completed", "completed"]);
  expect(
    f.service
      .list("p")
      .plugins.every((item) => item.granted && item.state === "inactive"),
  ).toBe(true);
  await f.service.setEnabled(board.manifest.id, "p", true);
  expect(
    f.service.list("p").plugins.map((item) => ({
      id: item.manifest.id,
      state: item.state,
      error: item.error,
      issues: item.issues,
    })),
  ).toEqual(
    [role, interaction, board].map((item) => ({
      id: item.manifest.id,
      state: "active",
      error: undefined,
      issues: [],
    })),
  );
  await f.service.setEnabled(board.manifest.id, "p", false);
  await expect(f.service.uninstall(role.manifest.id)).rejects.toThrow(
    "required by",
  );
  expect(
    f.service
      .list("p")
      .plugins.find((item) => item.manifest.id === role.manifest.id)
      ?.dependents,
  ).toEqual([{ id: board.manifest.id, name: board.manifest.name }]);
  await f.service.uninstall(board.manifest.id);
  await f.service.uninstall(role.manifest.id);
  expect(f.service.list("p").plugins.map((item) => item.manifest.id)).toEqual([
    interaction.manifest.id,
  ]);
});
it("reuses compatible installed dependencies without downloading or reapproving them", async () => {
  const f = await setup();
  const dep = await f.select(role.manifest.id);
  await f.market.confirmInstall(dep.token);
  f.withdraw(role.entry.repository!);
  const plan = await f.select();
  expect(plan.items[0]?.action).toBe("reuse");
  expect(plan.items[0]?.reviewRequired).toBe(false);
  await f.market.confirmInstall(plan.token);
  expect(f.service.list("p").plugins).toHaveLength(3);
});
it("does not install any plugin when a later package download fails validation", async () => {
  const f = await setup();
  const plan = await f.select();
  f.corrupt(board.entry.repository!);
  await expect(f.market.confirmInstall(plan.token)).rejects.toThrow("checksum");
  expect(
    (await f.market.snapshot()).installations?.every(
      (item) => item.phase === "failed" && item.error?.includes("checksum"),
    ),
  ).toBe(true);
  expect(f.service.list("p").plugins).toHaveLength(0);
  expect(
    await readFile(join(f.root, "plugins.json"), "utf8").catch(() => "absent"),
  ).toBe("absent");
});
it("rolls back earlier packages and approvals on application failure, preserving original settings and grant", async () => {
  const original = pack("dependency-root", {
    config: {
      greeting: { type: "string", title: "Greeting", default: "hello" },
    },
  });
  const f = await setup([original, role, interaction]);
  await f.market.confirmInstall((await f.select()).token);
  await f.service.updateConfig({
    id: original.manifest.id,
    projectId: null,
    revision: f.service.config.read(original.manifest.id, null).revision,
    overrides: { greeting: "kept" },
  });
  const before = await readFile(join(f.root, "plugins.json"), "utf8");
  const changed = pack("dependency-root", {
    version: "2.0.0",
    config: { greeting: { type: "boolean", title: "Greeting", default: true } },
    dependencies: board.manifest.dependencies!,
    consumes: board.manifest.consumes!,
  });
  f.published.set(changed.entry.repository!, changed);
  await f.market.snapshot(true);
  await expect(
    f.market.confirmInstall((await f.select()).token),
  ).rejects.toThrow("migration");
  expect(await readFile(join(f.root, "plugins.json"), "utf8")).toBe(before);
  const list = f.service.list("p").plugins;
  expect(list).toHaveLength(1);
  expect(list[0]?.manifest.version).toBe("1.0.0");
  expect(list[0]?.granted).toBe(true);
  expect(f.service.config.read(original.manifest.id, null).values).toEqual({
    greeting: "kept",
  });
});
it("rejects stale plans and withdrawn releases before applying any package", async () => {
  const f = await setup();
  const plan = await f.select();
  await f.market.confirmInstall((await f.select(role.manifest.id)).token);
  await expect(f.market.confirmInstall(plan.token)).rejects.toThrow("changed");
  const next = await f.select();
  f.withdraw(board.entry.repository!);
  await expect(f.market.confirmInstall(next.token)).rejects.toThrow();
  expect(f.service.list("p").plugins).toHaveLength(1);
});
it("rejects a provider update that would break an installed consumer", async () => {
  const f = await setup();
  await f.market.confirmInstall((await f.select()).token);
  const next = pack("subagents", {
    version: "2.0.0",
    provides: role.manifest.provides!,
  });
  f.published.set(next.entry.repository!, next);
  await f.market.snapshot(true);
  await expect(f.select(role.manifest.id)).rejects.toThrow("would break");
});
it("stages the entire group when an update is active and applies it with permissions at startup", async () => {
  const old = pack("dependency-root");
  const f = await setup([old, role, interaction]);
  await f.market.confirmInstall((await f.select()).token);
  await f.service.setEnabled(old.manifest.id, null, true);
  const next = pack("dependency-root", {
    version: "2.0.0",
    dependencies: board.manifest.dependencies!,
    consumes: board.manifest.consumes!,
  });
  f.published.set(next.entry.repository!, next);
  await f.market.snapshot(true);
  const plan = await f.select();
  expect(plan.restartRequired).toBe(true);
  await f.market.confirmInstall(plan.token);
  expect(f.service.list("p").plugins).toHaveLength(1);
  await expect(
    f.market.confirmInstall((await f.select()).token),
  ).rejects.toThrow("overlaps");
  await f.market.cancelPending();
  expect((await f.market.snapshot()).pendingUpdates).toEqual([]);
  await f.market.confirmInstall((await f.select()).token);
  await f.service.close();
  const reboot = new PluginService(
    join(f.root, "plugins.json"),
    join(f.root, "storage"),
    new ToolRegistry(),
    [],
    { projects: () => [{ id: "p", path: f.project }] },
  );
  const market = new PluginMarket(
    join(f.root, "market"),
    reboot,
    "0.1.0",
    false,
    undefined,
    f.request,
    0,
  );
  await market.initialize();
  await reboot.initialize(() => market.applyPending());
  cleanup.push(() => reboot.close());
  expect(reboot.list("p").plugins).toHaveLength(3);
  expect(
    reboot
      .list("p")
      .plugins.find((item) => item.manifest.id === old.manifest.id)?.manifest
      .version,
  ).toBe("2.0.0");
  expect(
    reboot
      .list("p")
      .plugins.every((item) => item.granted && item.state === "active"),
  ).toBe(true);
  expect((await market.snapshot()).pendingUpdates).toEqual([]);
});

it.each(["tamper", "withdraw"])(
  "retains the complete pending group and original running version after %s at startup",
  async (failure) => {
    const old = pack("dependency-root");
    const f = await setup([old, role, interaction]);
    await f.market.confirmInstall((await f.select()).token);
    await f.service.setEnabled(old.manifest.id, null, true);
    const next = pack("dependency-root", {
      version: "2.0.0",
      dependencies: board.manifest.dependencies!,
      consumes: board.manifest.consumes!,
    });
    f.published.set(next.entry.repository!, next);
    await f.market.snapshot(true);
    await f.market.confirmInstall((await f.select()).token);
    if (failure === "withdraw") f.withdraw(next.entry.repository!);
    else {
      const pending = JSON.parse(
        await readFile(join(f.root, "market/pending.json"), "utf8"),
      );
      await writeFile(join(pending[0].folder, "dist/index.cjs"), "tampered");
    }
    await f.service.close();
    const reboot = new PluginService(
      join(f.root, "plugins.json"),
      join(f.root, "storage"),
      new ToolRegistry(),
      [],
      { projects: () => [{ id: "p", path: f.project }] },
    );
    const market = new PluginMarket(
      join(f.root, "market"),
      reboot,
      "0.1.0",
      false,
      undefined,
      f.request,
      0,
    );
    await market.initialize();
    await reboot.initialize(() => market.applyPending());
    cleanup.push(() => reboot.close());
    const list = reboot.list("p").plugins;
    expect(list).toHaveLength(1);
    expect(list[0]?.manifest.version).toBe("1.0.0");
    expect(list[0]?.state).toBe("active");
    expect((await market.snapshot()).pendingUpdates).toHaveLength(3);
  },
);
it("does not apply an installation plan after the market authority changes", async () => {
  const f = await setup();
  const plan = await f.select();
  await f.market.configure({
    mode: "github",
    repositories: ["other/plugin-market"],
    autoUpdate: false,
  });
  await expect(f.market.confirmInstall(plan.token)).rejects.toThrow(
    "expired or installed plugins changed",
  );
  expect(f.service.list("p").plugins).toHaveLength(0);
});

it("cannot silently reuse a same-manifest directory import as an official market package", () => {
  expect(() =>
    resolveInstallPlan(
      interaction.entry,
      [interaction.entry],
      [
        {
          manifest: interaction.manifest,
          bundled: false,
          active: false,
          granted: false,
        },
      ],
      () => true,
    ),
  ).toThrow("Directory import cannot be replaced");
});

it("downloads a required older GitHub release instead of forcing latest on the dependency", async () => {
  const newer = pack("subagents", {
    version: "2.0.0",
    provides: role.manifest.provides!,
  });
  const f = await setup([board, newer, interaction]);
  f.history.set(role.entry.repository! + "/" + role.entry.tag!, role);
  const plan = await f.select();
  expect(
    plan.items.find((item) => item.manifest.id === role.manifest.id)?.manifest
      .version,
  ).toBe("1.0.0");
  await f.market.confirmInstall(plan.token);
  expect(
    f.service
      .list("p")
      .plugins.find((item) => item.manifest.id === role.manifest.id)?.manifest
      .version,
  ).toBe("1.0.0");
});

it("enables package dependencies in an independent conversation workspace", async () => {
  const f = await setup();
  await f.market.confirmInstall((await f.select()).token);
  await f.service.setEnabled(
    board.manifest.id,
    "independent",
    true,
    undefined,
    undefined,
    "session",
  );
  const plugins = f.service.list("independent", "session").plugins;
  for (const id of [
    board.manifest.id,
    role.manifest.id,
    interaction.manifest.id,
  ]) {
    expect(
      plugins.find((item) => item.manifest.id === id)?.effectiveEnabled,
    ).toBe(true);
  }
  const config = await readFile(
    await f.service.config.target("independent", "session"),
    "utf8",
  );
  expect(config).toContain(board.manifest.id);
  expect(config).toContain(role.manifest.id);
});

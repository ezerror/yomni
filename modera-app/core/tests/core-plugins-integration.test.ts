import { expect, test } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { ToolExecutor } from "../packages/agent-host/src/tool-executor";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { AgentPluginRuntime, ToolRegistry } from "@modera/agent-host";
import { builtPlugin } from "./built-plugin";
import { notificationExtension } from "../apps/desktop/src/main/plugins/notification-extension";
import { schedulingExtension } from "../apps/desktop/src/main/plugins/scheduling-extension";

test.each(["allow", "deny", "conflict", "cancel"])(
  "built Git approval: %s",
  async (decision) => {
    const root = await mkdtemp(join(tmpdir(), "modera-git-approval-"));
    const controller = new AbortController();
    const runGit = (args: string[]) =>
      promisify(execFile)("git", args, { cwd: root });
    try {
      await runGit(["init"]);
      await writeFile(join(root, "example.txt"), "original");
      const plugin = await builtPlugin("git");
      const grants = new Set(plugin.source.manifest.permissions);
      const contributions = await plugin.module.activate({
        pluginId: "modera.git",
        storagePath: root,
        grantedPermissions: grants,
        signal: controller.signal,
      });
      const registry = new ToolRegistry();
      for (const tool of contributions!.tools!)
        registry.register("modera.git", tool);
      let approvals = 0;
      const executor = new ToolExecutor(
        registry,
        async (call) => {
          approvals++;
          expect((await runGit(["ls-files"])).stdout).toBe("");
          expect(call.approvalPreview).toMatchObject({
            action: "stage",
            paths: ["example.txt"],
          });
          if (decision === "conflict")
            await writeFile(join(root, "example.txt"), "changed externally");
          if (decision === "cancel") controller.abort();
          return decision !== "deny";
        },
        grants,
      );
      const result = JSON.parse(
        await executor.execute(
          {
            id: "stage",
            name: "git_change",
            input: { action: "stage", paths: ["example.txt"] },
          },
          {
            sessionId: "s",
            runId: "r",
            workspacePath: root,
            signal: controller.signal,
          },
        ),
      );
      expect(approvals).toBe(1);
      const staged = (await runGit(["ls-files"])).stdout.trim();
      if (decision === "allow") {
        expect(result.error).toBeUndefined();
        expect(staged).toBe("example.txt");
      } else {
        expect(result.error).toBeTruthy();
        expect(staged).toBe("");
      }
    } finally {
      controller.abort();
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("built plugins activate via the host and their management panels pass host validation", async () => {
  const root = await mkdtemp(join(tmpdir(), "modera-core-plugins-"));
  const runtime = new AgentPluginRuntime(
    new ToolRegistry(),
    () => true,
    async (id) => {
      const path = join(root, id);
      await mkdir(path);
      return path;
    },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    [
      notificationExtension(
        () => true,
        () => ({
          publish: async () =>
            ({}) as import("@modera/contracts").NotificationRecord,
          update: async () => {},
          onAction: () => () => {},
        }),
      ),
      schedulingExtension(
        () => true,
        () => ({
          options: async () => ({ conversations: [], models: [] }),
          capture: async () => {
            throw new Error("No live run");
          },
          inspect: async () => ({ busy: false, outcome: "unknown" }),
          start: async () => {
            throw new Error("No live run");
          },
        }),
      ),
    ],
  );
  try {
    const names = ["git", "notifications", "database", "scheduler", "lsp"];
    for (const name of names) runtime.add((await builtPlugin(name)).source);
    await runtime.reconcile(new Set(names.map((name) => "modera." + name)));
    expect(
      runtime.list().map((item) => ({
        id: item.manifest.id,
        state: item.state,
        error: item.error,
      })),
    ).toEqual(
      names.map((name) => ({
        id: "modera." + name,
        state: "active",
        error: undefined,
      })),
    );
    const context = {
      projectId: "p",
      sessionId: "s",
      runId: "r",
      workspacePath: root,
      signal: new AbortController().signal,
    };
    for (const name of names.filter((name) =>
      ["git", "database"].includes(name),
    )) {
      const view = await runtime.ui.request(
        { id: `modera.${name}.panel`, sessionId: "s", locale: "zh-CN" },
        context,
      );
      expect(view.title).toBeTruthy();
    }
    const schedulerView = await runtime.ui.request(
      {
        id: "modera.scheduler.workbench",
        sessionId: "s",
        projectId: "p",
        locale: "zh-CN",
      },
      context,
    );
    expect(schedulerView.title).toBeTruthy();
    const db = new Database(join(root, "example.sqlite"));
    db.exec(
      "CREATE TABLE items(name TEXT); INSERT INTO items VALUES ('hello')",
    );
    db.close();
    const request = {
      id: "modera.database.panel",
      sessionId: "s",
      locale: "en",
    };
    const opened = await runtime.ui.request(
      { ...request, action: { id: "open", value: "example.sqlite" } },
      context,
    );
    expect(opened.children.some((node) => node.type === "table")).toBe(true);
    const queried = await runtime.ui.request(
      { ...request, action: { id: "query", value: "SELECT name FROM items" } },
      context,
    );
    expect(
      queried.children.find((node) => node.type === "table"),
    ).toMatchObject({ rows: [["hello"]] });
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);

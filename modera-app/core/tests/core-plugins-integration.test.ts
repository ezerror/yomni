import { expect, test } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { AgentPluginRuntime, ToolRegistry } from "@modera/agent-host";
import { builtPlugin } from "./built-plugin";
import { notificationExtension } from "../apps/desktop/src/main/plugins/notification-extension";
import { schedulingExtension } from "../apps/desktop/src/main/plugins/scheduling-extension";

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
    const names = ["notifications", "database", "scheduler", "lsp"];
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
    for (const name of names.filter((name) => ["database"].includes(name))) {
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

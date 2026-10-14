import { expect, it } from "vitest";
import { MenuSlotRegistry } from "../packages/plugin-host/src/menu-slot-registry";
import { CommandRegistry } from "../packages/plugin-host/src/command-registry";

it("routes a plugin-owned menu to another plugin's command without changing the source workspace", async () => {
  const enabled = new Set(["files", "review"]);
  const commands = new CommandRegistry((owner) => enabled.has(owner));
  commands.register(
    "review",
    [
      {
        id: "review.inspect",
        title: "Inspect",
        surfaceOnly: true,
        requiredPermissions: [],
        inputSchema: {
          type: "object",
          properties: { relativePath: { type: "string" } },
          required: ["relativePath"],
          additionalProperties: false,
        },
        execute() {},
        run: (input, execution) => ({
          input,
          root: execution.context.workspacePath,
        }),
      },
    ],
    new AbortController().signal,
  );
  const slots = new MenuSlotRegistry((owner) => enabled.has(owner), commands);
  const dispose = slots.register(
    "files",
    [
      {
        id: "files.ui.file.menu",
        title: "Files",
        kind: "commandMenu",
        version: 1,
        contextSchema: {
          type: "object",
          properties: { relativePath: { type: "string" } },
          required: ["relativePath"],
          additionalProperties: false,
        },
      },
    ],
    [],
  );
  slots.register(
    "review",
    [],
    [
      {
        id: "review.files.inspect",
        slot: "files.ui.file.menu",
        slotVersion: 1,
        title: "Inspect",
        command: "review.inspect",
      },
      {
        id: "review.files.future",
        slot: "files.ui.file.menu",
        slotVersion: 2,
        title: "Future",
        command: "review.inspect",
      },
    ],
  );
  const input = { relativePath: "readme.md" };
  expect(slots.list("files", "files.ui.file.menu", input, "a")).toEqual([
    { id: "review.files.inspect", owner: "review", title: "Inspect" },
  ]);
  expect(() => slots.list("review", "files.ui.file.menu", input, "a")).toThrow(
    "Menu slot unavailable",
  );
  expect(() =>
    slots.list("files", "files.ui.file.menu", { relativePath: 1 }, "a"),
  ).toThrow("Invalid menu slot context");
  expect(
    await slots.execute(
      "files",
      "files.ui.file.menu",
      "review.files.inspect",
      input,
      {
        projectId: "a",
        sessionId: "s",
        workspacePath: "/a",
        runId: "ui",
        signal: new AbortController().signal,
      },
      { id: "files.panel", sessionId: "s", locale: "en" },
    ),
  ).toEqual({ input, root: "/a" });
  enabled.delete("review");
  expect(slots.list("files", "files.ui.file.menu", input, "a")).toEqual([]);
  dispose();
  expect(() => slots.list("files", "files.ui.file.menu", input, "a")).toThrow(
    "Menu slot unavailable",
  );
});

it("rejects slot and menu identity collisions or commands outside the consumer owner", () => {
  const commands = new CommandRegistry(() => true);
  const slots = new MenuSlotRegistry(() => true, commands);
  const definition = {
    id: "files.menu",
    title: "Files",
    kind: "commandMenu" as const,
    version: 1,
    contextSchema: { type: "object" },
  };
  const dispose = slots.register("files", [definition], []);
  expect(() => slots.register("files", [definition], [])).toThrow();
  expect(() => slots.register("other", [definition], [])).toThrow();
  expect(() =>
    slots.register(
      "review",
      [],
      [
        {
          id: "review.menu",
          title: "Review",
          slot: definition.id,
          slotVersion: 1,
          command: "files.read",
        },
      ],
    ),
  ).toThrow();
  dispose();
});

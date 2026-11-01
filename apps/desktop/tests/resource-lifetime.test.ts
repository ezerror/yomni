import { expect, it, vi } from "vitest";
import { ResourceLifetime } from "@anypal/plugin-host";
import { ExecutionResources } from "../src/main/services/execution-resources";

it("releases only the selected ownership branch, then awaits all remaining cleanup", async () => {
  const root = new ResourceLifetime();
  const first = root.fork(),
    second = root.fork();
  const grandchild = first.fork();
  const cleaned: string[] = [];
  grandchild.defer(async () => {
    cleaned.push("grandchild");
  });
  first.defer(() => {
    cleaned.push("first");
  });
  second.defer(async () => {
    await Promise.resolve();
    cleaned.push("second");
  });
  await first.dispose();
  expect(cleaned).toEqual(["grandchild", "first"]);
  expect(root.signal.aborted).toBe(false);
  expect(second.signal.aborted).toBe(false);
  const pending = root.dispose();
  expect(root.dispose()).toBe(pending);
  expect(second.signal.aborted).toBe(true);
  await pending;
  expect(cleaned).toEqual(["grandchild", "first", "second"]);
  expect(() => root.fork()).toThrow();
});

it("cleans failed branches and siblings even when an async disposer fails", async () => {
  const root = new ResourceLifetime();
  const failed = root.fork(),
    other = root.fork();
  const cleaned = vi.fn();
  failed.defer(async () => {
    throw new Error("cleanup failure");
  });
  failed.defer(cleaned);
  other.defer(cleaned);
  await expect(root.dispose()).rejects.toThrow("Resource cleanup failed");
  expect(cleaned).toHaveBeenCalledTimes(2);
  expect(other.signal.aborted).toBe(true);
});

it("ties an operation to an external signal without revoking its plugin or sibling", async () => {
  const root = new ResourceLifetime();
  const controller = new AbortController();
  const operation = root.fork(controller.signal),
    sibling = root.fork();
  const cleanup = vi.fn();
  operation.defer(cleanup);
  controller.abort(new Error("View closed"));
  await operation.dispose();
  expect(cleanup).toHaveBeenCalledOnce();
  expect(sibling.signal.aborted).toBe(false);
  expect(root.signal.aborted).toBe(false);
  await root.dispose();
});

it("keeps B and application resources alive when A disappears, and revokes an old workspace binding", async () => {
  let roots = [
    { id: "a", path: "/a" },
    { id: "b", path: "/b" },
  ];
  const workspaces = new ExecutionResources(() => roots);
  const a = workspaces.signal({
    projectId: "a",
    workspacePath: "/a",
    sessionId: "a1",
  });
  const b = workspaces.signal({
    projectId: "b",
    workspacePath: "/b",
    sessionId: "b1",
  });
  const app = workspaces.signal({});
  roots = roots.filter((root) => root.id !== "a");
  await workspaces.refresh();
  expect(a.aborted).toBe(true);
  expect(b.aborted).toBe(false);
  expect(app.aborted).toBe(false);
  roots = [{ id: "b", path: "/relocated" }];
  await workspaces.refresh();
  expect(b.aborted).toBe(true);
  const current = workspaces.signal({
    projectId: "b",
    workspacePath: "/relocated",
  });
  expect(current.aborted).toBe(false);
  await workspaces.close();
  expect(app.aborted).toBe(true);
  expect(current.aborted).toBe(true);
});

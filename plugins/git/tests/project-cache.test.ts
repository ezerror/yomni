import { expect, test, vi } from "vitest";
import type { PluginCommandExecution } from "@yomni/plugin-sdk";
import { ReviewCommands } from "../src/commands/review";
import type { WorkspaceChangeReview } from "../src/run-changes";

const tree = vi.hoisted(() => vi.fn());
vi.mock("../src/adapters/host", () => ({
  withCommands: (_: unknown, fn: () => unknown) => fn(),
  execute: tree,
  lstat: () => Promise.resolve({ isDirectory: () => true, isSymbolicLink: () => false }),
}));
vi.mock("../src/git-backend", () => ({
  inspectRepository: async () => ({ root: "/repo" }),
}));
vi.mock("../src/review-scopes", () => ({ reviewOptions: async () => ({ currentBranch: "main" }) }));

test("worktree snapshots share only project data and require a matching fresh revision", async () => {
  const current = vi.fn(async () => ({ runId: "", files: [], added: 0, removed: 0 }));
  const changes = {
    current, overviewBlobs: vi.fn(),
    history: async ({ sessionId }: { sessionId: string }) => [{ runId: sessionId, recordedAt: 0, files: 1 }],
  };
  const reviews = new ReviewCommands(changes as unknown as WorkspaceChangeReview);
  const execution = (sessionId: string, projectId = "A") => ({
    context: { sessionId, projectId, workspacePath: "/repo", signal: new AbortController().signal },
    request: {},
  }) as PluginCommandExecution;
  const rev = (revision: string) => ({ path: "/repo", revision });
  tree.mockResolvedValue(rev("1"));
  const [a, b] = await Promise.all([reviews.open(execution("a")), reviews.open(execution("b"))]);
  expect(a.turns[0]?.runId).toBe("a");
  expect(b.turns[0]?.runId).toBe("b");
  expect(current).toHaveBeenCalledTimes(1);
  await reviews.open(execution("b", "B"));
  expect(current).toHaveBeenCalledTimes(2);
  tree.mockResolvedValue(rev("2"));
  await reviews.open(execution("b"));
  expect(current).toHaveBeenCalledTimes(3);
  tree.mockResolvedValueOnce(rev("2")).mockResolvedValue(rev("3"));
  await reviews.open(execution("a"));
  expect(current).toHaveBeenCalledTimes(4);
  tree.mockRejectedValueOnce(Error("legacy host"));
  await reviews.open(execution("a"));
  expect(current).toHaveBeenCalledTimes(5);
  await reviews.load({ scope: { kind: "uncommitted" } }, execution("b"));
  expect(current).toHaveBeenCalledTimes(6);
  reviews.dispose();
  expect(reviews.cacheStats().entries).toBe(0);
});

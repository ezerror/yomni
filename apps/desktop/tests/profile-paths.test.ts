import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  profilePaths,
  profilePathsFromElectron,
} from "../src/main/infrastructure/profile-paths";

describe("profile paths", () => {
  it("keeps Electron, durable data, logs and workspaces in the selected profile", () => {
    const paths = profilePaths(join(process.cwd(), "example profile"));
    expect(profilePathsFromElectron(paths.electron)).toEqual(paths);
    expect(paths.conversations).toBe(join(paths.root, "data", "conversations"));
    expect(paths.events).toBe(join(paths.conversations, "events"));
    expect(paths.pluginStorage).toBe(
      join(paths.root, "data", "plugins", "storage"),
    );
    expect(paths.defaultWorkspace).toBe(
      join(paths.root, "workspaces", "default"),
    );
    expect(paths.taskWorktrees).toBe(
      join(paths.root, "workspaces", "task-worktrees"),
    );
  });
});

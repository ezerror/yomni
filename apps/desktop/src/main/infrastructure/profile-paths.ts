import { dirname, join, resolve } from "node:path";

/** Paths belonging to one PAL profile. The root can be overridden for development. */
export function profilePaths(root: string) {
  const profile = resolve(root);
  const data = join(profile, "data");
  const conversations = join(data, "conversations");
  const plugins = join(data, "plugins");
  const workspaces = join(profile, "workspaces");
  return {
    root: profile,
    electron: join(profile, "runtime", "electron"),
    conversations,
    events: join(conversations, "events"),
    attachments: join(conversations, "attachments"),
    historyIndex: join(conversations, "history-index.sqlite"),
    projects: join(data, "projects"),
    settings: join(data, "settings"),
    accounts: join(data, "accounts"),
    state: join(data, "state"),
    plugins,
    pluginStorage: join(plugins, "storage"),
    pluginSecrets: join(plugins, "secrets"),
    pluginMarket: join(plugins, "market"),
    pluginRevisions: join(plugins, "revisions"),
    skills: join(plugins, "skills"),
    browserExtensions: join(plugins, "browser-extensions"),
    updates: join(profile, "cache", "app-updates"),
    logs: join(profile, "logs"),
    workspaces,
    defaultWorkspace: join(workspaces, "default"),
    taskWorktrees: join(workspaces, "task-worktrees"),
  };
}

/** Resolve PAL-owned paths from the configured Electron userData directory. */
export function profilePathsFromElectron(userData: string) {
  return profilePaths(dirname(dirname(userData)));
}

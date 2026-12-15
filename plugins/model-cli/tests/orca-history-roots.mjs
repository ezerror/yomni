import { dirname } from "node:path";
import { scanSessionHistory } from "../src/session-history.ts";
import { SessionHistory } from "../src/session-history-service.ts";

const context = { signal: new AbortController().signal };
export function parseAgentSessionFileCached() {
  throw new Error("Reference fixtures may only write input records");
}
export const createSessionParseStats = parseAgentSessionFileCached;
function scan(roots, signal, cache, preview) {
  const projects = [
    roots.claudeProjectsDir,
    ...roots.claudeProfileProjectsDirs,
  ];
  return scanSessionHistory(
    signal,
    dirname(projects[0]),
    {},
    new Set(["claude"]),
    cache,
    preview,
    projects,
  );
}

export async function scanAiVaultSessions(roots) {
  const { records } = await scan(roots, context.signal);
  return {
    sessions: records.map((row) => ({
      agent: row.entry.agent,
      sessionId: row.id,
      filePath: row.path,
    })),
  };
}

// The plugin owns the in-memory index and incrementally refreshes it.
// Expose only public history results to the upstream store assertion.
export class SessionSearchStore {
  files() {
    return this.rows;
  }
  close() {
    this.history?.close();
  }
}
export function registerSessionSearchIndexConsumer(store) {
  store.history = new SessionHistory((signal, _home, _env, _agents, cache, preview) =>
    scan(store.roots, signal, cache, preview),
  );
}
export async function runSessionSearchPass({ store, roots }) {
  store.roots = roots;
  const page = await store.history.query({ agents: ["claude"] }, context, true);
  store.rows = await Promise.all(
    page.entries.map(async (entry) => ({
      path: (await store.history.perform(entry.key, "copy-path", context)).text,
    })),
  );
}

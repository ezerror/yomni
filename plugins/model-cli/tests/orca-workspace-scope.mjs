import { cp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { scanSessionHistory } from "../src/session-history.ts";
import { SessionHistory } from "../src/session-history-service.ts";

// Orca fixtures supply the projects directory directly. Recreate the
// CLI layout under the same temporary root, without changing the buckets.
export async function scanAiVaultSessions({ claudeProjectsDir, platform, scopePaths, limit }) {
  const home = dirname(claudeProjectsDir);
  await cp(claudeProjectsDir,join(home,".claude","projects"),{recursive:true});
  const ids = new Map();
  const history = new SessionHistory(async signal => {
    const result = await scanSessionHistory(signal,home,{},new Set(["claude"]));
    for (const record of result.records) ids.set(record.entry.key,record.id);
    return result;
  });
  try {
    const context = {signal:new AbortController().signal,workspacePath:scopePaths[0],platform};
    const query = {agents:["claude"],scope:"workspace"};
    await history.refresh(context, query.agents, true);
    const page = history.page(query,context,limit);
    return {sessions:page.entries.map(row=>({sessionId:ids.get(row.key)}))};
  } finally {
    history.close();
  }
}

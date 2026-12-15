import { readCursorHistory } from "../src/cursor-history.ts";
import { sessionResume, resumeCommand } from "../src/session-history-resume.ts";
import { SessionHistory } from "../src/session-history-service.ts";

// The original scanner test provides an explicit set of ownership claims.
// Run the same metadata, activity, scope and resume handling as the plugin.
export async function scanAiVaultSessions({cursorAcpSessions,scopePaths}) {
  const signal = new AbortController().signal;
  const owners = cursorAcpSessions.folders.flatMap(({configDir,sessionIds})=>sessionIds.map(id=>({
    configDir,id,chat:{projectId:"p",profileId:"test",sessionId:id},messages:[],
  })));
  const records = await readCursorHistory(owners,signal);
  const history = new SessionHistory(async()=>({records,partial:false}));
  const context = {signal,projectId:"p",workspacePath:scopePaths?.[0]};
  try {
    const result = await history.query({agents:["cursor"],scope:scopePaths?"workspace":"all"},context);
    return {sessions:result.entries.map(entry=>{
      const record = records.find(r=>r.entry.key===entry.key);
      const launch = sessionResume(record);
      return {agent:entry.agent,sessionId:record.id,cwd:entry.cwd,title:entry.title,
        modifiedAt:entry.updatedAt,filePath:record.path,resumeCommand:launch?resumeCommand(launch):""};
    })};
  } finally { history.close(); }
}

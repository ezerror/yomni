import { DatabaseSync } from "node:sqlite";
import { openCodeTranscriptReader } from "../src/opencode-transcript.ts";

function read(path, run) {
  const db = new DatabaseSync(path, { readOnly: true });
  try { return run(openCodeTranscriptReader(db)); }
  finally { db.close(); }
}

export function readOpenCodeTranscriptSignal(path, sessionId) {
  return read(path, reader => reader.signal(sessionId));
}

export function readOpenCodeTranscriptPage({ dbPath, sessionId, limit, beforeMessageRowId }) {
  return read(dbPath, reader => {
    const pages = reader.pages(sessionId, limit, undefined, beforeMessageRowId);
    try {
      const page = pages.next().value;
      if (!page) return null;
      const { rows, ...cursor } = page;
      const items = rows.map(({ role, id, rowid, text, presentation }) => ({
        rowid, message: { id, role, transcriptOffset: rowid, blocks: [{ type: "text", text, presentation }] },
      }));
      return { ...cursor, items };
    } finally { pages.return(); }
  });
}

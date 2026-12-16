// An omitted ID can be valid on a private pipe. Conflicting or malformed
// IDs must never be interpreted as an unscoped event.
function identity(...fields: unknown[]): string | null | undefined {
  let id: string | undefined;
  for (const field of fields) {
    if (field == null) continue;
    if (typeof field !== "string" || !field.trim() || (id !== undefined && field !== id)) return null;
    id = field;
  }
  return id;
}

export function codexThreadId(params: Record<string, any>) {
  return identity(params.threadId, params.thread_id, params.thread?.id);
}

export function codexTurnId(params: Record<string, any>) {
  return identity(params.turnId, params.turn_id, params.turn?.id);
}

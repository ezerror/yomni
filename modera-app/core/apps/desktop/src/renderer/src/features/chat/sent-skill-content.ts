export interface SentSkillPart {
  readonly text: string;
  readonly skill?: { readonly id: string; readonly name: string };
}

// The instruction is kept in the stored message for the model, copy, export, and edit flows.
// Only its presentation in the conversation is replaced with the inline skill token.
const skillInstruction =
  /(?:\r?\n){0,2}Use the ([^\r\n]+) skill for this request\. First call skills_execute with action=read and skillId=([a-zA-Z0-9._-]+), then follow its instructions\.(?:\r?\n){0,2}/g;

export function sentSkillParts(content: string): SentSkillPart[] {
  const parts: SentSkillPart[] = [];
  let offset = 0;
  for (const match of content.matchAll(skillInstruction)) {
    const start = match.index;
    if (start > offset) parts.push({ text: content.slice(offset, start) });
    parts.push({
      text: match[0].trim(),
      skill: { name: match[1]!, id: match[2]! },
    });
    offset = start + match[0].length;
  }
  if (offset < content.length) parts.push({ text: content.slice(offset) });
  return parts;
}

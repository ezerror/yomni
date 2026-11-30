import type { GroupMember } from "./group-chat";

export interface PickedGroupMention {
  readonly start: number;
  readonly end: number;
  /** Omitted for the selected @everyone entry. */
  readonly id?: string;
}

export class GroupMentionError extends Error {
  constructor(readonly issue: "unknown" | "ambiguous") {
    super(
      issue === "unknown"
        ? "Choose a recipient who belongs to this group"
        : "Choose the recipient in the member selector",
    );
  }
}

/** Resolve selected IDs and typed names in transcript order, without matching a selected span again. */
export function groupMentionRecipients(
  content: string,
  members: readonly GroupMember[],
  picked: readonly PickedGroupMention[] = [],
): string[] {
  const allIds = members.map((member) => member.id);
  const mentions: { index: number; ids: readonly string[] }[] = [];
  let end = 0;
  let raw = "";
  for (const mention of [...picked].sort((a, b) => a.start - b.start)) {
    if (mention.id && !allIds.includes(mention.id))
      throw new GroupMentionError("unknown");
    mentions.push({
      index: mention.start,
      ids: mention.id ? [mention.id] : allIds,
    });
    raw +=
      content.slice(end, mention.start) +
      " ".repeat(mention.end - mention.start);
    end = mention.end;
  }
  raw += content.slice(end);

  const candidates = members
    .map((member) => ({
      member,
      token: new RegExp(
        `^${member.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_-])`,
        "iu",
      ),
    }))
    .sort((a, b) => b.member.name.length - a.member.name.length);
  let consumed = 0;
  for (const mention of raw.matchAll(
    /(^|[^\p{L}\p{N}_@])@(?=[\p{L}\p{N}_])/gu,
  )) {
    const start = mention.index + mention[0].length;
    if (start <= consumed) continue;
    const following = raw.slice(start);
    if (/^everyone(?![\p{L}\p{N}_-])/iu.test(following)) {
      mentions.push({ index: start - 1, ids: allIds });
      continue;
    }
    const selected = candidates.find((entry) => entry.token.test(following));
    if (!selected) throw new GroupMentionError("unknown");
    if (
      candidates.some(
        (entry) =>
          entry !== selected &&
          entry.member.name.length === selected.member.name.length &&
          entry.token.test(following),
      )
    ) {
      throw new GroupMentionError("ambiguous");
    }
    consumed = start + selected.member.name.length;
    mentions.push({ index: start - 1, ids: [selected.member.id] });
  }
  mentions.sort((a, b) => a.index - b.index);
  return [...new Set(mentions.flatMap((mention) => mention.ids))];
}

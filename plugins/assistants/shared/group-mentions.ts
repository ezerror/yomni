import type { GroupMember } from "./group-chat";

const escapedName = (name: string) =>
  name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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
        `^${escapedName(member.name)}(?![\\p{L}\\p{N}_-])`,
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

const htmlDelimiters = [
  { start: /<!--/gu, end: /-->/u },
  { start: /<\?/gu, end: /\?>/u },
  { start: /<!\[CDATA\[/gu, end: /\]\]>/u },
  { start: /<![A-Za-z]/gu, end: />/u },
];
const rawElementStart = /^ {0,3}<(?:pre|script|style|textarea)(?=[\t >]|$)/iu;
const rawElementEnd = /<\/(?:pre|script|style|textarea)>/iu;
const htmlTagAtStart = /^ {0,3}<\/?[A-Za-z][A-Za-z0-9-]*(?=[\t />]|$)/u;
const htmlTag =
  /<\/?[A-Za-z][A-Za-z0-9-]*(?=[\t\r\n />])(?:[^<>"']|"[^"]*"|'[^']*')*>/gu;
const blankLine = /^[\t ]*$/u;
const handoffLine = /^ {0,3}Handoff:[\t ]*@(.+)$/iu;

function lineHtmlEnd(line: string): RegExp | null | undefined {
  if (rawElementStart.test(line))
    return rawElementEnd.test(line) ? null : rawElementEnd;
  // Other HTML block tags run through the next blank Markdown line.
  if (htmlTagAtStart.test(line)) return blankLine;
  let hasHtml = false;
  for (const { start, end } of htmlDelimiters) {
    const tag = [...line.matchAll(start)].at(-1);
    if (!tag) continue;
    hasHtml = true;
    if (!end.test(line.slice(tag.index + tag[0].length))) return end;
  }
  return hasHtml ? null : undefined;
}

/** Parse only deliberate, named handoffs on their own lines in a finished reply. */
export function groupHandoffDirectives(
  content: string,
  members: readonly GroupMember[],
  senderId: string,
): { member: GroupMember; task: string }[] {
  const candidates = members
    .map((member) => ({
      member,
      token: new RegExp(`^${escapedName(member.name)}[\\t ]+`, "iu"),
    }))
    .sort((a, b) => b.member.name.length - a.member.name.length);
  const handoffs = new Map<string, { member: GroupMember; task: string }>();
  let fence: string | undefined;
  let htmlEnd: RegExp | undefined;
  let quote = false;
  const lines = content.split(/\r\n?|\n/u);
  // A multiline inline tag can hide a source line inside an attribute value.
  const visibleLines = content
    .replace(htmlTag, (tag) => tag.replace(/[^\r\n]/gu, " "))
    .split(/\r\n?|\n/u);
  for (const [index, line] of lines.entries()) {
    if (htmlEnd) {
      if (htmlEnd.test(line)) htmlEnd = undefined;
      continue;
    }
    const block = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/u);
    if (fence) {
      const marker = block?.[1];
      if (
        marker &&
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        !block?.[2]?.trim()
      )
        fence = undefined;
      continue;
    }
    if (/^ {0,3}>/u.test(line)) {
      quote = true;
      continue;
    }
    if (!line.trim()) quote = false;
    if (block) {
      fence = block[1];
      quote = false;
      continue;
    }
    if (quote) continue;
    const markupEnd = lineHtmlEnd(line);
    if (markupEnd !== undefined) {
      htmlEnd = markupEnd ?? undefined;
      continue;
    }
    if (!handoffLine.test(visibleLines[index]!)) continue;
    const address = handoffLine.exec(line)?.[1];
    if (!address || /^everyone[\t ]/iu.test(address)) continue;
    const selected = candidates.find(({ token }) => token.test(address));
    if (
      !selected ||
      selected.member.id === senderId ||
      handoffs.has(selected.member.id)
    )
      continue;
    if (
      candidates.some(
        (other) =>
          other !== selected &&
          other.member.name.length === selected.member.name.length &&
          other.token.test(address),
      )
    )
      continue;
    const task = address.replace(selected.token, "").trim();
    if (task)
      handoffs.set(selected.member.id, { member: selected.member, task });
  }
  return [...handoffs.values()];
}

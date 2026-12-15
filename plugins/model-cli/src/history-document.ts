import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { parser, type Token } from "stream-json/parser.js";
import {
  arrayRule,
  FlexAssembler,
  objectRule,
} from "stream-json/core/utils/flex-assembler.js";

type Row = Record<string, unknown>;
type Entry = { role: "user" | "assistant"; text: string };
type Section = { items: Entry[]; model?: string; latest?: number };

function object(value: unknown): Row {
  return value && typeof value === "object" ? (value as Row) : {};
}
function update(section: Section, value: unknown) {
  const time =
    typeof value === "number"
      ? value * (value < 1e11 ? 1000 : 1)
      : typeof value === "string"
        ? Date.parse(value)
        : NaN;
  if (
    Number.isFinite(new Date(time).getTime()) &&
    (section.latest === undefined || time > section.latest)
  )
    section.latest = time;
}

function append(section: Section, row: Row, history: boolean) {
  const role =
    row.role ??
    (history
      ? row.kind === "request"
        ? "user"
        : row.kind === "response"
          ? "assistant"
          : null
      : null);
  if (role !== "user" && role !== "assistant") return;
  const content = history ? row.parts : row.content;
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .flatMap((part) => {
              if (!history && typeof part === "string") return [part];
              const block = object(part);
              if (
                history &&
                block.part_kind !== "text" &&
                !(role === "user" && block.part_kind === "user-prompt")
              )
                return [];
              if (!history && block.type && block.type !== "text") return [];
              const value =
                history && typeof block.content === "string"
                  ? block.content
                  : block.text;
              return typeof value === "string" && value.trim() ? [value] : [];
            })
            .join("\n")
        : "";
  if (!text.trim()) return;
  section.items.push({ role, text });
  const model = object(row.modelInfo).id;
  if (role === "assistant" && typeof model === "string" && model.trim())
    section.model ??= model;
  update(section, row.ts ?? row.timestamp);
}

// Keep only the current message, not a second copy of the entire document.
// Each top-level array is committed on close so duplicate keys use the last
// complete value. A truncated file must never contribute a partial dialog.
export async function historyDocument(
  path: string,
  agent: "cline" | "rovo",
  signal: AbortSignal,
) {
  const root: Row = Object.create(null);
  const wanted = (key: unknown) =>
    key === "messages" || (agent === "rovo" && key === "message_history");
  const discard = {
    filter: (path: (string | number)[]) =>
      !wanted(path[0]) || path.length === 1,
    create: () => null,
    add: () => {},
  };
  const assembler = new FlexAssembler({
    objectRules: [
      objectRule<Row>({
        filter: (path) => path.length === 0,
        create: () => root,
        add: (obj, key, value) => {
          if (wanted(key) || key === "updated_at") obj[key] = value;
        },
      }),
      discard,
    ],
    arrayRules: [
      arrayRule<Section & { history: boolean }>({
        filter: (path) => path.length === 1 && wanted(path[0]),
        create: (path) => ({
          items: [],
          history: path[0] === "message_history",
        }),
        add: (section, value) =>
          append(section, object(value), section.history),
      }),
      discard,
    ],
  });
  let collecting = false,
    text = "";
  await pipeline(
    createReadStream(path),
    parser.asStream({
      streamValues: false,
      streamStrings: true,
      packStrings: false,
    }),
    async (tokens: AsyncIterable<Token>) => {
      for await (const token of tokens) {
        if (token.name === "startString") {
          collecting =
            wanted(assembler.path[0]) || assembler.key === "updated_at";
          text = "";
        } else if (token.name === "stringChunk") {
          if (collecting) text += token.value;
        } else if (token.name === "endString") {
          assembler.consume({ name: "stringValue", value: text });
          text = "";
        } else assembler.consume(token);
      }
    },
    { signal },
  );
  if (assembler.current !== root)
    throw new SyntaxError("Invalid CLI transcript");
  const result: Section = { items: [] };
  for (const key of ["messages", "message_history"]) {
    const section = root[key] as Section | undefined;
    if (!section || !Array.isArray(section.items)) continue;
    for (const item of section.items) result.items.push(item);
    if (section.model) result.model ??= section.model;
    if (section.latest !== undefined)
      result.latest = Math.max(result.latest ?? -Infinity, section.latest);
  }
  update(result, root.updated_at);
  return result;
}

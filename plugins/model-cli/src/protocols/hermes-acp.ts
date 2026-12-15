import { hermesHome } from "../native-session-home";
import { nativeOptionQuestion } from "./native-questions";
import { commandResult, type AcpToolFormat } from "./acp-tool-format";
import type { AcpDialect } from "./acp-runtime";

export const hermesExtensions: NonNullable<AcpDialect["extensions"]> = {
  nativeRoot: hermesHome,
  permissionModes: { ask: "ask", smart: "workspace_session", full: "session" },
  question(method, input) {
    if (method !== "session/request_permission") return;
    const id = (input as { toolCall?: { toolCallId?: unknown } } | null)
      ?.toolCall?.toolCallId;
    if (typeof id === "string" && /^(clarify|model-confirm)-/.test(id))
      return nativeOptionQuestion(input);
  },
  replyNotice(text) {
    if (/^(?:⚠️ )?Hermes is not connected to any AI provider yet\./u.test(text))
      return {
        level: "error",
        operation: "cli.hermes.auth",
        code: "MODEL_CONNECTION_AUTH",
      };
  },
};

type Block = { type?: string; content?: { type?: string; text?: string } };
function blockText(item: Block | null) {
  if (item?.type === "content" && item.content?.type === "text")
    return item.content.text;
}

export const hermesToolFormat: AcpToolFormat = {
  result: commandResult,
  normalize(update) {
    const title =
      typeof update.title === "string"
        ? /^([a-z][a-z0-9_]*)(?::\s+([\s\S]+)|$)/.exec(update.title)
        : null;
    const row = title ? { ...update, title: title[1] } : update;
    const blocks: Block[] = Array.isArray(update.content) ? update.content : [];
    const text = blocks.map(blockText).find(Boolean);
    const withoutText = () => blocks.filter((b) => blockText(b) !== text);
    if (!["completed", "failed"].includes(update.status)) {
      if (update.rawInput !== undefined) return row;
      if (
        update.kind === "execute" &&
        text?.startsWith("$ ") &&
        text.length > 2
      )
        return {
          ...row,
          rawInput: { command: text.slice(2) },
          content: withoutText(),
        };
      const path = update.locations?.[0]?.path;
      if (path) return { ...row, rawInput: { path } };
      return title?.[2] ? { ...row, rawInput: title[2] } : row;
    }
    // An embedded exit marker can be the command's own output.
    const marker = "\n- **exit_code:** ";
    if (!text || text.indexOf(marker) !== text.lastIndexOf(marker)) return row;
    const match =
      /^terminal result\n(?:- \*\*output:\*\* ([\s\S]*?)\n)?- \*\*exit_code:\*\* (-?\d+)(?:\n- \*\*(?:approval|error):\*\* [^\n]*)*$/.exec(
        text,
      );
    if (!match) return row;
    return {
      ...row,
      rawOutput: { stdout: match[1] ?? "", exitCode: Number(match[2]) },
      content: withoutText(),
    };
  },
};

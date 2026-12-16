import type { ToolCall, ToolPresentation } from "@yomni/contracts";
import { isNativeCommandTool } from "./commandDisplay";

export function cliMcpLabel(call: ToolCall): string | undefined {
  if (call.executionOrigin !== "external-mcp") return;
  const name = call.name.replace(/^cli\./, "");
  const identity = /^mcp__([^/]+?)__(.+)$/.exec(name) ?? /^([^/]+)\/(.+)$/.exec(name);
  if (!identity) return;
  const server = identity[1]!;
  const tool = identity[2]!;
  const plain = tool.replace(/[_-]+/g, " ").trim();
  if (!plain) return call.title?.trim() || undefined;
  const label = plain.toLowerCase().startsWith(`${server.toLowerCase()} `)
    ? plain
    : `${server.replace(/[_-]+/g, " ")} ${plain}`;
  const title = call.title?.trim();
  return title && title !== name && title !== call.name
    ? title
    : label.replace(/^./u, (letter) => letter.toUpperCase());
}

/** Display names stay in the UI; CLI protocol names remain unchanged in history. */
export function cliToolPresentation(
  name: string,
  zh: boolean,
  activity?: ToolCall["cliActivity"],
):
  | {
      label: string;
      icon: ToolPresentation["icon"];
    }
  | undefined {
  if (!name.startsWith("cli.")) return;
  if (activity?.kind === "file-read") return { label: zh ? "读取文件" : "Read file", icon: "file" };
  const tool = name.slice(4);
  if (isNativeCommandTool(name))
    return { label: zh ? "运行命令" : "Run command", icon: "terminal" };
  if (
    tool === "fileChange" ||
    /^(Write|Edit|MultiEdit|apply_patch)$/.test(tool)
  )
    return { label: zh ? "修改文件" : "Edit files", icon: "edit" };
  if (/^(Read|Glob|Grep|LS|filesystem_read)$/.test(tool))
    return { label: zh ? "读取文件" : "Read files", icon: "file" };
  if (tool === "webSearch" || /search/i.test(tool))
    return { label: zh ? "搜索网页" : "Search web", icon: "search" };
  if (tool === "imageGeneration")
    return { label: zh ? "生成图片" : "Generate image", icon: "camera" };
  if (tool === "imageView" || tool === "view_image")
    return { label: zh ? "查看图片" : "View image", icon: "camera" };
  if (tool === "collabAgentToolCall")
    return { label: zh ? "协作代理" : "Agent collaboration", icon: "message" };
  return { label: tool, icon: "code" };
}

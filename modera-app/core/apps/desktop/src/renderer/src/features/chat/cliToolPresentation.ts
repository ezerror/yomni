import type { ToolPresentation } from "@modera/contracts";

/** Display names stay in the UI; CLI protocol names remain unchanged in history. */
export function cliToolPresentation(
  name: string,
  zh: boolean,
):
  | {
      label: string;
      icon: ToolPresentation["icon"];
    }
  | undefined {
  if (!name.startsWith("cli.")) return;
  const tool = name.slice(4);
  if (tool === "terminal" || tool === "execute")
    return { label: zh ? "终端" : "Terminal", icon: "terminal" };
  if (
    tool === "commandExecution" ||
    /^(Bash|Terminal|Shell|exec_command)$/.test(tool)
  )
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
  if (tool === "collabAgentToolCall")
    return { label: zh ? "协作代理" : "Agent collaboration", icon: "message" };
  return { label: tool, icon: "code" };
}

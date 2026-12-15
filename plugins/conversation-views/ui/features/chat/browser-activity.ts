import type { ToolCall } from "@yomni/contracts";
import { webPageHost } from "@yomni/ui/agent-tool-results";

function text(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
}

/** Prefer a recorded human description. A selector or an instance id isn't an activity label. */
export function browserStep(call: ToolCall, output: unknown, label: string, zh: boolean) {
  const input = (call.input ?? {}) as Record<string, unknown>;
  const result = (output ?? {}) as Record<string, unknown>;
  const title = text(call.title);
  const description = text(input.description) || text(input.intent);
  if (description || (title && ![call.name, label, call.name.replace(/^cli\./, "")].includes(title)))
    return { title: description || title, target: "" };
  const page = text(result.title) || webPageHost(text(result.url) || text(input.url));
  const focus = text(input.targetText) || text(input.text);
  const action = call.name.replace(/^cli\./, "");
  switch (action) {
    case "browser_list": return { title: zh ? "查看打开的浏览器标签页" : "Check open browser tabs", target: "" };
    case "browser_create":
    case "browser_navigate": return { title: page ? (zh ? "打开" : "Open") : label, target: page };
    case "browser_focus": return { title: zh ? "切换到标签页" : "Switch to tab", target: page };
    case "browser_get_tab_content": return { title: zh ? "读取页面内容" : "Read page content", target: page };
    case "browser_wait": return { title: focus ? (zh ? "等待页面显示" : "Wait for") : (zh ? "等待页面加载" : "Wait for page load"), target: focus || page };
    case "browser_click":
    case "browser_hover": return { title: label, target: focus || page };
    case "browser_press_key": return { title: label, target: text(input.key) };
    case "browser_devtools": return { title: input.action === "snapshot" ? (zh ? "查看页面快照" : "Inspect page snapshot") : label, target: page };
    default: return { title: label, target: page };
  }
}

import { useState } from "react";
import { Globe, Search, SquareTerminal } from "@modera/ui/icons";
import { Button, ToolExecution, type ToolExecutionState } from "@modera/ui";

export default function ToolExecutionPreview() {
  const [state, setState] = useState<ToolExecutionState>("done");
  return <div className="tool-execution-preview">
    <div className="tool-execution-preview-actions">{(["running", "done", "failed", "interrupted"] as const).map((next) => <Button key={next} size="small" variant={state === next ? "secondary" : "quiet"} onClick={() => setState(next)}>{next}</Button>)}</div>
    <ToolExecution name="web_search" title="网络搜索" target="界面设计 信息层次 动效" metric="2 条结果" tone="blue" icon={<Search size={15} />} state={state} input={{ query: "界面设计 信息层次 动效" }} output={{ results: [{ title: "Designing a clear visual hierarchy", url: "https://example.com/design" }, { title: "Motion that guides attention", url: "https://example.org/motion" }] }} defaultOpen />
    <ToolExecution name="terminal_execute" title="运行命令" target="npm run build" metric="1.6 s" tone="slate" icon={<SquareTerminal size={15} />} state={state} input={{ command: "npm run build" }} output={{ command: "npm run build", output: "✓ 171 modules transformed.\nBuild completed successfully.", exitCode: 0 }} />
    <ToolExecution name="browser_navigate" title="浏览器导航" target="example.com/design" tone="teal" icon={<Globe size={15} />} state={state} input={{ url: "https://example.com/design" }} output={{ title: "Modera · 设计系统", url: "https://example.com/design" }} />
  </div>;
}

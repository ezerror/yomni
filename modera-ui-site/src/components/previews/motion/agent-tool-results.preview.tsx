import { useState } from "react";
import { AgentConsoleResult, AgentDiffResult, AgentDocumentResult, AgentWebResults, Tabs, TabsList, TabsTrigger } from "@modera/ui";

export default function AgentToolResultsPreview() {
  const [tab, setTab] = useState("web");
  return <div style={{ width: "min(100%, 720px)" }}><Tabs value={tab} onValueChange={setTab}><TabsList aria-label="Tool result"><TabsTrigger value="web">网络</TabsTrigger><TabsTrigger value="document">文档</TabsTrigger><TabsTrigger value="diff">Diff</TabsTrigger><TabsTrigger value="terminal">终端</TabsTrigger></TabsList></Tabs><div style={{ marginTop: 16 }}>{tab === "web" ? <AgentWebResults query="今日新闻" queryLabel="查询" items={[{ title: "今日要闻速览", url: "https://example.com/news", description: "来自插件声明式结果的网页摘要。" }]} /> : tab === "document" ? <AgentDocumentResult label="src/theme.ts" meta="4 行" value={'export const theme = {\n  accent: "#3978f6"\n};'} /> : tab === "diff" ? <AgentDiffResult before="accent: blue" after="accent: #3978f6" /> : <AgentConsoleResult cwd="D:/modera" command="npm run build" output="Build completed successfully." status="已完成" />}</div></div>;
}

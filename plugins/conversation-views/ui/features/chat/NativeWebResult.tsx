import { AgentWebPage, AgentWebResults, webPageHost } from "@yomni/ui/agent-tool-results";
import { ToolExecution } from "@yomni/ui/tool-execution";
import { useLabel } from "@yomni/ui/provider";
import type { ToolCall } from "@yomni/contracts";
import { nativeWebData, type nativeWebAction } from "./native-web";

export function NativeWebResult({ call, action, output, open, onToggle, zh }: {
  call: ToolCall;
  action: NonNullable<ReturnType<typeof nativeWebAction>>;
  output: unknown;
  open: boolean;
  onToggle: (value: boolean) => void;
  zh: boolean;
}) {
  const label = useLabel();
  const { sources, title, text, url } = nativeWebData(output);
  const { kind, queries, pattern } = action;
  const address = action.url || url;
  const host = webPageHost(address);
  const search = kind === "search";
  const name = search ? label("网络搜索", "Search the web")
    : kind === "find" ? label("页内查找", "Find in page") : label("读取网页", "Read web page");
  const target = search ? queries.join(" · ") || title || host
    : [host || title, pattern].filter(Boolean).join(" · ") || queries[0];
  return (
    <ToolExecution
      name={call.name} kind={search ? "search" : "web"} state="done" title={name}
      locale={zh ? "zh" : "en"} target={target} input={call.input} output={output}
      webSources={search ? sources : undefined}
      open={open} onOpenChange={onToggle}
    >
      {open && <>
        {queries.length > 0 && search && !sources.length && (
          <ul className="native-web-queries">{queries.map(query => <li key={query} dir="auto">{query}</li>)}</ul>
        )}
        {sources.length ? <AgentWebResults items={sources}/> :
          host || text || title ? (
            <AgentWebPage url={address} title={title} text={text}>
              {pattern && <strong dir="auto">{pattern}</strong>}
              {!text && host && <p dir="auto">{address}</p>}
            </AgentWebPage>
          ) : (
            <small className="native-web-note">{queries.length
              ? label("执行引擎仅返回了搜索词。", "The engine returned only the search queries.")
              : label("这条记录没有搜索详情。", "No search details were recorded.")}</small>
          )}
      </>}
    </ToolExecution>
  );
}

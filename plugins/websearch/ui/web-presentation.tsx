import React from "react";
import { localizeMetadata, type ToolDefinition } from "@yomni/contracts";
import { searchView } from "./search-view";
import { fetchView } from "./fetch-view";
import Result from "./web-result";
import manifest from "../yomni-manifest.json";
interface Props {
  context: {
    locale: string;
    tool: { name: string; input: unknown; result?: string };
  };
  presentation: {
    state: "running" | "done" | "failed" | "interrupted";
    open: boolean;
    onOpenChange(open: boolean): void;
  };
}
export default function WebPresentation({ context, presentation }: Props) {
  const definition = manifest.tools.find(
    (tool) => tool.id === context.tool.name,
  )!;
  const request = {
    id: "yomni.websearch.result",
    sessionId: "",
    locale: context.locale,
    tool: context.tool,
  };
  const view =
    context.tool.name === "web_search"
      ? searchView(request)
      : fetchView(request);
  return (
    <Result
      call={{ id: "", name: context.tool.name, input: context.tool.input }}
      result={context.tool.result}
      title={
        localizeMetadata(definition as ToolDefinition, context.locale).title
      }
      data={view.data}
      locale={context.locale.startsWith("zh") ? "zh" : "en"}
      {...presentation}
    />
  );
}

import React from "react";
import Result from "./todo-result";
import manifest from "../yomni-manifest.json";
import { localizeMetadata, type ToolDefinition } from "@yomni/contracts";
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
export default function TodoPresentation({ context, presentation }: Props) {
  const definition = manifest.tools.find(
    (tool) => tool.id === context.tool.name,
  )!;
  return (
    <Result
      call={{ id: "", name: context.tool.name, input: context.tool.input }}
      result={context.tool.result}
      title={
        localizeMetadata(definition as ToolDefinition, context.locale).title
      }
      locale={context.locale.startsWith("zh") ? "zh" : "en"}
      {...presentation}
    />
  );
}

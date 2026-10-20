import { useMemo } from "react";
import FilePresentation from "../../../plugins/plugin-filesystem/ui/write-result";
import type { PluginToolRendererProps } from "../../modera-app/core/packages/contracts/src/plugin-ui";

/** Adapt gallery fixtures to the current plugin presentation command boundary. */
export default function FileToolPreview(props: PluginToolRendererProps) {
  const api = useMemo(
    () => ({
      signal: new AbortController().signal,
      commands: {
        async execute<T>(id: string, input: unknown): Promise<T> {
          if (id === "pal.filesystem.presentation.read")
            return {
              title: props.title,
              data: props.data,
            } as T;
          throw new Error("Read-only file presentation");
        },
      },
      onInvalidate: () => () => {},
    }),
    [props.title, props.data, props.act, props.error],
  );
  return (
    <FilePresentation
      context={{
        locale: props.locale,
        tool: {
          name: props.call.name,
          input: props.call.input,
          result: props.result,
          phase: "result",
        },
      }}
      presentation={{
        state: props.state,
        open: props.open,
        onOpenChange: props.onOpenChange,
        fallback: null,
      }}
      api={api}
    />
  );
}

import { useMemo } from "react";
import TerminalPresentation from "../../../plugins/pal-terminal/ui/tool-presentation";
import type { PluginToolRendererProps } from "../../modera-app/core/packages/contracts/src/plugin-ui";

/** Adapt gallery fixtures to the current plugin presentation command boundary. */
export default function TerminalToolPreview(props: PluginToolRendererProps) {
  const api = useMemo(
    () => ({
      signal: new AbortController().signal,
      commands: {
        async execute<T>(id: string, input: unknown): Promise<T> {
          if (id === "pal.terminal.presentation.read")
            return {
              title: props.title,
              kind: "command",
              data: props.data,
            } as T;
          const { action, value } = input as { action: string; value?: string };
          if (!(await props.act?.(action, value)))
            throw new Error(props.error || "Action unavailable");
          return undefined as T;
        },
      },
      onInvalidate: () => () => {},
    }),
    [props.title, props.data, props.act, props.error],
  );
  return (
    <TerminalPresentation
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

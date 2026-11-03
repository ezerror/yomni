export type WorkbenchLaunchAction =
  | { readonly type: "new-conversation" }
  | { readonly type: "conversation"; readonly sessionId: string };

/** The product's launch switches are interpreted by the workbench, never by the native window host. */
export function parseWorkbenchArguments(
  input: unknown,
): WorkbenchLaunchAction | undefined {
  const args = (input as { arguments?: unknown } | undefined)?.arguments;
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string"))
    return;
  const sessionId = args
    .find((arg) => arg.startsWith("--pal-task="))
    ?.slice("--pal-task=".length);
  if (sessionId) return { type: "conversation", sessionId };
  if (args.includes("--pal-new-chat")) return { type: "new-conversation" };
}

export function createWorkbenchArgumentRouter() {
  const pending: WorkbenchLaunchAction[] = [];
  let listener: ((action: WorkbenchLaunchAction) => void) | undefined;
  const receive = (input: unknown) => {
    const action = parseWorkbenchArguments(input);
    if (!action) return;
    if (listener) listener(action);
    else pending.push(action);
  };
  return {
    mount(port: {
      input(): Promise<unknown>;
      onInputChanged(listener: (input: unknown) => void): () => void;
    }) {
      let active = true,
        changed = false;
      const unsubscribe = port.onInputChanged((input) => {
        changed = true;
        if (active) receive(input);
      });
      void port
        .input()
        .then((input) => {
          if (active && !changed) receive(input);
        })
        .catch(console.warn);
      return () => {
        active = false;
        unsubscribe();
        pending.length = 0;
        listener = undefined;
      };
    },
    listen(next: (action: WorkbenchLaunchAction) => void) {
      listener = next;
      for (const action of pending.splice(0)) next(action);
      return () => {
        if (listener === next) listener = undefined;
      };
    },
  };
}

export const workbenchArguments = createWorkbenchArgumentRouter();

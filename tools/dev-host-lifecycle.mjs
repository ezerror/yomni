// Only an explicitly requested restart may keep the development session alive.
export function createDevHostLifecycle(onExit) {
  const restarting = new WeakSet();
  return {
    restarting(child) {
      restarting.add(child);
    },
    track(child) {
      child.once("exit", (code, signal) => {
        if (!restarting.has(child)) onExit(code, signal);
      });
      child.once("error", () => onExit(1));
    },
  };
}

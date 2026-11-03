import { useCallback, useLayoutEffect, useRef } from "react";
export function useStableEvent<T extends (...args: any[]) => any>(
  handler: T,
): T {
  const ref = useRef(handler);
  useLayoutEffect(() => {
    ref.current = handler;
  });
  return useCallback(
    ((...args: Parameters<T>) => ref.current(...args)) as T,
    [],
  );
}

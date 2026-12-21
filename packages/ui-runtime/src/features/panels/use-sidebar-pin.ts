import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useStableEvent } from "../../hooks/useStableEvent";

type Scope = { account: string; project: string; session: string };
const same = (a: Scope, b: Scope) =>
  a.account === b.account && a.project === b.project && a.session === b.session;

/** Keep the original layout and ports. Never copy a tab or retarget its credentials. */
export function useSidebarPin(
  current: Scope,
  conversationTitle?: (session: string) => string | undefined,
) {
  const [pin, setPin] = useState<Scope>();
  const source = pin && current.session && pin.account === current.account &&
    pin.project === current.project && conversationTitle?.(pin.session) !== undefined
    ? pin : undefined;
  const deferred = useRef<{ target: Scope; run: () => void }[]>([]);
  // A request from the newly selected conversation must run against its own
  // layout. Drain after the provider has rebound all its stable callbacks.
  const resume = useStableEvent(() => {
    for (const task of deferred.current.splice(0)) {
      if (same(current, task.target)) task.run();
    }
  });
  useEffect(() => {
    if (pin && !source) setPin(undefined);
    if (!source && deferred.current.length) queueMicrotask(resume);
  }, [pin, source, resume]);
  useLayoutEffect(() => () => { deferred.current = []; }, []);
  const redirect = useStableEvent((run: () => void) => {
    if (!source || same(source, current)) return false;
    deferred.current.push({ target: current, run });
    setPin(undefined);
    return true;
  });
  const toggle = useStableEvent(() => {
    setPin(source ? undefined : current);
  });
  return { source, toggle, redirect };
}

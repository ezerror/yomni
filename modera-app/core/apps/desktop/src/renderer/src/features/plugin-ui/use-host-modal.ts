import { useLayoutEffect, useState } from "react";

/** Native web views must yield to dialogs painted in the host document. */
export function useHostModal(): boolean {
  const [blocked, setBlocked] = useState(false);
  useLayoutEffect(() => {
    const update = () =>
      setBlocked(
        !!document.querySelector(
          '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]',
        ),
      );
    const observer = new MutationObserver(update);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-state", "aria-modal"],
    });
    update();
    return () => observer.disconnect();
  }, []);
  return blocked;
}

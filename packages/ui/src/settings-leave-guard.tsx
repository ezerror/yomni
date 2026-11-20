"use client";
import { useEffect, useState } from "react";
import { Dialog } from "./dialog.js";
import { Button } from "./primitives.js";
import { useLabel } from "./provider.js";

const beforeLeave = "yomni.settings.before-leave";
type LeaveRequest = CustomEvent<{ proceed(): void }>;

/** A local UI request shared across independently mounted settings slot roots. */
export function requestSettingsNavigation(proceed: () => void) {
  const event = new CustomEvent(beforeLeave, {
    cancelable: true,
    detail: { proceed },
  });
  if (document.dispatchEvent(event)) proceed();
}

/** Forms opt into the same close/switch protection in page and modal mode. */
export function SettingsLeaveGuard({
  dirty,
  busy = false,
  onDiscard,
}: {
  dirty: boolean;
  busy?: boolean;
  onDiscard?(): void;
}) {
  const t = useLabel();
  const [pending, setPending] = useState<(() => void) | null>(null);
  useEffect(() => {
    if (!dirty && !busy) return;
    const guard = (event: Event) => {
      // A prior active form already owns this request.
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (!busy) setPending(() => (event as LeaveRequest).detail.proceed);
    };
    document.addEventListener(beforeLeave, guard);
    return () => document.removeEventListener(beforeLeave, guard);
  }, [dirty, busy]);
  return (
    <Dialog
      open={!!pending}
      size="compact"
      title={t("放弃未保存的修改？", "Discard unsaved changes?")}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
      footer={
        <>
          <Button variant="quiet" onClick={() => setPending(null)}>
            {t("继续编辑", "Keep editing")}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              const proceed = pending;
              setPending(null);
              onDiscard?.();
              proceed?.();
            }}
          >
            {t("放弃修改", "Discard changes")}
          </Button>
        </>
      }
    >
      <p>
        {t(
          "离开后将丢失尚未保存的修改。",
          "Your unsaved changes will be lost when you leave.",
        )}
      </p>
    </Dialog>
  );
}

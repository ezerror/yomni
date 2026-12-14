import { useCallback, useId, useState } from "react";
import { WORK_POWER_POLICIES } from "@yomni/contracts/platform-window";
import { Button, MenuPanel, PopoverMorph, StatusBarButton } from "@yomni/ui";
import { Check, Coffee } from "@yomni/ui/icons";
import { useWorkPower } from "./use-work-power";
import "./work-power-status.css";

export function WorkPowerStatusItem() {
  const { state, saving, failed, configure, clearError, text, describePolicy } =
    useWorkPower();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const id = useId();
  const focusFirstOption = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    const frame = requestAnimationFrame(() =>
      button.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, []);
  if (!state) return null;
  const title = text("label");
  const mode = text(state.policy);
  const status = `${mode} · ${text(state.active ? "active" : "inactive")}`;

  function close(restoreFocus = false) {
    setOpen(false);
    if (
      document.activeElement?.closest(".yomni-work-power-menu") ||
      (restoreFocus && document.activeElement === document.body)
    )
      anchor?.focus({ preventScroll: true });
  }

  return (
    <>
      <StatusBarButton
        ref={setAnchor}
        label={`${title} · ${status}`}
        aria-haspopup="menu"
        aria-expanded={open}
        data-status-active={state.active}
        onClick={() => {
          if (open) close();
          else {
            clearError();
            setOpen(true);
          }
        }}
      >
        <Coffee size={13} aria-hidden />
        {mode}
        <span className="yomni-work-power-dot" aria-hidden />
      </StatusBarButton>
      <PopoverMorph
        className="yomni-menu-popover yomni-menu-dropdown yomni-menu-compact yomni-status-bar-compact-card yomni-work-power-menu"
        open={open}
        anchor={anchor}
        placement="above-end"
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <div className="yomni-status-bar-card-header yomni-work-power-header">
          <strong>{title}</strong>
          <span role="status">{status}</span>
        </div>
        <MenuPanel label={title}>
          {WORK_POWER_POLICIES.map((policy, index) => {
            const selected = state.policy === policy;
            const descriptionId = `${id}-${policy}-description`;
            return (
              <Button
                key={policy}
                ref={index === 0 ? focusFirstOption : undefined}
                role="menuitem"
                variant="ghost"
                className="yomni-menu-item yomni-work-power-option"
                aria-label={text(policy)}
                aria-describedby={descriptionId}
                aria-current={selected || undefined}
                aria-disabled={saving || undefined}
                onClick={() => {
                  if (saving) return;
                  void configure({ policy }).then((saved) => {
                    if (saved) close(true);
                  });
                }}
              >
                <span className="yomni-work-power-option-copy">
                  {text(policy)}
                  <small id={descriptionId}>{describePolicy(policy)}</small>
                </span>
                {selected && <Check size={14} aria-hidden />}
              </Button>
            );
          })}
        </MenuPanel>
        {failed && <p role="alert">{text("error")}</p>}
      </PopoverMorph>
    </>
  );
}

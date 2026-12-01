import { useState } from "react";
import { WORK_POWER_POLICIES } from "@yomni/contracts/platform-window";
import { MenuItems, MenuPanel, PopoverMorph, StatusBarButton } from "@yomni/ui";
import { Coffee } from "@yomni/ui/icons";
import { useWorkPower } from "./use-work-power";
import "./work-power-status.css";

export function WorkPowerStatusItem() {
  const { state, saving, failed, configure, clearError, text } = useWorkPower();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  if (!state) return null;
  const status = text(state.active ? "active" : "inactive");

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
        label={`${text("label")} · ${text(state.policy)} · ${status}`}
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
        {text(state.policy)}
        <span className="yomni-work-power-dot" aria-hidden />
      </StatusBarButton>
      <PopoverMorph
        className="yomni-menu-popover yomni-menu-dropdown yomni-menu-compact yomni-work-power-menu"
        open={open}
        anchor={anchor}
        placement="above-end"
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <MenuPanel label={`${text("label")} · ${text(state.policy)}`}>
          <MenuItems
            items={WORK_POWER_POLICIES.map((policy) => ({
              label: text(policy),
              checked: state.policy === policy,
              disabled: saving,
              onSelect: () => {
                void configure({ policy }).then((saved) => {
                  if (saved) close(true);
                });
              },
            }))}
            close={() => {}}
            autoFocus
          />
          {failed && <p role="alert">{text("error")}</p>}
        </MenuPanel>
      </PopoverMorph>
    </>
  );
}

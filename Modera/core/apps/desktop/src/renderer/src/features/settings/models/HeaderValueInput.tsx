import { useRef, useId } from "react";
import { CircleHelp } from "lucide-react";
import { useTranslation } from "react-i18next";

export function HeaderValueInput({ value, label, onChange }: { value: string; label: string; onChange(value: string): void }) {
  const { t } = useTranslation("core");
  const popup = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  return <div className="header-value-control">
    <input ref={input} aria-label={label} placeholder={t("models.headerValue")} value={value} onChange={e => onChange(e.target.value)} />
    <button className="header-variable-trigger" type="button" aria-label={t("models.variables")} title={t("models.variables")} aria-controls={id} onClick={e => {
      const el = popup.current!;
      if (el.matches(":popover-open")) { el.hidePopover(); return; }
      el.showPopover();
      const rect = e.currentTarget.getBoundingClientRect();
      el.style.left = `${Math.max(12, Math.min(rect.right - el.offsetWidth, innerWidth - el.offsetWidth - 12))}px`;
      el.style.top = `${Math.max(12, Math.min(rect.bottom + 6, innerHeight - el.offsetHeight - 12))}px`;
    }}><CircleHelp size={17} strokeWidth={1.8} aria-hidden="true" /></button>
    <div id={id} ref={popup} popover="auto" className="header-variable-popup">
      <strong>{t("models.variables")}</strong><p>{t("models.variableHelp")}</p>
      {["{{session_id}}", "{{conversation_id}}"].map(token => <button type="button" key={token} onClick={() => {
        const start = input.current?.selectionStart ?? value.length;
        const end = input.current?.selectionEnd ?? start;
        onChange(value.slice(0, start) + token + value.slice(end));
        popup.current?.hidePopover(); input.current?.focus();
      }}><code>{token}</code><span>{t("models.currentConversation")}</span></button>)}
    </div>
  </div>;
}

import { Input } from "@yomni/ui";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export function InlineConversationTitle({
  title,
  onSave,
  onClose,
}: {
  readonly title: string;
  readonly onSave: (title: string) => Promise<void>;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { t } = useTranslation("core");
  const input = useRef<HTMLInputElement>(null);
  const locked = useRef(false);
  const [value, setValue] = useState(title);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  async function save(): Promise<void> {
    if (locked.current) return;
    const next = value.trim();
    if (!next || next === title) {
      locked.current = true;
      onClose();
      return;
    }
    locked.current = true;
    setBusy(true);
    try {
      await onSave(next);
      onClose();
    } catch (cause) {
      setError(t("conversations.batchFailed", { count: 1 }));
      locked.current = false;
      setBusy(false);
    }
  }
  return (
    <div className="conversation-inline-edit">
      <Input
        label={t("conversations.title")}
        hideLabel
        ref={input}
        value={value}
        maxLength={120}
        readOnly={busy}
        aria-label={t("conversations.title")}
        aria-invalid={Boolean(error)}
        onChange={(value) => {
          setValue(value);
          setError("");
        }}
        onBlur={() => {
          void save();
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            void save();
          }
          if (event.key === "Escape" && !busy) {
            event.preventDefault();
            locked.current = true;
            onClose();
          }
        }}
      />
      {error && (
        <span role="alert" className="inline-rename-error">
          {error}
        </span>
      )}
    </div>
  );
}

import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input } from "@yomni/ui/primitives";
import { Dialog } from "@yomni/ui/dialog";
import { Menu } from "@yomni/ui/menu";
import { ChevronDown, Clock } from "@yomni/ui/icons";
import { yomni } from "@yomni/plugin-sdk";

function nextHalfHour() {
  const date = new Date(Date.now() + 30 * 60000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

export function ScheduleMessageAction({
  disabled,
  restriction,
  schedule,
}: {
  disabled: boolean;
  restriction: string;
  schedule: (input: { id: string; at: string }) => Promise<void>;
}) {
  const { t } = useTranslation("core");
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const receipt = useRef<{ id: string; at: string } | undefined>(undefined);
  const pending = useRef(false);
  const timestamp = Date.parse(at);

  async function submit() {
    if (pending.current || restriction || disabled) return;
    if (!Number.isFinite(timestamp) || timestamp <= Date.now()) {
      setError(t("conversation.scheduleMessage.future"));
      return;
    }
    if (!receipt.current || receipt.current.at !== at)
      receipt.current = { id: crypto.randomUUID(), at };
    pending.current = true;
    setSaving(true);
    setError("");
    try {
      await schedule({
        id: receipt.current.id,
        at: new Date(timestamp).toISOString(),
      });
      receipt.current = undefined;
      setOpen(false);
      void yomni.toast
        .show({
          level: "success",
          text: t("conversation.scheduleMessage.saved"),
        })
        .catch(() => {});
    } catch {
      setError(t("conversation.scheduleMessage.failed"));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <>
      <Menu
        size="compact"
        disabled={disabled || saving}
        label={t("conversation.scheduleMessage.sendOptions")}
        triggerContent={<ChevronDown size={13} />}
        popupPlacement="above-start"
        popupAlign="end"
        items={[
          {
            label: t("conversation.scheduleMessage.open"),
            icon: Clock,
            onSelect: () => {
              setAt(receipt.current?.at ?? nextHalfHour());
              setError("");
              setOpen(true);
            },
          },
        ]}
      />
      <Dialog
        open={open}
        title={t("conversation.scheduleMessage.open")}
        onOpenChange={(next) => {
          if (!pending.current) setOpen(next);
        }}
        icon={<Clock size={16} />}
        size="form"
        footer={
          <>
            <Button
              variant="quiet"
              disabled={saving}
              onClick={() => setOpen(false)}
            >
              {t("conversations.cancel")}
            </Button>
            <Button
              variant="primary"
              loading={saving}
              disabled={!!restriction || !Number.isFinite(timestamp)}
              onClick={() => void submit()}
            >
              {t("conversation.scheduleMessage.confirm")}
            </Button>
          </>
        }
      >
        {restriction ? (
          <p role="status">{restriction}</p>
        ) : (
          <Input
            type="datetime-local"
            autoFocus
            label={t("conversation.scheduleMessage.at")}
            value={at}
            disabled={saving}
            onChange={setAt}
          />
        )}
        {error && (
          <p role="alert" className="service-status error">
            {error}
          </p>
        )}
      </Dialog>
    </>
  );
}

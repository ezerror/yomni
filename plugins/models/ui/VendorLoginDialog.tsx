import "./vendor-accounts.css";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { observeVendorLogin } from "@yomni/plugin-sdk/application-clients";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ExternalLink, LoaderCircle } from "@yomni/ui/icons";
import { Button, Input, Select } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import type { VendorAccountProvider, VendorLoginEvent } from "@yomni/contracts";

export function VendorLoginDialog({
  vendor,
  onClose,
  onDone,
  zh,
}: {
  vendor: VendorAccountProvider;
  onClose(): void;
  onDone(): Promise<void>;
  zh: boolean;
}) {
  const { t } = useTranslation("core");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={vendor.name}
      className="vendor-login-dialog"
      footer={
        <Button variant="quiet" onClick={onClose}>
          {t("settings.cancel")}
        </Button>
      }
    >
      <VendorLoginContent vendor={vendor} onDone={onDone} zh={zh} />
    </Dialog>
  );
}

/** Embeddable sign-in step; the caller owns its surrounding dialog and navigation. */
export function VendorLoginContent({
  vendor,
  onDone,
  zh,
}: {
  vendor: VendorAccountProvider;
  onDone(accountId: string): Promise<void>;
  zh: boolean;
}) {
  const platform = useApplicationPlatform();
  const services = useApplicationServices();
  const { t } = useTranslation("core");
  const loginId = useRef("");
  const [events, setEvents] = useState<VendorLoginEvent[]>([]);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const off = observeVendorLogin((event) => {
      if (
        event.vendorId !== vendor.id ||
        (loginId.current && event.loginId !== loginId.current)
      )
        return;
      setEvents((current) => [...current, event]);
      if (event.type === "promptCancelled") setAnswer("");
      if (event.type === "error") setError(t("modelAccounts.loginFailed"));
      if (event.type === "done") void onDone(event.accountId);
    }, platform);
    void services.accounts
      .start(vendor.id)
      .then((result) => {
        if (!active) void services.accounts.cancel(result.loginId);
        else loginId.current = result.loginId;
      })
      .catch((cause) => {
        console.warn("Provider sign-in unavailable", cause);
        if (active) setError(t("modelAccounts.loginFailed"));
      });
    return () => {
      active = false;
      off();
      if (loginId.current) void services.accounts.cancel(loginId.current);
    };
  }, [vendor.id]);
  const latestPrompt = [...events]
    .reverse()
    .find((event) => event.type === "prompt") as
    | Extract<VendorLoginEvent, { type: "prompt" }>
    | undefined;
  const promptCancelled =
    latestPrompt &&
    events.some(
      (event) =>
        event.type === "promptCancelled" &&
        event.promptId === latestPrompt.promptId,
    );
  const done = events.some((event) => event.type === "done");
  const authUrl = [...events]
    .reverse()
    .find((event) => event.type === "authUrl") as
    | Extract<VendorLoginEvent, { type: "authUrl" }>
    | undefined;
  const deviceCode = [...events]
    .reverse()
    .find((event) => event.type === "deviceCode") as
    | Extract<VendorLoginEvent, { type: "deviceCode" }>
    | undefined;
  async function submit() {
    if (!latestPrompt || !answer.trim() || busy) return;
    setBusy(true);
    try {
      await services.accounts.respond(
        loginId.current,
        latestPrompt.promptId,
        answer.trim(),
      );
      setAnswer("");
    } catch (cause) {
      console.warn("Provider sign-in response failed", cause);
      setError(t("modelAccounts.loginFailed"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="vendor-login-body">
      {done ? (
        <div className="vendor-login-success">
          <Check size={22} />
          {t("suppliers.accountConnected")}
        </div>
      ) : (
        <div className="vendor-login-progress">
          <LoaderCircle size={16} className="tool-spinner" />
          {t("suppliers.waitingAuthorization", {
            defaultValue: "Waiting for provider authorization",
          })}
        </div>
      )}
      {authUrl && (
        <a
          className="vendor-auth-link"
          href={authUrl.url}
          target="_blank"
          rel="noreferrer"
        >
          <ExternalLink size={15} />
          {t(
            authUrl.opened
              ? "suppliers.reopenAuthorization"
              : "suppliers.openAuthorization",
          )}
        </a>
      )}
      {deviceCode && (
        <div className="vendor-device-code">
          <span>{t("suppliers.enterDeviceCode")}</span>
          <strong>{deviceCode.userCode}</strong>
        </div>
      )}
      {latestPrompt && !promptCancelled && !done && (
        <div className="vendor-prompt">
          <label htmlFor="vendor-login-answer">{latestPrompt.message}</label>
          {latestPrompt.promptType === "select" ? (
            <Select
              label={latestPrompt.message}
              value={answer}
              placeholder={t("suppliers.select", { defaultValue: "Select" })}
              onValueChange={setAnswer}
              options={(latestPrompt.options ?? []).map((option) => ({
                value: option.id,
                label: option.label,
              }))}
            />
          ) : (
            <Input
              id="vendor-login-answer"
              label={latestPrompt.message}
              hideLabel
              type={latestPrompt.promptType === "secret" ? "password" : "text"}
              value={answer}
              onChange={setAnswer}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
          )}
          <Button
            variant="primary"
            disabled={!answer.trim() || busy}
            onClick={() => void submit()}
          >
            {t("suppliers.continue", { defaultValue: "Continue" })}
          </Button>
        </div>
      )}
      {events
        .filter(
          (
            event,
          ): event is Extract<
            VendorLoginEvent,
            { type: "info" | "progress" }
          > => event.type === "info" || event.type === "progress",
        )
        .slice(-3)
        .map((event, index) => (
          <p className="vendor-login-note" key={index}>
            {event.message}
          </p>
        ))}
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
    </div>
  );
}

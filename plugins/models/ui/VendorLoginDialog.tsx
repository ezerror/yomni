import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@yomni/plugin-sdk/application-react-context";
import { observeVendorLogin } from "@yomni/plugin-sdk/application-clients";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ExternalLink, LoaderCircle } from "@yomni/ui/icons";
import { Button, Input, Select, isImeComposing } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import type {
  VendorAccountProvider,
  VendorLoginEvent,
} from "@yomni/contracts";

export function VendorLoginDialog({
  vendor,
  onClose,
  onDone,
  zh,
}: {
  vendor: VendorAccountProvider;
  onClose(): void;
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
      if (event.type === "error") setError(event.message);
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
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={vendor.name}
      description={zh ? "厂商账户" : "Vendor account"}
      className="vendor-login-dialog"
      footer={
        <Button variant="outline" onClick={onClose}>
          {done ? (zh ? "完成" : "Done") : zh ? "取消" : "Cancel"}
        </Button>
      }
    >
      <div className="vendor-login-body">
        {done ? (
          <div className="vendor-login-success">
            <Check size={22} />
            {zh
              ? "账户已连接，可以在下方选择模型"
              : "Account connected. Choose models below."}
          </div>
        ) : (
          <div className="vendor-login-progress">
            <LoaderCircle size={16} className="tool-spinner" />
            {zh ? "等待厂商授权" : "Waiting for provider authorization"}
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
            {authUrl.opened
              ? zh
                ? "重新打开授权页面"
                : "Reopen authorization page"
              : zh
                ? "打开授权页面"
                : "Open authorization page"}
          </a>
        )}
        {deviceCode && (
          <div className="vendor-device-code">
            <span>
              {zh
                ? "在授权页面输入验证码"
                : "Enter this code on the authorization page"}
            </span>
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
                placeholder={zh ? "请选择" : "Select"}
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
                type={
                  latestPrompt.promptType === "secret" ? "password" : "text"
                }
                value={answer}
                onChange={setAnswer}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !isImeComposing(event.nativeEvent)) {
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
              {zh ? "继续" : "Continue"}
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
    </Dialog>
  );
}

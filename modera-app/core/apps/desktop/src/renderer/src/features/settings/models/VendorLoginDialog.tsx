import { useEffect, useRef, useState } from "react";
import { Check, ExternalLink, LoaderCircle, X } from "lucide-react";
import type {
  VendorAccountProvider,
  VendorLoginEvent,
} from "@modera/contracts";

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
  const dialog = useRef<HTMLDialogElement>(null);
  const loginId = useRef("");
  const [events, setEvents] = useState<VendorLoginEvent[]>([]);
  const [answer, setAnswer] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    dialog.current?.showModal();
    const off = window.modera.vendorAccounts.onEvent((event) => {
      if (
        event.vendorId !== vendor.id ||
        (loginId.current && event.loginId !== loginId.current)
      )
        return;
      setEvents((current) => [...current, event]);
      if (event.type === "promptCancelled") setAnswer("");
      if (event.type === "error") setError(event.message);
      if (event.type === "done") void onDone();
    });
    void window.modera.vendorAccounts
      .start(vendor.id)
      .then((result) => {
        if (!active) void window.modera.vendorAccounts.cancel(result.loginId);
        else loginId.current = result.loginId;
      })
      .catch((cause) => {
        if (active) setError(String(cause));
      });
    return () => {
      active = false;
      off();
      if (loginId.current)
        void window.modera.vendorAccounts.cancel(loginId.current);
    };
  }, [vendor.id]);
  const latestPrompt = [...events]
    .reverse()
    .find((event) => event.type === "prompt") as
    Extract<VendorLoginEvent, { type: "prompt" }> | undefined;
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
    Extract<VendorLoginEvent, { type: "authUrl" }> | undefined;
  const deviceCode = [...events]
    .reverse()
    .find((event) => event.type === "deviceCode") as
    Extract<VendorLoginEvent, { type: "deviceCode" }> | undefined;
  async function submit() {
    if (!latestPrompt || !answer.trim() || busy) return;
    setBusy(true);
    try {
      await window.modera.vendorAccounts.respond(
        loginId.current,
        latestPrompt.promptId,
        answer.trim(),
      );
      setAnswer("");
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog ref={dialog} className="vendor-login-dialog" onCancel={onClose}>
      <header>
        <div>
          <small>{zh ? "厂商账户" : "Vendor account"}</small>
          <h2>{vendor.name}</h2>
        </div>
        <button
          type="button"
          aria-label={zh ? "关闭" : "Close"}
          onClick={onClose}
        >
          <X size={17} />
        </button>
      </header>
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
              <select
                id="vendor-login-answer"
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
              >
                <option value="">{zh ? "请选择" : "Select"}</option>
                {latestPrompt.options?.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="vendor-login-answer"
                type={
                  latestPrompt.promptType === "secret" ? "password" : "text"
                }
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void submit();
                  }
                }}
              />
            )}
            <button
              type="button"
              className="primary-button"
              disabled={!answer.trim() || busy}
              onClick={() => void submit()}
            >
              {zh ? "继续" : "Continue"}
            </button>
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
        {error && (
          <p role="alert" className="form-status error">
            {error}
          </p>
        )}
      </div>
      <footer>
        <button type="button" onClick={onClose}>
          {done ? (zh ? "完成" : "Done") : zh ? "取消" : "Cancel"}
        </button>
      </footer>
    </dialog>
  );
}

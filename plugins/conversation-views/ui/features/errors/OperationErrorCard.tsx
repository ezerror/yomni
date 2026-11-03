import { useApplicationServices } from "@anypal/plugin-sdk/application-clients";
import { useApplicationPlatform } from "@anypal/plugin-sdk/application-react-context";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { operationErrorNotice, unwrapHostResult } from "@anypal/contracts";
import {
  OPERATION_ERROR_EVENT,
  type OperationFailure,
} from "./operation-error-events";
import "./operation-errors.css";

export function OperationErrorCard({
  cause,
  projectId,
  onRetry,
  onClose,
  floating = false,
}: OperationFailure & {
  onRetry?: (() => void) | undefined;
  onClose?: (() => void) | undefined;
  floating?: boolean;
}) {
  const platform = useApplicationPlatform();
  const services = useApplicationServices();
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [recoveryError, setRecoveryError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [canRelocate, setCanRelocate] = useState(false);
  const notice = operationErrorNotice(recoveryError ?? cause, i18n.language);
  useEffect(() => {
    setRecoveryError(undefined);
  }, [cause]);
  useEffect(() => {
    let alive = true;
    setCanRelocate(false);
    if (projectId && notice.kind === "missing")
      void services.projects
        .list()
        .then((snapshot) => {
          if (alive)
            setCanRelocate(
              snapshot.items.some(
                (item) => item.id === projectId && item.source === "local",
              ),
            );
        })
        .catch(() => {});
    return () => {
      alive = false;
    };
  }, [projectId, notice.kind, services]);
  const relocate = async () => {
    if (!projectId || busy) return;
    setBusy(true);
    try {
      const [path] = await platform.dialogs.pickPaths({ kind: "directory" });
      if (!path) return;
      await services.projects.relocate(projectId, path);
      onClose?.();
      onRetry?.();
    } catch (error) {
      console.warn("Project relocation failed", error);
      setRecoveryError(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className={`operation-error-card${floating ? " floating" : ""}`}
      role="alert"
      aria-live="polite"
    >
      <div className="operation-error-heading">
        <strong>{notice.title}</strong>
        {onClose && (
          <button
            className="operation-error-dismiss"
            aria-label={zh ? "关闭提示" : "Dismiss"}
            onClick={onClose}
          >
            ×
          </button>
        )}
      </div>
      <p>{notice.description}</p>
      <div className="operation-error-actions">
        {canRelocate && (
          <button disabled={busy} onClick={() => void relocate()}>
            {zh ? "重新选择文件夹" : "Choose folder"}
          </button>
        )}
        {onRetry && (
          <button disabled={busy} onClick={onRetry}>
            {zh ? "重试" : "Retry"}
          </button>
        )}
      </div>
    </section>
  );
}

export function OperationErrorOverlay() {
  const [failure, setFailure] = useState<OperationFailure>();
  useEffect(() => {
    const accept = (event: Event) =>
      setFailure((event as CustomEvent<OperationFailure>).detail);
    window.addEventListener(OPERATION_ERROR_EVENT, accept);
    return () => window.removeEventListener(OPERATION_ERROR_EVENT, accept);
  }, []);
  return failure
    ? createPortal(
        <OperationErrorCard
          {...failure}
          floating
          onClose={() => setFailure(undefined)}
        />,
        document.body,
      )
    : null;
}

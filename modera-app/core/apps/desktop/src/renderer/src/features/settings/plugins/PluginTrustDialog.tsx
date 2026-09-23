import { ExtensionPoints } from "./ExtensionPoints";
import { useEffect, useRef } from "react";
import { ShieldCheck, X } from "lucide-react";
import { localizeMetadata, type PluginManifest } from "@modera/contracts";
import { useTranslation } from "react-i18next";

export function PluginTrustDialog({
  manifest,
  project,
  busy,
  onCancel,
  onConfirm,
}: {
  manifest: PluginManifest;
  project: boolean;
  busy: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  const { t, i18n } = useTranslation("core");
  const ref = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const item = localizeMetadata(manifest, i18n.language);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    if (!busy) cancelRef.current?.focus();
  }, [busy]);
  return (
    <dialog
      ref={ref}
      className="plugin-trust-dialog"
      aria-labelledby="plugin-trust-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
    >
      <header>
        <ShieldCheck size={24} />
        <h2 id="plugin-trust-title">{t("trust.title", { name: item.name })}</h2>
        <button
          aria-label={t("trust.cancel")}
          disabled={busy}
          onClick={onCancel}
        >
          <X size={18} />
        </button>
      </header>
      <p className="trust-meta">
        {item.author ?? item.id} · {item.version} ·{" "}
        {t(project ? "trust.project" : "trust.global")}
      </p>
      {item.description && <p>{item.description}</p>}
      <ExtensionPoints manifest={item} />
      <h3>{t("trust.permissions")}</h3>
      <ul>
        {item.permissions.length ? (
          item.permissions.map((permission) => (
            <li key={permission}>
              <span>{t(`trust.${permission}`)}</span>
              <code>{permission}</code>
            </li>
          ))
        ) : (
          <li>{t("trust.none")}</li>
        )}
      </ul>
      <p className="trust-warning">{t("trust.warning")}</p>
      <footer>
        <button ref={cancelRef} autoFocus disabled={busy} onClick={onCancel}>
          {t("trust.cancel")}
        </button>
        <button
          className="extension-primary"
          disabled={busy}
          onClick={onConfirm}
        >
          {t("trust.confirm")}
        </button>
      </footer>
    </dialog>
  );
}

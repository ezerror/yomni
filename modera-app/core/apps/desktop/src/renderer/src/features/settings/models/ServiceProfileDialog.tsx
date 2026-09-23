import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SlidersHorizontal, Plug, X, Check } from "lucide-react";
import type { ModelProfile } from "@modera/contracts";
import { ServiceModelsEditor } from "./ServiceModelsEditor";
import { ServiceProfileFields } from "./ServiceProfileFields";
import {
  selectedModelIds,
  useServiceProfileForm,
} from "./useServiceProfileForm";

export function ServiceProfileDialog({
  profile,
  onClose,
  onSaved,
}: {
  profile: ModelProfile | null;
  onClose(): void;
  onSaved(close: boolean): Promise<void>;
}) {
  const { t } = useTranslation("core");
  const editor = useServiceProfileForm(profile, onSaved);
  const [advanced, setAdvanced] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      className="model-service-dialog"
      ref={dialog}
      aria-labelledby="service-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!editor.busy) onClose();
      }}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void editor.save();
        }}
      >
        <header className="service-dialog-header">
          <span className="general-setting-icon">
            <Plug size={21} />
          </span>
          <div className="service-dialog-title">
            <h2 id="service-dialog-title">
              {t(profile ? "api.editTitle" : "api.add")}
            </h2>
            <p>{t("models.editorHelp")}</p>
          </div>
          <button
            type="button"
            aria-label={t("models.closeEditor")}
            disabled={editor.busy}
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        <fieldset className="service-dialog-body" disabled={editor.busy}>
          <section className="service-connection-card">
            <header className="service-section-heading">
              <h3>{t("models.connection")}</h3>
              <button
                type="button"
                aria-expanded={advanced}
                onClick={() => setAdvanced(!advanced)}
              >
                <SlidersHorizontal size={14} />
                {t("models.advanced")}
              </button>
            </header>
            <ServiceProfileFields editor={editor} advanced={advanced} />
          </section>
          {editor.status && (
            <p
              className={`service-status ${editor.error ? "error" : ""}`}
              role={editor.error ? "alert" : "status"}
            >
              {editor.status}
            </p>
          )}
          <ServiceModelsEditor editor={editor} />
        </fieldset>
        <footer className="service-dialog-footer">
          <span className="service-selection-count">
            <Check size={14} />
            {t("models.enabledCount", {
              count: selectedModelIds(editor.form.models).length,
            })}
          </span>
          <div className="service-dialog-actions">
            <button type="button" disabled={editor.busy} onClick={onClose}>
              {t("settings.cancel")}
            </button>
            <button
              type="submit"
              className="service-save"
              disabled={editor.busy}
            >
              {t("models.saveService")}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  );
}

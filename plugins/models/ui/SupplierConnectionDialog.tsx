import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import {
  ModelSuppliersClient,
  type ModelSupplierSnapshot,
} from "@yomni/plugin-sdk/model-profiles";
import { Button, Input } from "@yomni/ui/primitives";
import { Dialog, DialogNotice } from "@yomni/ui/dialog";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { HarnessField } from "./HarnessField";
import { ServiceProfileFields } from "./ServiceProfileFields";
import { useServiceProfileForm } from "./useServiceProfileForm";

export function SupplierConnectionDialog({
  supplier,
  onClose,
  onSaved,
}: {
  supplier: ModelSupplierSnapshot;
  onClose(): void;
  onSaved(): Promise<void>;
}) {
  const services = useApplicationServices();
  const { t } = useTranslation("core");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const editor = useServiceProfileForm(supplier.profile, async () => {
    await onSaved();
    onClose();
  });
  async function save() {
    if (busy || editor.busy) return;
    if (supplier.kind === "api") {
      await editor.save();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await new ModelSuppliersClient(services).configure(supplier, {
        name: editor.form.name,
        defaultHarness: editor.form.defaultHarness || null,
      });
      await onSaved();
      onClose();
    } catch {
      setError(t("suppliers.updateFailed"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      title={t("suppliers.connectionSettings")}
      className="supplier-connection-dialog"
      icon={
        <ModelBrandIcon model={supplier.profile.providerId ?? ""} size={22} />
      }
      onOpenChange={(open) => {
        if (!open && !busy && !editor.busy) onClose();
      }}
      footer={
        <>
          <Button
            variant="quiet"
            disabled={busy || editor.busy}
            onClick={onClose}
          >
            {t("settings.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={busy || editor.busy}
            onClick={() => void save()}
          >
            {t("settings.save")}
          </Button>
        </>
      }
    >
      <fieldset
        className="model-service-editor-fields"
        disabled={busy || editor.busy}
      >
        {supplier.kind === "api" ? (
          <>
            <Input
              label={t("suppliers.displayName")}
              value={editor.form.name}
              onChange={(v) => editor.update("name", v)}
            />
            <ServiceProfileFields
              editor={editor}
              advanced={advanced}
              lockProvider
            />
            <Button
              variant="quiet"
              size="small"
              aria-expanded={advanced}
              onClick={() => setAdvanced(!advanced)}
            >
              {t("models.advanced")}
            </Button>
          </>
        ) : (
          <>
            <Input
              label={t("suppliers.displayName")}
              value={editor.form.name}
              onChange={(v) => editor.update("name", v)}
            />
            <dl className="supplier-connection-facts">
              <div>
                <dt>{t("suppliers.account")}</dt>
                <dd>{supplier.identity || t("suppliers.signInRequired")}</dd>
              </div>
              <div>
                <dt>{t("suppliers.authentication")}</dt>
                <dd>
                  {t(
                    supplier.kind === "subscription"
                      ? "suppliers.cliAccount"
                      : "suppliers.accountLogin",
                  )}
                </dd>
              </div>
            </dl>
            <HarnessField
              options={editor.harnesses}
              value={editor.form.defaultHarness}
              onChange={(v) => editor.update("defaultHarness", v)}
            />
          </>
        )}
      </fieldset>
      {(error || editor.error) && (
        <DialogNotice tone="error">
          {error || t("suppliers.updateFailed")}
        </DialogNotice>
      )}
    </Dialog>
  );
}

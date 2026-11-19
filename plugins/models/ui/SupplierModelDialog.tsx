import { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  ModelSupplierSnapshot,
  ModelSupplierSettings,
} from "@yomni/contracts/model-profiles";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { DialogNotice } from "@yomni/ui/dialog";
import { ModelServiceDialog } from "./ModelServiceDialog";
import { ServiceModelDetail } from "./ServiceModelDetail";
import {
  useServiceProfileForm,
  selectedModelIds,
} from "./useServiceProfileForm";

/** One model transaction for every authentication source. */
export function SupplierModelDialog({
  supplier,
  model,
  onClose,
  onSave,
}: {
  supplier: ModelSupplierSnapshot;
  model: string;
  onClose(): void;
  onSave(settings: ModelSupplierSettings): Promise<void>;
}) {
  const { t } = useTranslation("core");
  const editor = useServiceProfileForm(supplier.profile, async () => {});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await onSave({
        modelConfigurations: editor.form.modelConfigurations,
        modelBudgets: editor.form.modelBudgets,
        models: selectedModelIds(editor.form.models),
      });
      onClose();
    } catch {
      setError(t("suppliers.updateFailed"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ModelServiceDialog
      title={
        editor.form.modelConfigurations[model]?.alias ||
        supplier.profile.modelCatalog?.[model]?.name ||
        model
      }
      description={supplier.profile.name}
      icon={
        <ModelBrandIcon
          model={supplier.profile.providerId ?? model}
          size={22}
        />
      }
      busy={busy}
      onClose={onClose}
      onSave={() => void save()}
      saveLabel={t("suppliers.saveModel")}
      className="model-profile-editor model-profile-detail supplier-model-dialog"
    >
      <ServiceModelDetail
        id={model}
        editor={editor}
        catalogModel={supplier.profile.modelCatalog?.[model]}
        showProtocol={supplier.kind === "api"}
      />
      {error && <DialogNotice tone="error">{error}</DialogNotice>}
    </ModelServiceDialog>
  );
}

import { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  VendorAccount,
  VendorModel,
} from "@yomni/contracts/model-accounts";
import type { ModelConfiguration, ModelRuntimeBudget } from "@yomni/contracts";
import { ModelButton } from "@yomni/ui/model-controls";
import { ModelConfigurationFields } from "./ModelConfigurationFields";
import { Input } from "@yomni/ui/primitives";

export function AccountModelEditor({
  account,
  model,
  busy,
  onSave,
  onClose,
}: {
  account: VendorAccount;
  model: VendorModel;
  busy: boolean;
  onSave(
    configuration: ModelConfiguration,
    budget: ModelRuntimeBudget,
  ): Promise<void>;
  onClose(): void;
}) {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [configuration, setConfiguration] = useState<ModelConfiguration>(
    account.modelConfigurations?.[model.id] ?? {},
  );
  const [budget, setBudget] = useState<ModelRuntimeBudget>(
    account.modelBudgets?.[model.id] ?? {},
  );
  return (
    <section
      className="model-edit-inline"
      aria-label={zh ? "编辑订阅模型" : "Edit subscription model"}
    >
      <fieldset
        disabled={busy}
        style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
      >
        <div className="model-edit-utilities">
          <ModelButton
            variant="quiet"
            size="small"
            onClick={() => {
              setConfiguration({});
              setBudget({});
            }}
          >
            {zh ? "恢复默认" : "Reset"}
          </ModelButton>
          <ModelButton variant="quiet" size="small" onClick={onClose}>
            {zh ? "取消" : "Cancel"}
          </ModelButton>
          <ModelButton
            variant="primary"
            size="small"
            onClick={() => void onSave(configuration, budget)}
          >
            {zh ? "保存" : "Save"}
          </ModelButton>
        </div>
        <ModelConfigurationFields
          value={configuration}
          onChange={setConfiguration}
          catalogModel={{
            id: model.id,
            name: model.name,
            providerId: account.vendorId,
            providerName: account.vendorName,
            input: model.supportsImages ? ["text", "image"] : ["text"],
            output: ["text"],
            reasoningEfforts: model.reasoningEfforts,
          }}
        />
        <div className="model-budget-fields">
          <div className="model-budget-grid">
            <Input
              type="number"
              min={1}
              max={2000000}
              label={zh ? "上下文窗口" : "Context window"}
              value={budget.contextWindowTokens ?? ""}
              placeholder={String(model.contextWindow)}
              onChange={(value) =>
                setBudget((previous) => {
                  const next = { ...previous };
                  if (value) next.contextWindowTokens = Number(value);
                  else delete next.contextWindowTokens;
                  return next;
                })
              }
            />
            <Input
              type="number"
              min={1}
              max={2000000}
              label={zh ? "最大输出 token" : "Maximum output tokens"}
              value={budget.maxOutputTokens ?? ""}
              placeholder={String(model.maxTokens)}
              onChange={(value) =>
                setBudget((previous) => {
                  const next = { ...previous };
                  if (value) next.maxOutputTokens = Number(value);
                  else delete next.maxOutputTokens;
                  return next;
                })
              }
            />
          </div>
        </div>
      </fieldset>
    </section>
  );
}

import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type {
  VendorAccount,
  VendorModel,
} from "@yomni/contracts/model-accounts";
import type { ModelConfiguration, ModelRuntimeBudget } from "@yomni/contracts";
import { Check, RotateCcw, X } from "@yomni/ui/icons";
import { ModelButton } from "@yomni/ui/model-controls";
import { ModelConfigurationFields } from "./ModelConfigurationFields";
import { Input } from "@yomni/ui/primitives";

export function AccountModelEditor({
  account,
  model,
  busy,
  onSave,
  onClose,
  renderHeader,
  onDirtyChange,
}: {
  account: VendorAccount;
  model: VendorModel;
  busy: boolean;
  onSave(
    configuration: ModelConfiguration,
    budget: ModelRuntimeBudget,
  ): Promise<void>;
  onClose(): void;
  renderHeader(actions: ReactNode): ReactNode;
  onDirtyChange(value: boolean): void;
}) {
  const { i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const [configuration, setConfiguration] = useState<ModelConfiguration>(
    account.modelConfigurations?.[model.id] ?? {},
  );
  const [budget, setBudget] = useState<ModelRuntimeBudget>(
    account.modelBudgets?.[model.id] ?? {},
  );
  useEffect(() => {
    onDirtyChange(
      JSON.stringify(configuration) !==
        JSON.stringify(account.modelConfigurations?.[model.id] ?? {}) ||
        JSON.stringify(budget) !==
          JSON.stringify(account.modelBudgets?.[model.id] ?? {}),
    );
  }, [configuration, budget]);
  useEffect(() => () => onDirtyChange(false), []);
  const actions = (
    <>
      <ModelButton
        variant="outline"
        size="small"
        disabled={busy}
        onClick={() => {
          setConfiguration({});
          setBudget({});
        }}
      >
        <RotateCcw size={13} />
        {zh ? "重置" : "Reset"}
      </ModelButton>
      <ModelButton
        variant="quiet"
        size="icon"
        disabled={busy}
        aria-label={zh ? "取消" : "Cancel"}
        title={zh ? "取消" : "Cancel"}
        onClick={onClose}
      >
        <X size={14} />
      </ModelButton>
      <ModelButton
        variant="primary"
        size="small"
        disabled={busy}
        onClick={() => void onSave(configuration, budget)}
      >
        <Check size={13} />
        {zh ? "保存" : "Save"}
      </ModelButton>
    </>
  );
  return (
    <>
      {renderHeader(actions)}
      <section
        className="model-edit-inline"
        aria-label={zh ? "编辑订阅模型" : "Edit subscription model"}
      >
        <fieldset
          disabled={busy}
          style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
        >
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
    </>
  );
}

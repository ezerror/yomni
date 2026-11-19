import { useTranslation } from "react-i18next";
import { Input } from "@yomni/ui/primitives";
import { ModelButton as Button } from "@yomni/ui/model-controls";
import { ModelManagementRow } from "@yomni/ui/model-controls";
import type { CatalogModel } from "@yomni/contracts";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { ModelBudgetFields } from "./ModelBudgetFields";
import { ModelConfigurationFields } from "./ModelConfigurationFields";
import type { useServiceProfileForm } from "./useServiceProfileForm";

interface Props {
  id: string;
  catalogSupportsImages?: boolean | undefined;
  catalogModel?: CatalogModel | undefined;
  editor: ReturnType<typeof useServiceProfileForm>;
  enabled: boolean;
  expanded: boolean;
  onToggle(enabled: boolean): void;
  onExpand(): void;
  onRemove(): void;
}
export function ServiceModelRow({
  id,
  catalogSupportsImages,
  catalogModel,
  editor,
  enabled,
  expanded,
  onToggle,
  onExpand,
  onRemove,
}: Props) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const configuration = editor.form.modelConfigurations[id];
  const context =
    editor.form.modelBudgets[id]?.contextWindowTokens ??
    catalogModel?.contextWindow;
  return (
    <>
      <ModelManagementRow
        id={id}
        name={configuration?.alias || catalogModel?.name || id}
        icon={<ModelBrandIcon model={id} size={18} />}
        disabled={editor.busy}
        enabled={enabled}
        onEnabledChange={onToggle}
        onEdit={onExpand}
        expanded={expanded}
        editLabel={zh ? "编辑模型" : "Edit model"}
        metadata={
          <>
            {context ? (
              <span>
                {new Intl.NumberFormat("en", {
                  notation: "compact",
                  maximumFractionDigits: 1,
                }).format(context)}
              </span>
            ) : null}
            {configuration?.defaultReasoningEffort && (
              <span>
                {t(`model.reasoning.${configuration.defaultReasoningEffort}`)}
              </span>
            )}
          </>
        }
      />
      {expanded && (
        <ModelEditor
          {...{
            id,
            catalogSupportsImages,
            catalogModel,
            editor,
            onExpand,
            onRemove,
          }}
        />
      )}
    </>
  );
}
function ModelEditor({
  id,
  catalogSupportsImages,
  catalogModel,
  editor,
  onExpand,
  onRemove,
}: Omit<Props, "expanded" | "enabled" | "onToggle">) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const configuration = editor.form.modelConfigurations[id] ?? {};
  const setConfiguration = (value: typeof configuration) =>
    editor.update("modelConfigurations", {
      ...editor.form.modelConfigurations,
      [id]: value,
    });
  return (
    <section
      className="model-edit-inline"
      aria-label={zh ? "编辑模型" : "Edit model"}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onExpand();
        }
      }}
    >
      {editor.form.purpose === "embedding" ? (
        <Input
          label={t("models.alias")}
          value={configuration.alias ?? ""}
          onChange={(alias) => setConfiguration({ ...configuration, alias })}
        />
      ) : (
        <>
          <ModelConfigurationFields
            value={configuration}
            catalogSupportsImages={catalogSupportsImages}
            catalogModel={catalogModel}
            onChange={setConfiguration}
          />
          <ModelBudgetFields
            form={editor.form}
            model={id}
            onChange={(value) => editor.update("modelBudgets", value)}
          />
        </>
      )}
      <div className="model-edit-utilities">
        <Button
          variant="quiet"
          size="small"
          onClick={() => {
            setConfiguration({});
            const next = { ...editor.form.modelBudgets };
            delete next[id];
            editor.update("modelBudgets", next);
          }}
        >
          {t("models.resetOverrides")}
        </Button>
        <Button
          variant="quiet"
          disabled={editor.busy}
          onClick={() => void editor.test(id)}
        >
          {t("models.test")}
        </Button>
        <Button variant="quiet" onClick={onRemove}>
          {t("models.remove", { model: id })}
        </Button>
        <Button variant="quiet" size="small" onClick={onExpand}>
          {zh ? "收起" : "Collapse"}
        </Button>
      </div>
    </section>
  );
}

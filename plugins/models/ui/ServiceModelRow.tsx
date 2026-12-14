import { useTranslation } from "react-i18next";
import { Input } from "@yomni/ui/primitives";
import { ModelButton as Button } from "@yomni/ui/model-controls";
import {
  ModelCatalogLimits,
  ModelGlyph,
  ModelManagementRow,
} from "@yomni/ui/model-controls";
import type { CatalogModel } from "@yomni/contracts";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { RotateCcw, Play, Trash2 } from "@yomni/ui/icons";
import { ModelBudgetFields } from "./ModelBudgetFields";
import { ModelConfigurationFields } from "./ModelConfigurationFields";
import { ModelHarnessFields } from "./ModelHarnessFields";
import type { useServiceProfileForm } from "./useServiceProfileForm";

interface Props {
  refined?: boolean;
  index: number;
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
  refined = false,
  index,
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
        catalog={refined}
        position={index}
        name={configuration?.alias || catalogModel?.name || id}
        icon={
          refined ? (
            <ModelGlyph i={index} />
          ) : (
            <ModelBrandIcon
              model={
                editor.form.purpose === "embedding"
                  ? editor.form.providerId
                  : id
              }
              size={18}
            />
          )
        }
        disabled={editor.busy}
        enabled={enabled}
        onEnabledChange={onToggle}
        onEdit={onExpand}
        expanded={expanded}
        editLabel={zh ? "编辑模型" : "Edit model"}
        actions={
          expanded ? (
            <>
              <Button
                variant="outline"
                size="small"
                disabled={editor.busy}
                onClick={() => {
                  editor.update("modelConfigurations", {
                    ...editor.form.modelConfigurations,
                    [id]: {},
                  });
                  const budgets = { ...editor.form.modelBudgets };
                  delete budgets[id];
                  editor.update("modelBudgets", budgets);
                }}
              >
                <RotateCcw size={13} />
                {zh ? "重置" : "Reset"}
              </Button>
              <Button
                variant="outline"
                size="small"
                disabled={editor.busy}
                onClick={() => void editor.test(id)}
              >
                <Play size={13} />
                {zh ? "测试" : "Test"}
              </Button>
              <Button
                variant="outline"
                size="small"
                disabled={editor.busy}
                onClick={onRemove}
              >
                <Trash2 size={13} />
                {zh ? "移除" : "Remove"}
              </Button>
            </>
          ) : undefined
        }
        metadata={
          refined ? (
            <ModelCatalogLimits
              locale={zh ? "zh" : "en"}
              context={context}
              output={
                editor.form.modelBudgets[id]?.maxOutputTokens ??
                catalogModel?.maxOutputTokens
              }
            />
          ) : (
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
          )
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
}: Omit<Props, "index" | "expanded" | "enabled" | "onToggle">) {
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
          <ModelHarnessFields
            model={id}
            protocol={editor.form.protocol}
            baseUrl={editor.form.baseUrl}
            harnesses={editor.harnesses}
            busy={editor.busy}
            onTest={(harness) => void editor.test(id, harness)}
            value={configuration}
            onChange={setConfiguration}
          />
        </>
      )}
    </section>
  );
}

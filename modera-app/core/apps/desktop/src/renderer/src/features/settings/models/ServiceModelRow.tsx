import { Pencil, Plug, Trash2, RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ModelBrandIcon } from "../../../components/ModelBrandIcon";
import { ModelBudgetFields } from "./ModelBudgetFields";
import { ModelConfigurationFields } from "./ModelConfigurationFields";
import type { useServiceProfileForm } from "./useServiceProfileForm";

interface Props {
  id: string;
  editor: ReturnType<typeof useServiceProfileForm>;
  enabled: boolean;
  expanded: boolean;
  onToggle(enabled: boolean): void;
  onExpand(): void;
  onRemove(): void;
}
export function ServiceModelRow({
  id,
  editor,
  enabled,
  expanded,
  onToggle,
  onExpand,
  onRemove,
}: Props) {
  const { t } = useTranslation("core");
  const { form, update } = editor;
  return (
    <article data-model-id={id} className={`service-model-card ${enabled ? "is-enabled" : ""}`}>
      <header>
        <span className="service-model-glyph">
          <ModelBrandIcon model={id} size={20} />
        </span>
        <button
          type="button"
          className="service-model-expand"
          aria-label={id}
          aria-expanded={expanded}
          onClick={onExpand}
        >
          <span>
            <strong>{form.modelConfigurations[id]?.alias || id}</strong>
            {form.modelConfigurations[id]?.alias && <small>{id}</small>}
          </span>
          <Pencil size={15} />
        </button>
        <button type="button" aria-label={t("models.resetOverrides")} title={t("models.resetOverrides")} onClick={() => {
          const configurations = { ...form.modelConfigurations };
          const budgets = { ...form.modelBudgets };
          delete configurations[id];
          delete budgets[id];
          update("modelConfigurations", configurations);
          update("modelBudgets", budgets);
        }}><RotateCcw size={15} /></button>
        <button type="button" aria-label={t("models.test")} title={t("models.test")} onClick={() => void editor.test(id)}><Plug size={15} /></button>
        <button type="button" aria-label={t("models.remove", { model: id })} title={t("models.remove", { model: id })} onClick={onRemove}><Trash2 size={15} /></button>
        <input
          className="service-model-switch"
          type="checkbox"
          aria-label={id}
          checked={enabled}
          onChange={(e) => onToggle(e.target.checked)}
        />
      </header>
      {expanded && (
        <div className="service-model-details">
          <ModelConfigurationFields
            value={
              Object.hasOwn(form.modelConfigurations, id)
                ? form.modelConfigurations[id]!
                : {}
            }
            onChange={(v) =>
              update("modelConfigurations", {
                ...form.modelConfigurations,
                [id]: v,
              })
            }
          />
          <ModelBudgetFields
            form={form}
            model={id}
            onChange={(v) => update("modelBudgets", v)}
          />
        </div>
      )}
    </article>
  );
}

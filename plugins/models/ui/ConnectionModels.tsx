import { useState } from "react";
import { Plus } from "@yomni/ui/icons";
import { isImeComposing } from "@yomni/ui/primitives";
import { useTranslation } from "react-i18next";
import type { AgentModel } from "@yomni/contracts";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";

export function ConnectionModels({
  models,
  selected,
  manual,
  onChange,
  available,
  onAdd,
}: {
  models: readonly AgentModel[];
  selected: readonly string[];
  manual: boolean;
  available: readonly string[];
  onAdd(id: string): void;
  onChange(models: string[]): void;
}) {
  const { t } = useTranslation("core");
  const [draft, setDraft] = useState("");
  const [adding, setAdding] = useState(false);
  const options = new Map(models.map((m) => [m.id, m.name]));
  for (const id of [...selected, ...available])
    if (!options.has(id)) options.set(id, id);
  function add() {
    const id = draft.trim();
    if (!id) return;
    onAdd(id);
    setDraft("");
  }
  return (
    <section>
      <header className="service-section-heading">
        <h3>{t("api.models")}</h3>
        {manual && (
          <button
            type="button"
            aria-expanded={adding}
            onClick={() => setAdding((value) => !value)}
          >
            <Plus size={14} />
            {t("models.addModel")}
          </button>
        )}
      </header>
      <p className="settings-description">
        {t(manual ? "connections.manualHint" : "connections.modelsHint")}
      </p>
      {manual && adding && (
        <div className="connection-model-entry">
          <input
            autoFocus
            aria-label={t("connections.modelId")}
            placeholder={t("connections.modelId")}
            value={draft}
            maxLength={200}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e.nativeEvent)) return;
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setAdding(false);
              }
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
          />
          <button type="button" disabled={!draft.trim()} onClick={add}>
            <Plus size={14} />
            {t("models.addModel")}
          </button>
        </div>
      )}
      {[...options].map(([id, name]) => (
        <label className="service-check connection-model-option" key={id}>
          <input
            type="checkbox"
            checked={selected.includes(id)}
            onChange={(e) =>
              onChange(
                e.target.checked
                  ? [...selected, id]
                  : selected.filter((value) => value !== id),
              )
            }
          />
          <ModelBrandIcon model={id} size={16} />
          {name}
          {name !== id && <small>{id}</small>}
        </label>
      ))}
    </section>
  );
}

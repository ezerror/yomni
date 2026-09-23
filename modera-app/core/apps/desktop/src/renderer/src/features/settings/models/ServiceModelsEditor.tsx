import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, RefreshCw, Search } from "lucide-react";
import { ServiceModelRow } from "./ServiceModelRow";
import { useModelCatalog } from "./useModelCatalog";
import {
  selectedModelIds,
  type useServiceProfileForm,
} from "./useServiceProfileForm";

export function ServiceModelsEditor({
  editor,
}: {
  editor: ReturnType<typeof useServiceProfileForm>;
}) {
  const { t } = useTranslation("core");
  const { catalog } = useModelCatalog();
  const { form, update } = editor;
  const [query, setQuery] = useState("");
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [adding, setAdding] = useState(false);
  const [located, setLocated] = useState<{ id: string } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const [custom, setCustom] = useState("");
  const [expanded, setExpanded] = useState("");
  const models = selectedModelIds(form.models);
  const known =
    catalog?.models.filter(
      (m) => m.providerId === form.providerId && m.output.includes("text"),
    ) ?? [];
  const candidates = [
    ...new Set([...models, ...form.availableModels]),
  ].filter(
    (id) =>
      (!enabledOnly || models.includes(id)) &&
      `${id} ${known.find((m) => m.id === id)?.name ?? ""} ${form.modelConfigurations[id]?.alias ?? ""}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  function toggle(id: string, enabled: boolean) {
    update(
      "models",
      (enabled ? [...models, id] : models.filter((m) => m !== id)).join("\n"),
    );
    setExpanded(enabled ? id : "");
  }
  useEffect(() => {
    if (!located) return;
    const row = Array.from(list.current?.querySelectorAll<HTMLElement>("[data-model-id]") ?? []).find(el => el.dataset.modelId === located.id);
    row?.scrollIntoView({ block: "nearest", behavior: "instant" });
    row?.querySelector<HTMLButtonElement>(".service-model-expand")?.focus({ preventScroll: true });
    row?.classList.remove("model-located");
    if (row) { void row.offsetWidth; row.classList.add("model-located"); }
    const timer = setTimeout(() => row?.classList.remove("model-located"), 1400);
    return () => clearTimeout(timer);
  }, [located]);
  function cancelAdd() {
    setAdding(false);
    setCustom("");
    addTrigger.current?.focus();
  }
  function addCustom(value = custom) {
    const id = value.trim();
    if (!id || id.length > 200) return;
    // Finding an existing model must not change its enabled state.
    if (!form.availableModels.includes(id) && !models.includes(id)) {
      update("availableModels", [...form.availableModels, id]);
      toggle(id, true);
    }
    setExpanded(id);
    setEnabledOnly(false);
    setQuery("");
    setCustom("");
    setAdding(false);
    setLocated({ id });
  }
  return (
    <section
      className="service-model-section"
      aria-label={t("models.available")}
    >
      <header className="service-section-heading">
        <div>
          <h3>{t("api.models")}</h3>
          <p>{t("models.selectionHelp")}</p>
        </div>
        <div className="service-model-heading-actions">
        <button type="button" ref={addTrigger} aria-expanded={adding} onClick={() => setAdding(true)}><Plus size={14} />{t("models.addModel")}</button>
        <button
          type="button"
          className="service-fetch"
          onClick={() => void editor.fetchModels()}
        >
          <RefreshCw
            size={14}
            className={editor.busy ? "service-spinning" : ""}
          />
          {t("models.fetch")}
        </button>
        </div>
      </header>
      <div className="service-model-toolbar">
        <label className="service-search-field">
          <Search size={15} />
          <input
            aria-label={t("models.candidates")}
            placeholder={t("models.candidates")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="service-filter"
          aria-pressed={enabledOnly}
          onClick={() => setEnabledOnly(!enabledOnly)}
        >
          {t("models.enabledModels")}
          <span>{models.length}</span>
        </button>
      </div>
      {adding && <div className="service-custom-model">
        <label>
          {t("models.customId")}
          <div>
            <input
              autoFocus
              value={custom}
              maxLength={200}
              placeholder="my-model-id"
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); cancelAdd(); }
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  addCustom();
                }
              }}
            />
            <button type="button" disabled={!custom.trim()} onClick={() => addCustom()}>
              <Plus size={14} />
              {t("models.addModel")}
            </button>
            <button type="button" onClick={cancelAdd}>{t("settings.cancel")}</button>
          </div>
        </label>
      </div>}
      <div className="service-model-list" ref={list}>
        {candidates.map((id) => (
          <ServiceModelRow
            key={id}
            id={id}
            editor={editor}
            enabled={models.includes(id)}
            expanded={expanded === id}
            onToggle={(enabled) => toggle(id, enabled)}
            onExpand={() => setExpanded(expanded === id ? "" : id)}
            onRemove={() => {
              update("availableModels", form.availableModels.filter(m => m !== id));
              update("models", models.filter(m => m !== id).join("\n"));
              setExpanded("");
            }}
          />
        ))}
        {!candidates.length && (
          <div className="service-empty"><p>{t(models.length || form.availableModels.length || query ? "models.noCandidates" : "models.fetchHint")}</p>
            {query.trim() && query.trim().length <= 200 ? <button type="button" onClick={() => addCustom(query)}><Plus size={14} />{t("models.addSearchId", { id: query.trim() })}</button> : !form.availableModels.length && !models.length && <button type="button" onClick={() => setAdding(true)}><Plus size={14} />{t("models.customId")}</button>}
          </div>
        )}
      </div>
    </section>
  );
}

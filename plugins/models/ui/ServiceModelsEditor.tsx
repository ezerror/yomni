import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ListFilter, Plus, RefreshCw, Search } from "@yomni/ui/icons";
import { ModelCatalogHeader } from "@yomni/ui/model-controls";
import { Button, Input } from "@yomni/ui/primitives";
import { ModelCatalogToolbar } from "./ModelCatalogToolbar";
import { ServiceModelRow } from "./ServiceModelRow";
import { useModelCatalog } from "./useModelCatalog";
import {
  selectedModelIds,
  type useServiceProfileForm,
} from "./useServiceProfileForm";

// Radix checks Escape at document capture, before the input's React handler.
export function preserveModelInputEscape(event: KeyboardEvent): void {
  if (
    event
      .composedPath()
      .some(
        (target) =>
          target instanceof Element &&
          target.hasAttribute("data-model-add-input"),
      )
  )
    event.preventDefault();
}

export function ServiceModelsEditor({
  editor,
  refined = false,
  onCancel,
}: {
  editor: ReturnType<typeof useServiceProfileForm>;
  refined?: boolean;
  onCancel?(): void;
}) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const { catalog } = useModelCatalog(editor.form.purpose === "chat");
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
      (m) =>
        m.providerId === form.providerId &&
        (form.purpose === "embedding"
          ? m.output.includes("embedding")
          : m.output.includes("text")),
    ) ?? [];
  const allModels = [...new Set([...models, ...form.availableModels])];
  const candidates = allModels.filter(
    (id) =>
      (!enabledOnly || models.includes(id)) &&
      `${id} ${known.find((m) => m.id === id)?.name ?? ""} ${form.modelConfigurations[id]?.alias ?? ""}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  function toggle(id: string, enabled: boolean) {
    update(
      "models",
      (enabled ? [...models, id] : models.filter((m) => m !== id)).join("\n"),
    );
  }
  useEffect(() => {
    if (!located) return;
    const row = Array.from(
      list.current?.querySelectorAll<HTMLElement>("[data-model-id]") ?? [],
    ).find((el) => el.dataset.modelId === located.id);
    row?.scrollIntoView({ block: "nearest", behavior: "instant" });
    row
      ?.querySelector<HTMLButtonElement>(".yomni-model-card-title")
      ?.focus({ preventScroll: true });
    row?.classList.remove("model-located");
    if (row) {
      void row.offsetWidth;
      row.classList.add("model-located");
    }
    const timer = setTimeout(
      () => row?.classList.remove("model-located"),
      1400,
    );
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
    update("manualModels", [...new Set([...form.manualModels, id])]);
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
      className={`service-model-section${refined ? " service-model-section-refined" : ""}`}
      aria-label={t("models.available")}
    >
      {refined ? (
        <ModelCatalogToolbar
          count={allModels.length}
          query={query}
          onSearch={setQuery}
          enabledOnly={enabledOnly}
          onFilter={setEnabledOnly}
          disabled={editor.busy}
          refreshing={editor.discovering}
          adding={adding}
          addTrigger={addTrigger}
          onAdd={() => setAdding(true)}
          onRefresh={
            form.purpose === "chat"
              ? () => void editor.fetchModels()
              : undefined
          }
        >
          {editor.dirty && (
            <div className="model-draft-actions">
              <Button
                variant="quiet"
                size="small"
                disabled={editor.busy}
                onClick={onCancel}
              >
                {t("settings.cancel")}
              </Button>
              <Button
                variant="primary"
                size="small"
                aria-label={t("models.saveService")}
                loading={editor.busy}
                disabled={editor.busy}
                onClick={() => void editor.save(false)}
              >
                {zh ? "保存" : "Save"}
              </Button>
            </div>
          )}
        </ModelCatalogToolbar>
      ) : (
        <>
          <header className="service-section-heading">
            <div>
              <h3>
                {t(
                  form.purpose === "embedding"
                    ? "embeddingModels.models"
                    : "api.models",
                )}
              </h3>
            </div>
          </header>
          <div className="service-model-toolbar">
            <Input
              label={t("models.candidates")}
              hideLabel
              leftIcon={<Search size={15} />}
              placeholder={t("models.candidates")}
              value={query}
              onChange={setQuery}
            />
            <Button
              variant={enabledOnly ? "secondary" : "outline"}
              size="small"
              aria-label={t("models.enabledModels")}
              title={t("models.enabledModels")}
              className="service-filter"
              aria-pressed={enabledOnly}
              onClick={() => setEnabledOnly(!enabledOnly)}
            >
              <ListFilter size={15} />
              {t("models.enabledModels")}
              <span>{models.length}</span>
            </Button>
            <div className="service-model-heading-actions">
              <Button
                variant="quiet"
                size="small"
                aria-label={t("models.addModel")}
                ref={addTrigger}
                aria-expanded={adding}
                onClick={() => setAdding(true)}
              >
                <Plus size={14} />
                {t("models.addModel")}
              </Button>
              {form.purpose === "chat" && (
                <Button
                  variant="quiet"
                  size="small"
                  aria-label={t("models.fetch")}
                  className="service-fetch"
                  disabled={editor.busy}
                  aria-busy={editor.discovering || undefined}
                  onClick={() => void editor.fetchModels()}
                >
                  <RefreshCw size={14} />
                  {t("models.fetch")}
                </Button>
              )}
            </div>
          </div>
        </>
      )}
      {adding && (
        <div className="service-custom-model" data-model-add-input>
          <div>
            <div>
              <Input
                label={t("models.customId")}
                hideLabel
                autoFocus
                value={custom}
                maxLength={200}
                placeholder="my-model-id"
                onChange={setCustom}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    cancelAdd();
                  }
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    addCustom();
                  }
                }}
              />
              <Button
                variant="primary"
                disabled={!custom.trim()}
                onClick={() => addCustom()}
              >
                <Plus size={14} />
                {t("models.addModel")}
              </Button>
              <Button variant="quiet" onClick={cancelAdd}>
                {t("settings.cancel")}
              </Button>
            </div>
          </div>
        </div>
      )}
      <div
        className={
          refined ? "service-model-list studio-catalog" : "service-model-list"
        }
        ref={list}
      >
        {refined && <ModelCatalogHeader locale={zh ? "zh" : "en"} />}
        {candidates.map((id, index) => (
          <ServiceModelRow
            index={index}
            refined={refined}
            key={id}
            id={id}
            catalogModel={known.find((model) => model.id === id)}
            catalogSupportsImages={known
              .find((model) => model.id === id)
              ?.input.includes("image")}
            editor={editor}
            enabled={models.includes(id)}
            expanded={expanded === id}
            onToggle={(enabled) => toggle(id, enabled)}
            onExpand={() => setExpanded(expanded === id ? "" : id)}
            onRemove={() => {
              update(
                "availableModels",
                form.availableModels.filter((m) => m !== id),
              );
              update("models", models.filter((m) => m !== id).join("\n"));
              update(
                "manualModels",
                form.manualModels.filter((m) => m !== id),
              );
              setExpanded("");
            }}
          />
        ))}
        {!candidates.length && (
          <div className="service-empty">
            <p>
              {t(
                models.length || form.availableModels.length || query
                  ? "models.noCandidates"
                  : form.purpose === "embedding"
                    ? "embeddingModels.addHint"
                    : "models.fetchHint",
              )}
            </p>
            {query.trim() && query.trim().length <= 200 ? (
              <Button variant="outline" onClick={() => addCustom(query)}>
                <Plus size={14} />
                {t("models.addSearchId", { id: query.trim() })}
              </Button>
            ) : (
              !form.availableModels.length &&
              !models.length && (
                <Button variant="outline" onClick={() => setAdding(true)}>
                  <Plus size={14} />
                  {t("models.customId")}
                </Button>
              )
            )}
          </div>
        )}
      </div>
    </section>
  );
}

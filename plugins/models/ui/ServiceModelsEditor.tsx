import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, RefreshCw, Search } from "@yomni/ui/icons";
import { Button, Input } from "@yomni/ui/primitives";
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
}: {
  editor: ReturnType<typeof useServiceProfileForm>;
}) {
  const { t } = useTranslation("core");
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
  const candidates = [...new Set([...models, ...form.availableModels])].filter(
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
      className="service-model-section"
      aria-label={t("models.available")}
    >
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
        <div className="service-model-heading-actions">
          <Button
            variant="quiet"
            size="small"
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
              className="service-fetch"
              loading={editor.busy}
              onClick={() => void editor.fetchModels()}
            >
              <RefreshCw size={14} />
              {t("models.fetch")}
            </Button>
          )}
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
          className="service-filter"
          aria-pressed={enabledOnly}
          onClick={() => setEnabledOnly(!enabledOnly)}
        >
          {t("models.enabledModels")}
          <span>{models.length}</span>
        </Button>
      </div>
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
      <div className="service-model-list" ref={list}>
        {candidates.map((id) => (
          <ServiceModelRow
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

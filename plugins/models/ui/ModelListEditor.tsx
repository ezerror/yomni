import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Plus, RefreshCw, Search } from "@yomni/ui/icons";
import { Button, Input } from "@yomni/ui/primitives";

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

interface RowControls {
  enabled: boolean;
  expanded: boolean;
  onToggle(enabled: boolean): void;
  onExpand(): void;
}

export function ModelListEditor({
  models,
  available,
  searchName,
  onChange,
  onAdd,
  onCreate,
  onFetch,
  busy = false,
  embedding,
  row,
}: {
  models: readonly string[];
  available: readonly string[];
  searchName(id: string): string;
  onChange(models: string[]): void;
  onAdd?: ((id: string) => void) | undefined;
  onCreate?: ((id: string) => void) | undefined;
  onFetch?: (() => void) | undefined;
  busy?: boolean;
  embedding?: boolean;
  row(id: string, controls: RowControls): ReactNode;
}) {
  const { t } = useTranslation("core");
  const [query, setQuery] = useState("");
  const [enabledOnly, setEnabledOnly] = useState(false);
  const [adding, setAdding] = useState(false);
  const [located, setLocated] = useState<{ id: string } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const [custom, setCustom] = useState("");
  const [expanded, setExpanded] = useState("");
  const candidates = [...new Set([...models, ...available])].filter(
    (id) =>
      (!enabledOnly || models.includes(id)) &&
      [id, searchName(id)]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  function toggle(id: string, enabled: boolean) {
    onChange(enabled ? [...models, id] : models.filter((item) => item !== id));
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
    onAdd?.(id);
    // Finding an existing model must not change its enabled state.
    if (!available.includes(id) && !models.includes(id)) {
      if (onCreate) onCreate(id);
      else onChange([...models, id]);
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
          <h3>{t(embedding ? "embeddingModels.models" : "api.models")}</h3>
        </div>
        <div className="service-model-heading-actions">
          {(onAdd || onCreate) && (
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
          )}
          {onFetch && (
            <Button
              variant="quiet"
              size="small"
              className="service-fetch"
              loading={busy}
              onClick={onFetch}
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
        {candidates.map((id) =>
          row(id, {
            enabled: models.includes(id),
            expanded: expanded === id,
            onToggle: (enabled) => toggle(id, enabled),
            onExpand: () => setExpanded(expanded === id ? "" : id),
          }),
        )}
        {!candidates.length && (
          <div className="service-empty">
            <p>
              {t(
                models.length || available.length || query
                  ? "models.noCandidates"
                  : embedding
                    ? "embeddingModels.addHint"
                    : "models.fetchHint",
              )}
            </p>
            {(onAdd || onCreate) &&
              (query.trim() && query.trim().length <= 200 ? (
                <Button variant="outline" onClick={() => addCustom(query)}>
                  <Plus size={14} />
                  {t("models.addSearchId", { id: query.trim() })}
                </Button>
              ) : (
                !available.length &&
                !models.length && (
                  <Button variant="outline" onClick={() => setAdding(true)}>
                    <Plus size={14} />
                    {t("models.customId")}
                  </Button>
                )
              ))}
          </div>
        )}
      </div>
    </section>
  );
}

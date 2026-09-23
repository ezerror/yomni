import {
  modelLabel,
  modelEfforts,
  modelDefaultEffort,
} from "@modera/model-catalog";
import { useEffect, useRef, useState } from "react";
import {
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Settings,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import type {
  CliReasoningOption,
  ModelProfile,
  ModelSelection,
} from "@modera/contracts";
import { ModelBrandIcon } from "../../components/ModelBrandIcon";

interface Props {
  readonly profiles: readonly ModelProfile[];
  readonly selection: ModelSelection;
  readonly disabled: boolean;
  readonly onChange: (value: ModelSelection) => void;
  readonly onSettings: () => void;
}

export function ModelMenu({
  profiles,
  selection,
  disabled,
  onChange,
  onSettings,
}: Props): React.JSX.Element {
  const { t } = useTranslation("core");
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"root" | "model" | "reasoning">("root");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [optionError, setOptionError] = useState("");
  const [nativeCache, setNativeCache] = useState<
    Record<string, readonly CliReasoningOption[]>
  >({});
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const profile = profiles.find((item) => item.id === selection.profileId);
  const isCli = profile?.connection?.kind === "agent";
  const nativeOptions =
    nativeCache[`${selection.profileId}/${selection.model}`] ??
    profile?.modelConfigurations?.[selection.model]?.cliReasoningOptions ??
    [];
  const reasoningOptions = isCli
    ? nativeOptions
    : modelEfforts(profile, selection.model).map((id) => ({
        id,
        label: t(`model.reasoning.${id}`),
      }));
  const hasReasoning = reasoningOptions.length > 0;
  const reasoningLabel = isCli
    ? (nativeOptions.find((o) => o.id === selection.cliReasoning)?.label ??
      t("connections.followCli"))
    : t(`model.reasoning.${selection.reasoningEffort}`);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent): void {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const choose = (value: ModelSelection): void => {
    onChange(value);
    setOpen(false);
    trigger.current?.focus();
  };
  async function chooseModel(item: ModelProfile, model: string) {
    setLoading(true);
    setOptionError("");
    try {
      if (item.connection?.kind === "agent") {
        const info = await window.modera.connections.modelOptions(
          item.id,
          model,
        );
        setNativeCache((values) => ({
          ...values,
          [`${item.id}/${model}`]: info.reasoningOptions ?? [],
        }));
      }
      choose({
        profileId: item.id,
        model,
        reasoningEffort: modelDefaultEffort(item, model),
      });
    } catch (error) {
      setOptionError(String(error));
    } finally {
      setLoading(false);
    }
  }
  return (
    <div className="model-menu" ref={root}>
      <button
        className="model-menu-trigger"
        ref={trigger}
        type="button"
        disabled={disabled}
        aria-label={t("model.configure")}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setView("root");
          setSearch("");
          setOpen(!open);
        }}
      >
        <ModelBrandIcon model={selection.model} size={16} />
        <span className="selected-model">
          {modelLabel(profile, selection.model) || t("model.choose")}
        </span>
        {hasReasoning && (
          <>
            <span className="toolbar-divider" />
            <Brain size={14} />
            <span>{reasoningLabel}</span>
          </>
        )}
        <ChevronDown size={12} />
      </button>
      {open && (
        <div
          className="model-popover"
          role="dialog"
          aria-label={t("model.configure")}
        >
          {view === "root" ? (
            <>
              {(
                [
                  "model",
                  ...(hasReasoning ? ["reasoning" as const] : []),
                ] as const
              ).map((item) => (
                <button
                  type="button"
                  key={item}
                  className="model-menu-row"
                  onClick={() => {
                    setView(item);
                    setSearch("");
                  }}
                >
                  <span>{t(`model.${item}`)}</span>
                  <span className="menu-value">
                    {item === "model"
                      ? modelLabel(profile, selection.model)
                      : item === "reasoning"
                        ? reasoningLabel
                        : profile?.name}
                  </span>
                  <ChevronRight size={13} />
                </button>
              ))}
            </>
          ) : (
            <>
              <button
                type="button"
                className="menu-back"
                onClick={() => setView("root")}
              >
                <ChevronLeft size={14} />
                {t(`model.${view}`)}
              </button>
              {view === "model" && (
                <input
                  autoFocus
                  className="model-search"
                  aria-label={t("model.search")}
                  placeholder={t("model.search")}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              )}
              <div className="model-options">
                {view === "model" &&
                  profiles
                    .filter((item) => item.enabled)
                    .flatMap((item) =>
                      item.models.map((model) => ({ item, model })),
                    )
                    .filter(({ item, model }) =>
                      `${item.name} ${model} ${modelLabel(item, model)}`
                        .toLowerCase()
                        .includes(search.toLowerCase()),
                    )
                    .map(({ item, model }) => (
                      <button
                        type="button"
                        key={`${item.id}/${model}`}
                        disabled={loading}
                        onClick={() => void chooseModel(item, model)}
                      >
                        <ModelBrandIcon model={model} size={16} />
                        <span>
                          {modelLabel(item, model)} · {item.name}
                        </span>
                        {selection.profileId === item.id &&
                          selection.model === model && <Check size={14} />}
                      </button>
                    ))}
                {view === "reasoning" &&
                  (isCli
                    ? [
                        { id: "", label: t("connections.followCli") },
                        ...reasoningOptions,
                      ]
                    : reasoningOptions
                  ).map((option) => (
                    <button
                      type="button"
                      key={option.id}
                      onClick={() =>
                        choose(
                          isCli
                            ? {
                                ...selection,
                                cliReasoning: option.id || undefined,
                              }
                            : {
                                ...selection,
                                reasoningEffort:
                                  option.id as ModelSelection["reasoningEffort"],
                              },
                        )
                      }
                    >
                      <Brain size={14} />
                      <span>{option.label}</span>
                      {(isCli
                        ? (selection.cliReasoning ?? "")
                        : selection.reasoningEffort) === option.id && (
                        <Check size={14} />
                      )}
                    </button>
                  ))}
              </div>
            </>
          )}
          {loading && <p role="status">{t("connections.loadingOptions")}</p>}
          {optionError && (
            <p role="alert" className="service-status error">
              {optionError}
            </p>
          )}
          <button
            type="button"
            className="menu-settings"
            onClick={() => {
              setOpen(false);
              onSettings();
            }}
          >
            <Settings size={14} />
            {t("settings.title")}
          </button>
        </div>
      )}
    </div>
  );
}

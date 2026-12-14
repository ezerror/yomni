import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModelProfile, ModelSelection } from "@yomni/contracts";
import {
  modelLabel,
  harnessEfforts,
  harnessDefaultEffort,
} from "@yomni/model-catalog";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { StudioMeter } from "@yomni/ui/account-usage";
import { Tide } from "@yomni/ui";
import { ModelSelector } from "@yomni/ui/model-selector";
import { Tooltip } from "@yomni/ui/tooltip";
import type { LocalEmbeddingControls } from "./LocalEmbeddingModels";
import type { ModelSettingsNavigation } from "./settings-navigation";
import type { useConnectionProbes } from "./use-connection-probes";
import { Button } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import { RefreshCw, Cpu } from "@yomni/ui/icons";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { useModelCatalogCopy } from "./model-catalog-copy";
import { connectionState, type ConnectionRow } from "./connection-rows";
import "./model-overview.css";

function choice(
  profile: ModelProfile,
  model = profile.models.includes(profile.defaultModel)
    ? profile.defaultModel
    : profile.models[0]!,
): ModelSelection {
  return {
    profileId: profile.id,
    model,
    reasoningEffort: harnessDefaultEffort(profile, model),
  };
}

export function ModelOverview({
  currentModel,
  onCurrentModelChange,
  probes,
  profiles,
  row,
  local,
  actions,
  usageRef,
  loading,
}: ModelSettingsNavigation & {
  probes: ReturnType<typeof useConnectionProbes>;
  profiles: readonly ModelProfile[];
  row: ConnectionRow;
  local: LocalEmbeddingControls;
  actions: React.ReactNode;
  usageRef: (el: HTMLDivElement | null) => void;
  loading: boolean;
}) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const copy = useModelCatalogCopy();
  const { models } = useApplicationServices();

  const [saved, setSaved] = useState<ModelSelection | null>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    void models
      .getDefault()
      .then((value) => {
        if (current) setSaved(value);
      })
      .catch(() => {
        if (current) {
          setFailed(true);
          setSaved(null);
        }
      });
    return () => {
      current = false;
    };
  }, [models]);
  async function update(value: ModelSelection) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await models.setDefault(value);

      setSaved(value);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const available = profiles.filter(
    (p) => p.enabled && p.purpose !== "embedding" && p.models.length > 0,
  );
  const primary =
    available.find((p) => p.id === saved?.profileId) ?? available[0];
  const defaultChoice =
    primary &&
    (saved &&
    saved.profileId === primary.id &&
    primary.models.includes(saved.model)
      ? saved
      : choice(primary));
  const result = probes.results[row.key];
  const installed = local.models.filter((m) => m.installed);
  const bytes = installed.reduce((total, m) => total + (m.sizeBytes ?? 0), 0);
  const gb = bytes >= 1e9;
  const size = new Intl.NumberFormat(i18n.language, {
    style: "unit",
    unit: gb ? "gigabyte" : "megabyte",
    maximumFractionDigits: 1,
  }).format(bytes / (gb ? 1e9 : 1e6));
  const currentProfile = available.find(
    (p) =>
      p.id === currentModel?.profileId && p.models.includes(currentModel.model),
  );
  const active = currentProfile ? currentModel : defaultChoice;
  const source = currentProfile ?? primary;
  const reasoningLocked = !!currentProfile && !onCurrentModelChange;
  function changeCurrent(value: ModelSelection) {
    try {
      onCurrentModelChange?.(value);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }
  function changeEffort(value: ModelSelection) {
    if (currentProfile) changeCurrent(value);
    else void update(value);
  }
  const choices = available.flatMap((p) =>
    p.models.map((model) => ({
      id: JSON.stringify([p.id, model]),
      modelId: model,
      provider: p.name,
      providerId: p.id,
      providerBrand: p.providerId ?? p.name,
      label: modelLabel(p, model),
      icon: <ModelBrandIcon model={p.providerId ?? p.name} size={14} />,
      ...(p.modelLifecycle?.[model]
        ? { lifecycle: p.modelLifecycle[model] }
        : {}),
      selection: choice(p, model),
    })),
  );
  function picker(
    title: string,
    value: ModelSelection | undefined,
    apply?: (value: ModelSelection) => void,
  ) {
    const key = value && JSON.stringify([value.profileId, value.model]);
    return (
      <div>
        <span>{title}</span>
        {key && choices.some((x) => x.id === key) ? (
          <ModelSelector
            models={choices}
            closeOnSelect
            labels={{ choose: title }}
            locale={zh ? "zh" : "en"}
            value={key}
            disabled={busy || pending || !apply}
            onValueChange={(id) => {
              const next = choices.find((x) => x.id === id);
              if (next && id !== key) return apply?.(next.selection);
            }}
          />
        ) : (
          <span>—</span>
        )}
      </div>
    );
  }
  const state = (item: ConnectionRow) => {
    const result = probes.results[item.key];
    const status =
      typeof result === "number" ? "connected" : connectionState(item);
    const text =
      result === "testing"
        ? zh
          ? "测试中…"
          : "Testing…"
        : result === "error"
          ? zh
            ? "测试失败"
            : "Test failed"
          : {
              connected: zh ? "已连接" : "Connected",
              configured: zh ? "已配置" : "Configured",
              disabled: zh ? "已停用" : "Disabled",
              "signed-out": zh ? "未登录" : "Signed out",
              unchecked: zh ? "待检查" : "Unchecked",
            }[status];
    return (
      <span
        className="model-connection-state-label"
        role="status"
        data-status={result === "error" ? "error" : status}
      >
        {item.kind === "local" && !item.count
          ? zh
            ? "未启用"
            : "Inactive"
          : text}
      </span>
    );
  };
  const cli = source?.connection?.kind === "agent";
  const efforts =
    source && active
      ? harnessEfforts(source, active.model, active.harness)
      : [];
  const options =
    cli && source && active
      ? [
          { value: "", label: t("connections.followCli") },
          ...(
            source.modelConfigurations?.[active.model]?.cliReasoningOptions ??
            []
          ).map((o) => ({ value: o.id, label: o.label })),
        ]
      : efforts.map((id) => ({ value: id, label: t("model.reasoning." + id) }));
  const pending = loading || saved === undefined;
  const currentLabel = zh ? "当前会话" : "Current conversation";

  const newChatsLabel = zh ? "新对话" : "New chats";
  const reasoningLabel = zh ? "推理强度" : "Reasoning";
  return (
    <section
      className="model-overview yomni-workspace-reveal"
      aria-busy={pending}
    >
      {failed && (
        <DialogNotice tone="error">
          {zh
            ? "无法更新模型，请重试。"
            : "Could not update the model. Try again."}
        </DialogNotice>
      )}
      <div className="model-overview-cards">
        <div
          className="model-overview-primary yomni-workspace-heading studio-feature"
          data-kind={row.kind}
        >
          <Tide live ribbon seed={row.kind === "local" ? 5 : 0} />
          <div className="model-overview-identity studio-identity">
            <span className="model-connection-emblem studio-emblem">
              {row.kind === "local" ? (
                <Cpu size={30} />
              ) : (
                <ModelBrandIcon model={row.brand} size={33} />
              )}
            </span>
            <div className="model-identity-label studio-id">
              <h2>{row.name}</h2>
              <div>
                {copy(row.category)} {row.kind !== "account" && state(row)}
              </div>
            </div>
            {actions}
          </div>
          <div className="model-usage-slot" ref={usageRef} />
          {row.kind === "local" ? (
            <div className="model-storage-summary studio-measure">
              <div>
                <span>
                  {zh ? "已下载" : "Downloaded"} {installed.length} /{" "}
                  {local.models.length}
                </span>
                <strong>
                  {installed.every((m) => m.sizeBytes) ? size : "—"}
                </strong>
              </div>
              <StudioMeter
                label={zh ? "已下载" : "Downloaded"}
                value={
                  local.models.length
                    ? (100 * installed.length) / local.models.length
                    : undefined
                }
              />
              <span>
                {local.loading
                  ? zh
                    ? "正在加载…"
                    : "Loading…"
                  : (zh ? "已启用 " : "Enabled ") + row.count}
              </span>
            </div>
          ) : (
            <div className="model-overview-status studio-measure">
              <div className="studio-quota">
                <div>
                  <span>
                    {row.count}{" "}
                    {zh ? "个模型" : row.count === 1 ? "model" : "models"}
                  </span>
                  {typeof result === "number" && <span>{result} ms</span>}
                </div>
              </div>
              <footer>
                <span>
                  {row.category === "api" ? "API" : copy(row.category)}
                </span>
                {probes.eligible(row) && (
                  <Button
                    size="small"
                    variant="outline"
                    disabled={pending || result === "testing"}
                    onClick={() => void probes.test(row)}
                  >
                    <RefreshCw size={14} />
                    {result === "testing"
                      ? zh
                        ? "测试中…"
                        : "Testing…"
                      : zh
                        ? "测试连接"
                        : "Test connection"}
                  </Button>
                )}
              </footer>
            </div>
          )}
        </div>
        <section className="model-overview-options">
          <h3>{zh ? "默认模型" : "Default models"}</h3>
          {picker(newChatsLabel, defaultChoice, update)}
          {picker(currentLabel, currentModel, onCurrentModelChange)}
          <div>
            <span>{reasoningLabel}</span>
            {active && options.length > 1 ? (
              <div
                className="model-effort"
                role="group"
                aria-label={reasoningLabel}
              >
                <span>
                  {
                    options.find(
                      (o) =>
                        o.value ===
                        (cli
                          ? (active.cliReasoning ?? "")
                          : active.reasoningEffort),
                    )?.label
                  }
                </span>
                {options.map((option, i) => (
                  <Tooltip key={option.value} content={option.label}>
                    <Button
                      variant="quiet"
                      aria-label={option.label}
                      aria-pressed={
                        option.value ===
                        (cli
                          ? (active.cliReasoning ?? "")
                          : active.reasoningEffort)
                      }
                      disabled={busy || pending || reasoningLocked}
                      onClick={() => {
                        const id = option.value;
                        if (cli) {
                          const { cliReasoning, ...rest } = active;
                          changeEffort(
                            id ? { ...rest, cliReasoning: id } : rest,
                          );
                        } else {
                          const effort = efforts.find((e) => e === id);
                          if (effort)
                            changeEffort({
                              ...active,
                              reasoningEffort: effort,
                            });
                        }
                      }}
                    >
                      <i
                        style={{
                          height:
                            4 + Math.round((i * 14) / (options.length - 1)),
                        }}
                      />
                    </Button>
                  </Tooltip>
                ))}
              </div>
            ) : (
              <span>{options[0]?.label ?? "—"}</span>
            )}
          </div>
        </section>
      </div>
    </section>
  );
}

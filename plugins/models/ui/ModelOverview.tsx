import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModelProfile, ModelSelection } from "@yomni/contracts";
import {
  modelLabel,
  harnessEfforts,
  harnessDefaultEffort,
} from "@yomni/model-catalog";
import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import { Tide } from "@yomni/ui";
import { ModelSelector } from "@yomni/ui/model-selector";
import { Tooltip } from "@yomni/ui/tooltip";
import type { ModelSettingsNavigation } from "./settings-navigation";
import type { useConnectionProbes } from "./use-connection-probes";
import { Button, IconButton, Select } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import {
  Check,
  ChevronRight,
  RefreshCw,
  Cpu,
  Settings2,
} from "@yomni/ui/icons";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";
import { useModelCatalogCopy } from "./model-catalog-copy";
import { connectionState, type ConnectionRow } from "./connection-rows";
import "./model-overview.css";

function profileKey(profile: ModelProfile) {
  const connection = profile.connection;
  if (connection?.kind === "account") return "account:" + connection.accountId;
  if (connection?.kind === "agent") return "cli:" + connection.instanceId;
  return "api:" + profile.id;
}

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
  rows,
  loading,
  onOpen,
  onAdd,
}: ModelSettingsNavigation & {
  probes: ReturnType<typeof useConnectionProbes>;
  profiles: readonly ModelProfile[];
  rows: readonly ConnectionRow[];
  loading: boolean;
  onOpen: (key: string) => void;
  onAdd: () => void;
}) {
  const { t, i18n } = useTranslation("core");
  const zh = i18n.language.startsWith("zh");
  const copy = useModelCatalogCopy();
  const { models } = useApplicationServices();
  const [picked, setPicked] = useState("");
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
      setPicked("");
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
  const profile = available.find((p) => profileKey(p) === picked) ?? primary;
  const selected =
    profile && (profile === primary ? defaultChoice : choice(profile));
  const label = selected && modelLabel(profile, selected.model);
  const row = profile && rows.find((item) => item.key === profileKey(profile));
  const result = row && probes.results[row.key];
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
  function editButton(item: ConnectionRow, icon: React.ReactNode) {
    const title = (zh ? "连接设置 · " : "Connection settings · ") + item.name;
    return (
      <Tooltip content={title}>
        <IconButton
          aria-label={title}
          className="model-overview-edit"
          size="small"
          variant="quiet"
          onClick={() => onOpen(item.key)}
        >
          {icon}
        </IconButton>
      </Tooltip>
    );
  }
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
        <div className="model-overview-primary yomni-workspace-heading">
          <Tide live />
          <div className="model-overview-identity">
            <span className="model-connection-emblem">
              {profile ? (
                <ModelBrandIcon
                  model={profile.providerId ?? profile.name}
                  size={42}
                />
              ) : (
                <Cpu size={36} />
              )}
            </span>
            <div>
              <div>
                {profile?.name ?? newChatsLabel} {row && state(row)}
              </div>
              <h2>
                {label ?? (pending ? "…" : zh ? "选择模型" : "Choose a model")}
              </h2>
              {row && (
                <span>
                  {copy(row.category)}
                  {typeof result === "number" ? " · " + result + " ms" : ""}
                </span>
              )}
            </div>
          </div>
          <footer>
            <div>
              {row && probes.eligible(row) && (
                <Button
                  size="small"
                  variant="outline"
                  disabled={pending || result === "testing"}
                  onClick={() => void probes.test(row, selected?.model)}
                >
                  <RefreshCw size={14} />
                  {result === "testing"
                    ? zh
                      ? "测试中…"
                      : "Testing…"
                    : result === "error"
                      ? zh
                        ? "重试"
                        : "Retry"
                      : zh
                        ? "测试连接"
                        : "Test connection"}
                </Button>
              )}
              {row ? (
                editButton(row, <Settings2 size={14} />)
              ) : (
                <Button
                  size="small"
                  variant="outline"
                  disabled={pending}
                  onClick={onAdd}
                >
                  {zh ? "添加连接" : "Add connection"}
                </Button>
              )}
            </div>
            {selected &&
              (profile === primary ? (
                <span>
                  <Check size={14} />
                  {zh ? "默认模型" : "Default model"}
                </span>
              ) : (
                <Button
                  size="small"
                  disabled={busy || pending}
                  onClick={() => void update(selected)}
                >
                  {zh ? "设为默认" : "Set as default"}
                </Button>
              ))}
          </footer>
        </div>
        <section className="model-overview-options">
          <h3>{zh ? "模型选择" : "Model selection"}</h3>
          {picker(newChatsLabel, defaultChoice, update)}
          {picker(currentLabel, currentModel, onCurrentModelChange)}
          <div>
            <span>{reasoningLabel}</span>
            {active && options.length > 1 ? (
              <Select
                label={reasoningLabel}
                width="compact"
                disabled={busy || pending || reasoningLocked}
                value={
                  cli ? (active.cliReasoning ?? "") : active.reasoningEffort
                }
                options={options}
                onValueChange={(id) => {
                  if (cli) {
                    const { cliReasoning, ...rest } = active;
                    changeEffort(id ? { ...rest, cliReasoning: id } : rest);
                  } else {
                    const effort = efforts.find((e) => e === id);
                    if (effort)
                      changeEffort({ ...active, reasoningEffort: effort });
                  }
                }}
              />
            ) : (
              <span>{options[0]?.label ?? "—"}</span>
            )}
          </div>
        </section>
      </div>
      <header>
        <h3>{zh ? "已配置的连接" : "Configured connections"}</h3>
        <span>
          {
            rows.filter((item) =>
              available.some((p) => profileKey(p) === item.key),
            ).length
          }{" "}
          / {rows.length} {zh ? "可选" : "selectable"}
        </span>
      </header>
      <div className="model-overview-rows">
        {rows.map((item) => {
          const match = profiles.find((p) => profileKey(p) === item.key);
          const preview = available.some((p) => profileKey(p) === item.key);
          const elapsed = probes.results[item.key];
          return (
            <div
              key={item.key}
              className="model-overview-item"
              data-active={item === row || undefined}
            >
              <Button
                type="button"
                variant="ghost"
                className="model-overview-row"
                aria-pressed={preview ? item === row : undefined}
                onClick={() =>
                  preview ? setPicked(item.key) : onOpen(item.key)
                }
              >
                <span>
                  {item.kind === "local" ? (
                    <Cpu size={20} />
                  ) : (
                    <ModelBrandIcon model={item.brand} size={22} />
                  )}
                  <strong>{item.name}</strong>
                </span>
                <span>
                  {item === row
                    ? label
                    : item.purpose === "embedding"
                      ? t("embeddingModels.title", {
                          defaultValue: zh ? "向量模型" : "Embedding models",
                        })
                      : match
                        ? modelLabel(
                            match,
                            match.defaultModel || match.models[0] || "—",
                          )
                        : "—"}
                </span>
                <span>{copy(item.category)}</span>
                {state(item)}
                <span>
                  {typeof elapsed === "number"
                    ? elapsed + " ms"
                    : elapsed === "error"
                      ? "—"
                      : item.count +
                        " " +
                        (zh ? "个模型" : item.count === 1 ? "model" : "models")}
                </span>
              </Button>
              {editButton(item, <ChevronRight size={14} />)}
            </div>
          );
        })}
      </div>
    </section>
  );
}

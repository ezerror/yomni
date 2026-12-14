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
import { Button, Select } from "@yomni/ui/primitives";
import { DialogNotice } from "@yomni/ui/dialog";
import { Check, ChevronRight, Cpu, Settings2 } from "@yomni/ui/icons";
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
  profiles,
  rows,
  loading,
  onOpen,
  onAdd,
}: {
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
  const profile =
    available.find((p) => p.id === saved?.profileId) ?? available[0];
  const selected =
    profile &&
    (saved &&
    saved.profileId === profile.id &&
    profile.models.includes(saved.model)
      ? saved
      : choice(profile));
  const label = selected && modelLabel(profile, selected.model);
  const row = profile && rows.find((item) => item.key === profileKey(profile));
  const state = (item: ConnectionRow) => {
    const status = connectionState(item);
    const text = {
      connected: zh ? "已连接" : "Connected",
      configured: zh ? "已配置" : "Configured",
      disabled: zh ? "已停用" : "Disabled",
      "signed-out": zh ? "未登录" : "Signed out",
      unchecked: zh ? "待检查" : "Unchecked",
    }[status];
    return (
      <span className="model-connection-state-label" data-status={status}>
        {item.kind === "local" && !item.count
          ? zh
            ? "未启用"
            : "Inactive"
          : text}
      </span>
    );
  };
  const cli = profile?.connection?.kind === "agent";
  const efforts =
    profile && selected
      ? harnessEfforts(profile, selected.model, selected.harness)
      : [];
  const options =
    cli && profile && selected
      ? [
          { value: "", label: t("connections.followCli") },
          ...(
            profile.modelConfigurations?.[selected.model]
              ?.cliReasoningOptions ?? []
          ).map((o) => ({ value: o.id, label: o.label })),
        ]
      : efforts.map((id) => ({ value: id, label: t("model.reasoning." + id) }));
  const pending = loading || saved === undefined;
  const providerLabel = zh ? "供应商" : "Provider";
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
            ? "无法同步默认模型，请重试。"
            : "Could not sync the default model. Try again."}
        </DialogNotice>
      )}
      <div className="model-overview-cards">
        <div className="model-overview-primary yomni-workspace-heading">
          <Tide />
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
              {row && <span>{copy(row.category)}</span>}
            </div>
          </div>
          <footer>
            <Button
              size="small"
              variant="outline"
              disabled={pending}
              onClick={() => (row ? onOpen(row.key) : onAdd())}
            >
              <Settings2 size={14} />
              {row ? copy("configure") : zh ? "添加连接" : "Add connection"}
            </Button>
            {selected && (
              <span>
                <Check size={14} />
                {zh ? "默认模型" : "Default model"}
              </span>
            )}
          </footer>
        </div>
        <section className="model-overview-options">
          <h3>{zh ? "模型选择" : "Model selection"}</h3>
          <div>
            <span>{providerLabel}</span>
            {profile ? (
              <Select
                label={providerLabel}
                width="compact"
                disabled={busy || pending}
                options={available.map((p) => ({ value: p.id, label: p.name }))}
                value={profile.id}
                onValueChange={(id) => {
                  const next = available.find((p) => p.id === id);
                  if (next && id !== profile.id) void update(choice(next));
                }}
              />
            ) : (
              <span>—</span>
            )}
          </div>
          <div>
            <span>{newChatsLabel}</span>
            {profile && selected ? (
              <Select
                label={newChatsLabel}
                width="compact"
                disabled={busy || pending}
                options={profile.models.map((model) => ({
                  value: model,
                  label: modelLabel(profile, model),
                }))}
                value={selected.model}
                onValueChange={(id) => {
                  if (id !== selected.model) void update(choice(profile, id));
                }}
              />
            ) : (
              <span>—</span>
            )}
          </div>
          <div>
            <span>{reasoningLabel}</span>
            {selected && options.length > 1 ? (
              <Select
                label={reasoningLabel}
                width="compact"
                disabled={busy || pending}
                value={
                  cli ? (selected.cliReasoning ?? "") : selected.reasoningEffort
                }
                options={options}
                onValueChange={(id) => {
                  if (cli) {
                    const { cliReasoning, ...rest } = selected;
                    void update(id ? { ...rest, cliReasoning: id } : rest);
                  } else {
                    const effort = efforts.find((e) => e === id);
                    if (effort)
                      void update({ ...selected, reasoningEffort: effort });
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
        <h3>{zh ? "连接" : "Connections"}</h3>
        <span>{rows.length}</span>
      </header>
      <div className="model-overview-rows">
        {rows.map((item) => {
          const match = profiles.find((p) => profileKey(p) === item.key);
          return (
            <Button
              type="button"
              key={item.key}
              variant="ghost"
              className="model-overview-row"
              data-default={item === row || undefined}
              onClick={() => onOpen(item.key)}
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
                {item.count}{" "}
                {zh ? "个模型" : item.count === 1 ? "model" : "models"}
              </span>
              <ChevronRight size={14} />
            </Button>
          );
        })}
      </div>
    </section>
  );
}

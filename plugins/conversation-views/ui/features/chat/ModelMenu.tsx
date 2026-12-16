import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import {
  modelLabel,
  cliReasoningLevel,
  resolveCliModelVariant,
  pickerEngines,
  pickerModelIds,
  modelHarnesses,
  modelSupportsFastMode,
  harnessEfforts,
  harnessDefaultEffort,
  modelPickerCapabilities,
  modelLifecycleForSelection,
} from "@yomni/model-catalog";
import { useState, useEffect, useRef } from "react";
import { domainProjectId } from "../../app/project-scope";
import { MODEL_CONNECTION_ERRORS } from "@yomni/contracts/model-inference";
import { useTranslation } from "react-i18next";
import type {
  AgentModel,
  ModelProfile,
  ModelSelection,
} from "@yomni/contracts";
import { ModelSelector } from "@yomni/ui/model-selector";
import "@yomni/ui/model-controls.css";
import { ModelBrandIcon } from "@yomni/ui/model-brand-icon";

interface Props {
  readonly profiles: readonly ModelProfile[];
  readonly selection: ModelSelection;
  readonly projectId?: string | null | undefined;
  readonly sessionId?: string | undefined;
  readonly disabled: boolean;
  readonly nextTurn?: boolean;
  readonly onChange: (value: ModelSelection) => void;
  readonly onSettings: () => void;
  readonly inline?: boolean;
  readonly inlineName?: string;
  readonly onPendingChange?: ((pending: boolean) => void) | undefined;
}

export function ModelMenu({
  profiles,
  selection: savedSelection,
  projectId,
  sessionId,
  disabled,
  nextTurn = false,
  onChange,
  onSettings,
  inline = false,
  inlineName,
  onPendingChange,
}: Props): React.JSX.Element {
  const { t, i18n } = useTranslation("core");
  const services = useApplicationServices();

  const [optionError, setOptionError] = useState("");
  const [nativeCache, setNativeCache] = useState<Record<string, AgentModel>>(
    {},
  );
  const project = domainProjectId(projectId);
  const scopeKey = JSON.stringify([project, sessionId]);
  const currentScope = useRef(scopeKey);
  currentScope.current = scopeKey;
  const modelKey = (profileId: string, model: string) =>
    JSON.stringify([scopeKey, profileId, model]);
  useEffect(() => setOptionError(""), [scopeKey]);
  const profile = profiles.find((item) => item.id === savedSelection.profileId);
  const selection = resolveCliModelVariant(profile, savedSelection);
  const isCli = profile?.connection?.kind === "agent";
  const missingCliModel = isCli && !profile.models.includes(selection.model);
  const engines = pickerEngines(profiles, selection);
  const routes = modelHarnesses(profile, selection.model);
  const initialHarness = routes[0]?.id;
  useEffect(() => {
    if (profile && !isCli && !selection.harness && initialHarness)
      onChange({ ...selection, harness: initialHarness });
  }, [
    selection.profileId,
    selection.model,
    selection.harness,
    initialHarness,
    isCli,
  ]);
  const nativeModel =
    nativeCache[modelKey(selection.profileId, selection.model)];
  useEffect(() => {
    if (!inline || !isCli || missingCliModel || nativeModel || !selection.model) return;
    const key = modelKey(selection.profileId, selection.model);
    let current = true;
    void services.connections
      .modelOptions(selection.profileId, selection.model, {
        ...(project ? { projectId: project } : {}),
      })
      .then((info) => {
        if (current) {
          setNativeCache((values) => ({ ...values, [key]: info }));
          setOptionError("");
        }
      })
      .catch(() => {
        if (current) setOptionError(t("conversation.tabs.modelOptionsError"));
      });
    return () => {
      current = false;
    };
  }, [
    inline,
    isCli,
    missingCliModel,
    nativeModel,
    project,
    selection.profileId,
    selection.model,
    services,
    t,
  ]);
  const currentCapabilities = modelPickerCapabilities(
    profile,
    selection.model,
    nativeModel,
  );
  const nativeOptions = currentCapabilities.nativeOptions ?? [];
  const initialLevel = cliReasoningLevel(nativeOptions);
  useEffect(() => {
    if ((inline && !nativeModel) || !initialLevel || selection.cliReasoning) return;
    onChange({ ...selection, cliReasoning: initialLevel });
  }, [inline, nativeModel, initialLevel, selection, onChange]);
  const hasFastMode = isCli
    ? currentCapabilities.fastMode
    : profile?.connection?.kind === "account" &&
      modelSupportsFastMode(
        profile,
        selection.model,
        selection.harness ?? initialHarness,
      );
  const efforts = harnessEfforts(profile, selection.model, selection.harness);
  const reasoningOptions = !currentCapabilities.reasoning
    ? []
    : isCli
      ? nativeOptions.map((option) => ({
          value: option.id,
          label:
            option.label === option.id
              ? t(`model.reasoning.${option.id}`, {
                  defaultValue: option.label,
                })
              : option.label,
        }))
      : (efforts.length === 1 && efforts[0] === "none" ? [] : efforts).map(
          (id) => ({
            value: id,
            label: t(`model.reasoning.${id}`),
          }),
        );
  const models = profiles
    .filter((item) => item.enabled)
    .flatMap((item) =>
      pickerModelIds(item, selection).filter(model => !item.nativeProfileId || !profiles.some(native => native.enabled &&
        native.id === item.nativeProfileId && native.models.includes(model))).map((model) => {
        const linked = selection.harness && profiles.find(candidate => candidate.enabled &&
          candidate.nativeProfileId === item.id && candidate.models.includes(model) &&
          modelHarnesses(candidate, model).some(route => route.id === selection.harness));
        const target = linked || item;
        const harnesses = modelHarnesses(target, model);
        const harness =
          harnesses.find((candidate) => candidate.id === selection.harness) ??
          harnesses[0];
        const lifecycle = modelLifecycleForSelection(item, model, harness?.id);
        return {
          id: `${item.id}/${model}`,
          modelId: model,
          ...(lifecycle ? { lifecycle } : {}),
          disabled: !item.models.includes(model),
          label: modelLabel(item, model),
          provider: item.name,
          providerId: item.id,
          sourceKind:
            item.connection?.kind === "agent"
              ? (item.connection.adapterName ?? "CLI")
              : item.connection?.kind === "account"
                ? i18n.language.startsWith("zh")
                  ? "账户"
                  : "Account"
                : "API",
          icon: <ModelBrandIcon model={model} size={16} />,
          providerBrand: item.providerId ?? item.name,
          capabilities: modelPickerCapabilities(
            item,
            model,
            nativeCache[modelKey(item.id, model)],
          ),
          profile: target,
          model,
        };
      }),
    );
  return (
    <ModelSelector
      inline={inline}
      showRuntime={!inline}
      onPendingChange={onPendingChange}
      models={models}
      value={`${engines.rowProfileId}/${selection.model}`}
      harnessOptions={engines.choices}
      harnessValue={isCli ? "" : (selection.harness ?? initialHarness ?? "")}
      onHarnessChange={(value) => {
        const next = engines.select(value);
        if (next) onChange(next);
      }}
      fastMode={hasFastMode ? (selection.fastMode ?? false) : undefined}
      onFastModeChange={(fastMode) => onChange({ ...selection, fastMode })}
      reasoningOptions={reasoningOptions}
      defaultReasoningValue={
        isCli
          ? initialLevel
          : profile
            ? harnessDefaultEffort(profile, selection.model, selection.harness)
            : undefined
      }
      reasoningValue={
        isCli ? (selection.cliReasoning ?? initialLevel ?? "") : selection.reasoningEffort
      }
      disabled={disabled}
      nextTurn={nextTurn}
      locale={i18n.language.startsWith("zh") ? "zh" : "en"}
      labels={{
        dialog: t("model.configure"),
        model: t("model.model"),
        reasoning: t("model.reasoning"),
        ...(inlineName
          ? {
              search: t("conversation.tabs.searchAgentModels", {
                name: inlineName,
              }),
            }
          : {}),
      }}
      status={
        optionError ? (
          <p role="alert" className="service-status error">
            {optionError}
          </p>
        ) : undefined
      }
      onSettings={onSettings}
      onValueChange={async (key) => {
        const next = models.find((item) => item.id === key);
        if (!next) return;
        setOptionError("");
        try {
          let cliReasoning: string | undefined;
          if (next.profile.connection?.kind === "agent") {
            const info = await services.connections.modelOptions(
              next.profile.id,
              next.model,
              {
                ...(project ? { projectId: project } : {}),
                ...(sessionId ? { sessionId } : {}),
              },
            );
            if (currentScope.current !== scopeKey) return;
            cliReasoning = cliReasoningLevel(
              info.reasoningOptions,
              next.profile.id === selection.profileId && next.model === selection.model
                ? selection.cliReasoning
                : undefined,
            );
            setNativeCache((values) => ({
              ...values,
              [modelKey(next.profile.id, next.model)]: info,
            }));
          }
          const nextRoutes = modelHarnesses(next.profile, next.model);
          const nextHarness =
            nextRoutes.find((item) => item.id === selection.harness)?.id ??
            (inline && next.profile.connection?.kind !== "agent" ? nextRoutes[0]?.id : undefined);
          onChange({
            ...(nextHarness ? { harness: nextHarness } : {}),
            ...(cliReasoning ? { cliReasoning } : {}),
            profileId: next.profile.id,
            model: next.model,
            reasoningEffort: harnessDefaultEffort(
              next.profile,
              next.model,
              nextHarness,
            ),
          });
        } catch (error) {
          if (currentScope.current !== scopeKey) return;
          const detail = error instanceof Error ? error.message : String(error);
          const code = MODEL_CONNECTION_ERRORS.find(
            (value) => value.startsWith("SSH_") && detail.endsWith(value),
          );
          setOptionError(
            code
              ? t(`conversation.modelError.${code}`)
              : i18n.language.startsWith("zh")
                ? "无法读取模型选项，请检查连接后重试。"
                : "Check the connection and try loading model options again.",
          );
          throw error;
        }
      }}
      onReasoningChange={(value) =>
        onChange(
          isCli
            ? { ...selection, cliReasoning: value }
            : {
                ...selection,
                reasoningEffort: value as ModelSelection["reasoningEffort"],
              },
        )
      }
    />
  );
}

import { useApplicationServices } from "@yomni/plugin-sdk/application-clients";
import {
  modelLabel,
  modelEfforts,
  modelDefaultEffort,
  modelPickerCapabilities,
} from "@yomni/model-catalog";
import { useState, useEffect } from "react";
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
  const { t, i18n } = useTranslation("core");
  const services = useApplicationServices();

  const [optionError, setOptionError] = useState("");
  const [nativeCache, setNativeCache] = useState<Record<string, AgentModel>>(
    {},
  );
  const profile = profiles.find((item) => item.id === selection.profileId);
  const isCli = profile?.connection?.kind === "agent";
  const initialHarness = profile?.harnesses?.[0]?.id;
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
  const nativeModel = nativeCache[`${selection.profileId}/${selection.model}`];
  const currentCapabilities = modelPickerCapabilities(
    profile,
    selection.model,
    nativeModel,
  );
  const nativeOptions = currentCapabilities.nativeOptions ?? [];
  const efforts = modelEfforts(profile, selection.model);
  const reasoningOptions = !currentCapabilities.reasoning
    ? []
    : isCli
      ? nativeOptions.length
        ? [
            { value: "", label: t("connections.followCli") },
            ...nativeOptions.map((option) => ({
              value: option.id,
              label:
                option.label === option.id
                  ? t(`model.reasoning.${option.id}`, {
                      defaultValue: option.label,
                    })
                  : option.label,
            })),
          ]
        : []
      : (efforts.length === 1 && efforts[0] === "none" ? [] : efforts).map(
          (id) => ({
            value: id,
            label: t(`model.reasoning.${id}`),
          }),
        );
  const models = profiles
    .filter((item) => item.enabled)
    .flatMap((item) =>
      item.models.map((model) => ({
        id: `${item.id}/${model}`,
        modelId: model,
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
          nativeCache[`${item.id}/${model}`],
        ),
        profile: item,
        model,
      })),
    );
  return (
    <ModelSelector
      models={models}
      value={`${selection.profileId}/${selection.model}`}
      harnessOptions={
        isCli
          ? [
              {
                value: "",
                label:
                  profile?.connection?.kind === "agent"
                    ? (profile.connection.adapterName ?? profile.name)
                    : "",
              },
            ]
          : (profile?.harnesses ?? []).map((item) => ({
              value: item.id,
              label: item.name,
            }))
      }
      harnessValue={isCli ? "" : (selection.harness ?? initialHarness ?? "")}
      onHarnessChange={
        isCli
          ? undefined
          : (harness) =>
              onChange({ ...selection, harness: harness || undefined })
      }
      fastMode={
        currentCapabilities.fastMode ? (selection.fastMode ?? false) : undefined
      }
      onFastModeChange={(fastMode) => onChange({ ...selection, fastMode })}
      reasoningOptions={reasoningOptions}
      defaultReasoningValue={
        isCli
          ? ""
          : profile
            ? modelDefaultEffort(profile, selection.model)
            : undefined
      }
      reasoningValue={
        isCli ? (selection.cliReasoning ?? "") : selection.reasoningEffort
      }
      disabled={disabled}
      locale={i18n.language.startsWith("zh") ? "zh" : "en"}
      labels={{
        dialog: t("model.configure"),
        model: t("model.model"),
        reasoning: t("model.reasoning"),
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
          if (next.profile.connection?.kind === "agent") {
            const info = await services.connections.modelOptions(
              next.profile.id,
              next.model,
            );
            setNativeCache((values) => ({
              ...values,
              [`${next.profile.id}/${next.model}`]: info,
            }));
          }
          onChange({
            ...(next.profile.connection?.kind !== "agent" &&
            next.profile.harnesses?.some(
              (item) => item.id === selection.harness,
            )
              ? { harness: selection.harness }
              : {}),
            profileId: next.profile.id,
            model: next.model,
            reasoningEffort: modelDefaultEffort(next.profile, next.model),
          });
        } catch (error) {
          setOptionError(
            i18n.language.startsWith("zh")
              ? "无法读取模型选项，请检查连接后重试。"
              : "Check the connection and try loading model options again.",
          );
          throw error;
        }
      }}
      onReasoningChange={(value) =>
        onChange(
          isCli
            ? { ...selection, cliReasoning: value || undefined }
            : {
                ...selection,
                reasoningEffort: value as ModelSelection["reasoningEffort"],
              },
        )
      }
    />
  );
}

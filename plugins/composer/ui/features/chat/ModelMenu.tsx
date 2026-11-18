import { useComposerServices } from "../../services";
import {
  modelLabel,
  modelEfforts,
  modelDefaultEffort,
  modelInputModalities,
} from "@yomni/model-catalog";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  AgentModel,
  ModelProfile,
  ModelSelection,
} from "@yomni/contracts";
import { ModelSelector } from "@yomni/ui/model-selector";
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
  const { services, scopedComposer, scopedPlugins, observePluginChanges } =
    useComposerServices();
  const { t, i18n } = useTranslation("core");
  const [optionError, setOptionError] = useState("");
  const [nativeCache, setNativeCache] = useState<Record<string, AgentModel>>(
    {},
  );
  const profile = profiles.find((item) => item.id === selection.profileId);
  const isCli = profile?.connection?.kind === "agent";
  const nativeModel = nativeCache[`${selection.profileId}/${selection.model}`];
  const nativeOptions =
    nativeModel?.reasoningOptions ??
    profile?.modelConfigurations?.[selection.model]?.cliReasoningOptions ??
    [];
  const efforts = modelEfforts(profile, selection.model);
  const reasoningOptions = isCli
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
        label: modelLabel(item, model),
        provider: item.name,
        icon: <ModelBrandIcon model={model} size={16} />,
        capabilities:
          item.connection?.kind === "agent"
            ? {
                input: item.modelConfigurations?.[model]?.cliImages
                  ? ["image"]
                  : undefined,
                reasoning: item.modelConfigurations?.[
                  model
                ]?.cliReasoningOptions?.some((option) => option.id !== "none"),
              }
            : {
                input: modelInputModalities(
                  item.modelCatalog?.[model],
                  item.modelConfigurations?.[model]?.supportsImages,
                ),
                reasoning:
                  item.modelCatalog?.[model]?.reasoning ??
                  item.modelConfigurations?.[model]?.reasoningEfforts?.some(
                    (e) => e !== "none",
                  ),
                tools: item.modelCatalog?.[model]?.tools,
                contextWindow:
                  item.modelBudgets?.[model]?.contextWindowTokens ??
                  item.modelCatalog?.[model]?.contextWindow,
              },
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
                    ? profile.connection.adapterId === "codex"
                      ? "Codex CLI"
                      : profile.connection.adapterId
                    : "",
              },
            ]
          : [
              {
                value: "",
                label: i18n.language.startsWith("zh") ? "默认" : "Default",
              },
              ...(profile?.harnesses ?? []).map((item) => ({
                value: item.id,
                label: item.name,
              })),
            ]
      }
      harnessValue={isCli ? "" : (selection.harness ?? "")}
      onHarnessChange={
        isCli
          ? undefined
          : (harness) =>
              onChange({ ...selection, harness: harness || undefined })
      }
      fastMode={
        isCli &&
        (nativeModel?.supportsFastMode ??
          profile?.modelConfigurations?.[selection.model]?.supportsFastMode)
          ? (selection.fastMode ?? false)
          : undefined
      }
      onFastModeChange={(fastMode) => onChange({ ...selection, fastMode })}
      reasoningOptions={reasoningOptions}
      reasoningValue={
        isCli ? (selection.cliReasoning ?? "") : selection.reasoningEffort
      }
      disabled={disabled}
      locale={i18n.language.startsWith("zh") ? "zh" : "en"}
      labels={{
        dialog: t("model.configure"),
        model: t("model.model"),
        reasoning: t("model.reasoning"),
        search: t("model.search"),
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

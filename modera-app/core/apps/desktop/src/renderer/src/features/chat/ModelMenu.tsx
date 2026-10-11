import {
  modelLabel,
  modelEfforts,
  modelDefaultEffort,
} from "@modera/model-catalog";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  CliReasoningOption,
  ModelProfile,
  ModelSelection,
} from "@modera/contracts";
import { ModelSelector } from "@modera/ui";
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
  const { t, i18n } = useTranslation("core");
  const [optionError, setOptionError] = useState("");
  const [nativeCache, setNativeCache] = useState<
    Record<string, readonly CliReasoningOption[]>
  >({});
  const profile = profiles.find((item) => item.id === selection.profileId);
  const isCli = profile?.connection?.kind === "agent";
  const nativeOptions =
    nativeCache[`${selection.profileId}/${selection.model}`] ??
    profile?.modelConfigurations?.[selection.model]?.cliReasoningOptions ??
    [];
  const reasoningOptions = isCli
    ? [
        { value: "", label: t("connections.followCli") },
        ...nativeOptions.map((option) => ({
          value: option.id,
          label: option.label,
        })),
      ]
    : modelEfforts(profile, selection.model).map((id) => ({
        value: id,
        label: t(`model.reasoning.${id}`),
      }));
  const models = profiles
    .filter((item) => item.enabled)
    .flatMap((item) =>
      item.models.map((model) => ({
        id: `${item.id}/${model}`,
        label: modelLabel(item, model),
        provider: item.name,
        icon: <ModelBrandIcon model={model} size={16} />,
        profile: item,
        model,
      })),
    );
  return (
    <ModelSelector
      models={models}
      value={`${selection.profileId}/${selection.model}`}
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
        settings: t("settings.title"),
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
            const info = await window.modera.connections.modelOptions(
              next.profile.id,
              next.model,
            );
            setNativeCache((values) => ({
              ...values,
              [`${next.profile.id}/${next.model}`]: info.reasoningOptions ?? [],
            }));
          }
          onChange({
            profileId: next.profile.id,
            model: next.model,
            reasoningEffort: modelDefaultEffort(next.profile, next.model),
          });
        } catch (error) {
          setOptionError(String(error));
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

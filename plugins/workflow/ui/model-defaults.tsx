import React from "react";
import type { ModelSelection } from "@anypal/contracts";
import { Select } from "@anypal/ui";
import type { WorkflowModelOption } from "../src/model-selection";
import { workflowEffort, workflowText } from "./i18n";
import {
  FOLLOW_CLI_VALUE,
  workflowNativeLabel,
  workflowNativeValue,
} from "./model-options";

/** Workflow defaults are edited on the trigger; tasks may override them. */
export function WorkflowModelDefaults({
  selection,
  models,
  locale,
  onChange,
}: {
  selection: ModelSelection;
  models: readonly WorkflowModelOption[];
  locale: string;
  onChange(selection: ModelSelection): void;
}) {
  const t = workflowText(locale);
  const profile = models.find((item) => item.profileId === selection.profileId);
  const native = profile?.cliReasoningOptions?.[selection.model] ?? [];
  const efforts = profile?.efforts?.[selection.model] ?? [];
  return (
    <>
      <Select
        label={t("Workflow model configuration", "工作流模型配置")}
        value={selection.profileId || undefined}
        placeholder={t("Choose configuration", "选择配置")}
        options={[
          ...models.map((item) => ({
            value: item.profileId,
            label: item.name,
          })),
          ...(selection.profileId && !profile
            ? [
                {
                  value: selection.profileId,
                  label: t("Configuration unavailable", "配置不可用"),
                  disabled: true,
                },
              ]
            : []),
        ]}
        onValueChange={(profileId) => {
          const selected = models.find((item) => item.profileId === profileId);
          onChange({
            ...selection,
            profileId,
            model: selected?.models[0] ?? "",
          });
        }}
      />
      <Select
        label={t("Workflow model", "工作流模型")}
        value={selection.model || undefined}
        disabled={!profile}
        options={[
          ...(profile?.models ?? []).map((value) => ({ value, label: value })),
          ...(selection.model && !profile?.models.includes(selection.model)
            ? [
                {
                  value: selection.model,
                  label: t("Model unavailable", "模型不可用"),
                  disabled: true,
                },
              ]
            : []),
        ]}
        onValueChange={(model) => onChange({ ...selection, model })}
      />
      {profile?.cliReasoningOptions !== undefined ? (
        <Select
          label={t("Workflow reasoning effort", "工作流思考等级")}
          value={workflowNativeValue(selection.cliReasoning)}
          options={[
            {
              value: FOLLOW_CLI_VALUE,
              label: workflowNativeLabel(undefined, [], locale),
            },
            ...native.map((option) => ({
              value: workflowNativeValue(option.id),
              label: option.label,
            })),
          ]}
          onValueChange={(value) => {
            const { cliReasoning: _previous, ...base } = selection;
            const id = native.find(
              (option) => workflowNativeValue(option.id) === value,
            )?.id;
            onChange({
              ...base,
              ...(id !== undefined ? { cliReasoning: id } : {}),
            });
          }}
        />
      ) : (
        <Select
          label={t("Workflow reasoning effort", "工作流思考等级")}
          value={selection.reasoningEffort}
          options={[
            ...efforts.map((value) => ({
              value,
              label: workflowEffort(value, locale),
            })),
            ...(!efforts.includes(selection.reasoningEffort)
              ? [
                  {
                    value: selection.reasoningEffort,
                    label: t("Effort unavailable", "思考等级不可用"),
                    disabled: true,
                  },
                ]
              : []),
          ]}
          onValueChange={(reasoningEffort) =>
            onChange({
              ...selection,
              reasoningEffort:
                reasoningEffort as ModelSelection["reasoningEffort"],
            })
          }
        />
      )}
    </>
  );
}

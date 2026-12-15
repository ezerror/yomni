"use client";
import { Fragment, useState } from "react";
import { ArrowRight, CheckCircle2 } from "./icons.js";
import { useLabel } from "./provider.js";

export type AgentStep = {
  id: string;
  label: string;
  detail: string;
  completed?: boolean;
  next?: readonly string[];
};

/** Only connect adjacent steps if the graph actually contains that edge. */
export function AgentStepPreview({ steps }: { steps: readonly AgentStep[] }) {
  const [selected, select] = useState<string>();
  const t = useLabel();
  const current = steps.find((step) => step.id === selected) ?? steps.at(-1);
  if (!current) return null;
  return (
    <section className="yomni-step-preview">
      <div role="group" aria-label={t("工作流步骤", "Workflow steps")}>
        {steps.map((step, index) => (
          <Fragment key={step.id}>
            {steps[index - 1]?.next?.includes(step.id) && (
              <ArrowRight size={13} />
            )}
            <button
              type="button"
              aria-pressed={current.id === step.id}
              onClick={() => select(step.id)}
            >
              {step.completed && <CheckCircle2 size={13} />}
              {step.label}
            </button>
          </Fragment>
        ))}
      </div>
      {current.detail && (
        <p key={current.id} aria-live="polite">
          {current.detail}
        </p>
      )}
    </section>
  );
}

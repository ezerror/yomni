import { useId, useState } from "react";
import { ArrowUp } from "@modera/ui/icons";
import type { PluginUiNode } from "@modera/contracts";
import "./choice-form.css";

/** Generic data-only plugin form; no knowledge of question tools or plugin IDs. */
export function PluginChoiceForm({
  node,
  busy,
  act,
}: {
  node: Extract<PluginUiNode, { type: "choice-form" }>;
  busy: boolean;
  act(action: string, value?: string): Promise<boolean>;
}) {
  const name = useId();
  const [selection, setSelected] = useState<number[]>([]);
  const selected = node.readOnly ? (node.selected ?? []) : selection;
  const [text, setText] = useState("");
  const value = JSON.stringify({ selected, text: text.trim() });
  return (
    <form
      className="plugin-choice-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (
          !node.readOnly &&
          !busy &&
          value.length <= 4000 &&
          (selected.length || text.trim())
        )
          void act(node.action, value);
      }}
    >
      <fieldset disabled={busy || node.readOnly} aria-label={node.label}>
        {node.options.map((option, index) => (
          <label
            className={`plugin-choice-option ${selected.includes(index) ? "selected" : ""}`}
            key={index}
          >
            <input
              name={name}
              type={node.multiple ? "checkbox" : "radio"}
              checked={selected.includes(index)}
              onChange={() =>
                setSelected((current) =>
                  node.multiple
                    ? current.includes(index)
                      ? current.filter((item) => item !== index)
                      : [...current, index]
                    : [index],
                )
              }
            />
            <span>{option}</span>
          </label>
        ))}
        {(!node.readOnly || node.responseText) && (
          <textarea
            aria-label={node.placeholder}
            placeholder={node.placeholder}
            value={node.readOnly ? (node.responseText ?? "") : text}
            maxLength={node.maxLength}
            onChange={(event) => setText(event.target.value)}
            rows={3}
          />
        )}
        {!node.readOnly && (
          <button
            type="submit"
            disabled={
              busy || value.length > 4000 || (!selected.length && !text.trim())
            }
          >
            <ArrowUp size={14} />
            {node.label}
          </button>
        )}
      </fieldset>
    </form>
  );
}

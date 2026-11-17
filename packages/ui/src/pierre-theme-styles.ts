import { scrollbarShadowStyles } from "./scrollbar-shadow-styles.js";

export const pierreThemeVariables = {
  "--diffs-font-family":
    "var(--yomni-code-font, ui-monospace, Consolas, monospace)",
  "--diffs-font-size": "var(--yomni-code-size, 12px)",
  "--diffs-line-height": "max(calc(var(--yomni-code-size, 12px) * 1.666666667), 20px)",
  "--diffs-header-font-family": "var(--yomni-font, system-ui, sans-serif)",
  "--diffs-bg": "var(--yomni-page)",
  "--diffs-fg": "var(--yomni-ink)",
  "--diffs-light": "var(--yomni-ink)",
  "--diffs-dark": "var(--yomni-ink)",
  "--diffs-fg-number": "var(--yomni-muted)",
  "--diffs-bg-buffer": "var(--yomni-soft)",
  "--diffs-bg-context": "var(--yomni-soft)",
  "--diffs-bg-context-gutter": "var(--yomni-soft)",
  "--diffs-bg-separator": "var(--yomni-card)",
  "--diffs-modified-base": "var(--yomni-accent)",
  "--diffs-selection-base": "var(--yomni-accent)",
  "--diffs-selection-number-fg": "var(--yomni-ink)",
};

/** Inject into Pierre editor/diff shadow roots so live host tokens remain inherited. */
export const pierreThemeStyles = `${scrollbarShadowStyles}
:host, [data-file], [data-diff] {
font-weight: var(--yomni-code-weight, 430);
${Object.entries(pierreThemeVariables)
  .map(([name, value]) => name + ": " + value + ";")
  .join("\n")}
}
`;

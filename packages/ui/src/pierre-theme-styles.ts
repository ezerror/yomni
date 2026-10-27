import { scrollbarShadowStyles } from "./scrollbar-shadow-styles.js";

export const pierreThemeVariables = {
  "--diffs-font-family":
    "var(--mu-code-font, ui-monospace, Consolas, monospace)",
  "--diffs-font-size": "var(--mu-code-size, 12px)",
  "--diffs-line-height": "max(calc(var(--mu-code-size, 12px) * 1.666666667), 20px)",
  "--diffs-header-font-family": "var(--mu-font, system-ui, sans-serif)",
  "--diffs-bg": "var(--mu-page)",
  "--diffs-fg": "var(--mu-ink)",
  "--diffs-light": "var(--mu-ink)",
  "--diffs-dark": "var(--mu-ink)",
  "--diffs-fg-number": "var(--mu-muted)",
  "--diffs-bg-buffer": "var(--mu-soft)",
  "--diffs-bg-context": "var(--mu-soft)",
  "--diffs-bg-context-gutter": "var(--mu-soft)",
  "--diffs-bg-separator": "var(--mu-card)",
  "--diffs-modified-base": "var(--mu-accent)",
  "--diffs-selection-base": "var(--mu-accent)",
  "--diffs-selection-number-fg": "var(--mu-ink)",
};

/** Inject into Pierre editor/diff shadow roots so live host tokens remain inherited. */
export const pierreThemeStyles = `${scrollbarShadowStyles}
:host, [data-file], [data-diff] {
font-weight: var(--mu-code-weight, 430);
${Object.entries(pierreThemeVariables)
  .map(([name, value]) => name + ": " + value + ";")
  .join("\n")}
}
`;

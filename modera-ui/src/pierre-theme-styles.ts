import { scrollbarShadowStyles } from "./scrollbar-shadow-styles.js";

export const pierreThemeVariables = {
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
${Object.entries(pierreThemeVariables).map(([name, value]) => name + ": " + value + ";").join("\n")}
}
`;

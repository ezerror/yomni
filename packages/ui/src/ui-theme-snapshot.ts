/** Freeze the calling UI scope for menus rendered in a separate root/window. */
export function readUiThemeTokens(source: Element): Record<string, string> {
  const style = getComputedStyle(source);
  const tokens: Record<string, string> = {};
  // Reserve the palette before optional component variables consume the IPC budget.
  for (const name of ["--yomni-page", "--yomni-card", "--yomni-control", "--yomni-ink", "--yomni-muted", "--yomni-line", "--yomni-soft", "--yomni-accent", "--yomni-popup-surface", "--yomni-popup-hover"]) {
    const value = style.getPropertyValue(name).trim();
    if (value && value.length <= 500) tokens[name] = value;
  }
  for (const name of style) {
    const value = style.getPropertyValue(name).trim();
    if (name.startsWith("--yomni-") && value && value.length <= 500 && Object.keys(tokens).length < 255)
      tokens[name] = value;
  }
  tokens["--yomni-color-scheme"] = style.colorScheme;
  return tokens;
}

/** Freeze the calling UI scope for menus rendered in a separate root/window. */
export function readUiThemeTokens(source: Element): Record<string, string> {
  const style = getComputedStyle(source);
  const tokens: Record<string, string> = {};
  for (const name of style) {
    const value = style.getPropertyValue(name).trim();
    if (name.startsWith("--mu-") && value && value.length <= 500 && Object.keys(tokens).length < 255)
      tokens[name] = value;
  }
  tokens["--mu-color-scheme"] = style.colorScheme;
  return tokens;
}

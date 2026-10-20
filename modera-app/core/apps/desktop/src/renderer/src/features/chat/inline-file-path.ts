/** Only recognize standalone paths, never commands, URLs or code expressions. */
export function inlineFilePath(
  value: string,
  explicitLink = false,
): string | undefined {
  if (!value || value !== value.trim() || /[\r\n\t<>|?*"{}();=`]/.test(value))
    return undefined;
  if (value.startsWith("//")) return undefined;
  if (/^[a-z]:[\\/]/i.test(value) || value.startsWith("/")) return value;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.includes(":"))
    return undefined;
  if (/\s/.test(value)) return undefined;
  if (
    /^(?:\.{1,2}[\\/])/.test(value) ||
    (explicitLink &&
      /^[\w.@\-\u0080-\uffff]+(?:[\\/][\w.@\-\u0080-\uffff]+)+[\\/]?$/.test(
        value,
      )) ||
    /^(?:[\w.@\-\u0080-\uffff]+[\\/])*[\w@\-\u0080-\uffff]+\.(?:png|jpe?g|webp|gif|svg|bmp|ico|avif|pdf|txt|md|json|ya?ml|toml|csv|html?|css|scss|[cm]?[jt]sx?|py|rs|go|java|c|cpp|h|sh|ps1|zip|xlsx?|docx?|pptx?|mp[34]|wav)$/i.test(
      value,
    )
  )
    return value.startsWith("./") ? value : `./${value.replace(/\\/g, "/")}`;
  return undefined;
}

export interface FileLocation {
  path: string;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
}
/** Parse a Markdown destination or an explicitly entered filesystem path. */
export function parseFileReference(
  href: string,
  { literalPath = false }: { literalPath?: boolean } = {},
): FileLocation | undefined {
  const match =
    /^(.*?)(?::(\d+)(?::(\d+))?(?:[-–](\d+)(?::(\d+))?)?|#[Ll](\d+)(?:[Cc](\d+))?(?:[-–][Ll]?(\d+)(?:[Cc](\d+))?)?)$/.exec(
      href,
    );
  let path = match?.[1] ?? href;
  // Split link syntax before decoding so escaped filename characters stay literal.
  const fileUri = /^file:/i.test(path);
  if (/[\r\n\0]/.test(path) || ((!literalPath || fileUri) && /[?#]/.test(path)))
    return;
  try {
    if (fileUri) {
      const url = new URL(path);
      path = decodeURIComponent(url.pathname);
      if (url.host && url.host !== "localhost") path = `//${url.host}${path}`;
    } else {
      if (!literalPath) path = decodeURIComponent(path);
      if (
        !/^[a-z]:[\\/]/i.test(path) &&
        (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("//"))
      )
        return;
    }
  } catch {
    return;
  }
  // Markdown links can use a URL pathname for a Windows drive path.
  path = path.replace(/^\/([a-z]:[\\/])/i, "$1");
  if (!path || /[\r\n\0]/.test(path)) return;
  if (!/^(?:[a-z]:[\\/]|\/|\.\.?[\\/])/i.test(path)) {
    if (!path.includes("/") && !path.includes("\\") && !path.includes("."))
      return;
    path = `./${path}`;
  }
  const location: FileLocation = { path };
  if (match) {
    const parts = match.slice(match[2] ? 2 : 6, match[2] ? 6 : 10);
    for (const [i, key] of (
      ["line", "column", "endLine", "endColumn"] as const
    ).entries()) {
      if (parts[i]) {
        const number = Number(parts[i]);
        if (!Number.isSafeInteger(number) || number < 1) return;
        location[key] = number;
      }
    }
    if (location.endLine && location.line && location.endLine < location.line)
      return;
  }
  return location;
}
export function fileLocationSuffix(
  location: Omit<FileLocation, "path">,
): string {
  const { line, column, endLine, endColumn } = location;
  if (line == null) return "";
  const lines =
    endLine != null && endLine !== line
      ? `lines ${line}-${endLine}`
      : `line ${line}`;
  const columns =
    column == null
      ? ""
      : endColumn != null && endColumn !== column
        ? `, columns ${column}-${endColumn}`
        : `, column ${column}`;
  return ` (${lines}${columns})`;
}

import type { PluginDesktopWindowOptions } from "@yomni/contracts";

export function validateDesktopWindow(value: PluginDesktopWindowOptions): void {
  if (
    !value ||
    (value.presentation !== undefined &&
      value.presentation !== "overlay" &&
      value.presentation !== "app") ||
    typeof value.id !== "string" ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(value.id) ||
    typeof value.title !== "string" ||
    value.title.length > 200 ||
    typeof value.html !== "string" ||
    value.html.length > 12 * 1024 * 1024 ||
    !Number.isInteger(value.width) ||
    !Number.isInteger(value.height) ||
    value.width < 64 ||
    value.height < 64 ||
    value.width > 1024 ||
    value.height > 1024
  )
    throw new Error("Invalid desktop window options");
}

export function validateDesktopMessage(
  value: unknown,
  limit = 1024 * 1024,
): void {
  const json = JSON.stringify(value);
  if (json === undefined || json.length > limit)
    throw new Error("Desktop window message exceeds limit");
}

export function desktopDocument(html: string, app = false): string {
  const policy =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><style>html,body{margin:0;${app ? "color-scheme:light dark" : "background:transparent!important;overflow:hidden"}}</style>${html}`;
}

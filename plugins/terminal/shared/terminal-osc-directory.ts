export function terminalOscDirectory(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "file:" || url.search || url.hash) return;
    // The authority names the reporting shell, so only the directory is needed.
    const path = decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i, "$1");
    if (/^(?:[a-z]:\/|\/)/i.test(path) && !/[\0\r\n]/.test(path)) return path;
  } catch {
    return;
  }
}

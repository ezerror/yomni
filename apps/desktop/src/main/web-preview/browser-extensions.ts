import type { Session } from "electron";
export function isLoadedExtensionUrl(session: Session, value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === "chrome-extension:" &&
      Boolean(session.extensions.getExtension(url.hostname))
    );
  } catch {
    return false;
  }
}
export function extensionPage(
  session: Session,
  id: string,
  preferOptions = false,
): string | undefined {
  const extension = session.extensions.getExtension(id);
  if (!extension) return;
  const manifest = extension.manifest as Record<string, unknown>;
  const action = (manifest.action ?? manifest.browser_action) as
    | { default_popup?: unknown }
    | undefined;
  const options = manifest.options_ui as { page?: unknown } | undefined;
  const page = preferOptions
    ? (options?.page ?? manifest.options_page)
    : (action?.default_popup ?? options?.page ?? manifest.options_page);
  if (
    typeof page !== "string" ||
    !page ||
    /^[a-z]+:|^[/\\]/i.test(page) ||
    page.split(/[\\/]/).includes("..")
  )
    return;
  const url = new URL(page, "chrome-extension://" + id + "/");
  return url.protocol === "chrome-extension:" && url.hostname === id
    ? url.href
    : undefined;
}

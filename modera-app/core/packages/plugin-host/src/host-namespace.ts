/** Host command owners are reserved independently of capability provider owners. */
export function isHostCommandNamespace(owner: string): boolean {
  return (
    owner === "host" ||
    owner.startsWith("host.") ||
    [
      "pal.fs",
      "pal.process",
      "pal.clipboard",
      "pal.files",
      "pal.browser",
    ].includes(owner)
  );
}
/** Capability namespaces are not command IDs and retain their own ownership. */
export function isHostNamespace(owner: string): boolean {
  return (
    isHostCommandNamespace(owner) ||
    ["fs", "process", "clipboard", "files", "browser"].includes(owner)
  );
}

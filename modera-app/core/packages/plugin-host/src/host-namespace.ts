/** New host capabilities use host.*; these names predate that namespace. */
export function isHostNamespace(owner: string): boolean {
  return (
    owner === "host" ||
    owner.startsWith("host.") ||
    ["fs", "process", "clipboard", "files", "browser"].includes(owner)
  );
}

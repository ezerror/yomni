/** Reserved host roots cannot be claimed by plugin registrations. Trust still requires a live host entry. */
export function isHostNamespace(owner: string): boolean {
  return [
    "pal.host",
    "pal.fs",
    "pal.process",
    "pal.clipboard",
    "pal.files",
  ].some((root) => owner === root || owner.startsWith(root + "."));
}

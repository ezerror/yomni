/** Reserved host roots cannot be claimed by plugin registrations. Trust still requires a live host entry. */
export function isHostNamespace(owner: string): boolean {
  return [
    "yomni.host",
    "yomni.fs",
    "yomni.process",
    "yomni.clipboard",
    "yomni.files",
    "yomni.toast",
    "yomni.message",
    "yomni.dialog",
    "yomni.picker",
    "yomni.tasks",
    "yomni.notification",
    "yomni.frontend",
  ].some((root) => owner === root || owner.startsWith(root + "."));
}

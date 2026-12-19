import type { ApplicationPlatform } from "@yomni/contracts/platform-window";
import { domainProjectId } from "../../scope";

export type RendererScope = { revisions: object; account: string; owner: string; presentation?: "message" };
// A provider replaces its revision map on code changes. Only source text is
// shared across authorized mounts; factories always receive the new port.
const sources = new WeakMap<object, Map<string, Promise<string>>>();

export function rendererSource(
  platform: ApplicationPlatform,
  id: string,
  projectId: string | undefined,
  revision: number,
  binding: RendererScope,
): Promise<string> {
  const project = domainProjectId(projectId);
  const key = JSON.stringify([binding.account, binding.owner, project, id, revision, binding.presentation]);
  let texts = sources.get(binding.revisions);
  if (!texts) {
    texts = new Map();
    sources.set(binding.revisions, texts);
  }
  let request = texts.get(key);
  if (!request) {
    const start = performance.now();
    request = platform.ui.hostRenderer({
      id,
      ...(project ? { projectId: project } : {}),
      ...(binding.presentation ? { presentation: binding.presentation } : {}),
    });
    texts.set(key, request);
    void request.then(
      () => performance.measure("yomni:trusted-renderer:fetch", { start }),
      () => texts.delete(key),
    );
  }
  return request;
}

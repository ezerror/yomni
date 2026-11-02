import { isRemotePath } from "@anypal/plugin-sdk/workspace-path";
import type { ModelRequest } from "@anypal/contracts";
/** Native CLI subprocesses remain local. Remote resources require a declared transport owner. */
export async function stageRemoteAttachment(
  path: string,
  request: ModelRequest,
): Promise<string> {
  request.signal.throwIfAborted();
  if (isRemotePath(request.workspacePath) || isRemotePath(path))
    throw new Error(
      "SSH CLI execution is unavailable; select an API model and remote tools",
    );
  return path;
}
export async function releaseRemoteAttachments(
  _request: ModelRequest,
): Promise<void> {}

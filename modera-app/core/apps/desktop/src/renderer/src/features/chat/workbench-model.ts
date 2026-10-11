import type { ModelSelection } from "@modera/contracts";
import { workbenchSelectionSchema } from "../../app/model-selection-schema";

export const workbenchModelKey = (
  projectId: string,
  contributionId: string,
  workspaceKey: string,
) =>
  `modera.workbench.model.v1:${[projectId, contributionId, workspaceKey].map(encodeURIComponent).join(":")}`;

export function readWorkbenchModel(key: string): ModelSelection | undefined {
  try {
    const value = localStorage.getItem(key);
    if (!value || value.length > 2000) return;
    const parsed = workbenchSelectionSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return;
  }
}

export function writeWorkbenchModel(
  key: string,
  selection?: ModelSelection,
): void {
  if (selection)
    localStorage.setItem(
      key,
      JSON.stringify(workbenchSelectionSchema.parse(selection)),
    );
  else localStorage.removeItem(key);
}

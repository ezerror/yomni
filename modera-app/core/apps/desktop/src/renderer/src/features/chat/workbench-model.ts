import { z } from "zod";
import type { ModelSelection } from "@modera/contracts";

const selectionSchema = z.object({
  profileId: z.string().min(1).max(200),
  model: z.string().min(1).max(400),
  reasoningEffort: z.enum(["none", "minimal", "low", "medium", "high", "xhigh"]),
  cliReasoning: z.string().max(200).optional(),
}).strict();

export const workbenchModelKey = (projectId: string, contributionId: string, workspaceKey: string) =>
  `modera.workbench.model.v1:${[projectId, contributionId, workspaceKey].map(encodeURIComponent).join(":")}`;

export function readWorkbenchModel(key: string): ModelSelection | undefined {
  try {
    const value = localStorage.getItem(key);
    if (!value || value.length > 2000) return;
    const parsed = selectionSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch { return; }
}

export function writeWorkbenchModel(key: string, selection?: ModelSelection): void {
  if (selection) localStorage.setItem(key, JSON.stringify(selectionSchema.parse(selection)));
  else localStorage.removeItem(key);
}

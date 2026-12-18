import { expect, it, vi } from "vitest";
import { conversationWorkspace } from "../ui/app/conversation-workspace";

const metadata = vi.hoisted(() => vi.fn());
const project = vi.hoisted(() => vi.fn());
vi.mock("@yomni/plugin-sdk/application-clients", () => ({
  applicationServices: () => ({
    conversations: { getWorkspaceMetadata: metadata },
    projects: { get: project },
  }),
}));

it("resolves session, scheduled and project locations from metadata without loading the transcript", async () => {
  metadata.mockResolvedValueOnce({ projectId: "p", workspaceBinding: { path: "bound" }, scheduledWorkspace: { path: "task" } })
    .mockResolvedValueOnce({ projectId: "p", scheduledWorkspace: { path: "task" } })
    .mockResolvedValueOnce({ projectId: "p" });
  project.mockResolvedValue({ path: "root" });
  expect(await conversationWorkspace("p", "s")).toMatchObject({ source: "session", path: "bound" });
  expect(await conversationWorkspace("p", "s")).toMatchObject({ source: "task", path: "task" });
  expect(await conversationWorkspace("p", "s")).toMatchObject({ source: "project", path: "root" });
  expect(project).toHaveBeenCalledOnce();
});

it("rejects missing or moved sessions instead of returning the wrong project", async () => {
  metadata.mockResolvedValueOnce(null).mockResolvedValueOnce({ projectId: "other" });
  await expect(conversationWorkspace("p", "s")).rejects.toThrow();
  await expect(conversationWorkspace("p", "s")).rejects.toThrow();
});

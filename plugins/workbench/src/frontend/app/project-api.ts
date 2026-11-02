import { workbenchServices } from "../services";
import { discardProjectComposerDrafts } from "./composer-draft-store";
import { domainProjectId } from "./project-scope";

export const projectApi = {
  async select(scope: string) {
    const id = domainProjectId(scope);
    if (id) await workbenchServices().projects.select(id);
  },
  rename: (id: string, name: string) =>
    workbenchServices().projects.rename(id, name),
  async remove(id: string) {
    await workbenchServices().projects.remove(id);
    discardProjectComposerDrafts(id);
  },
};

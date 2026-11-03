import type { applicationServices } from "@anypal/plugin-sdk/application-clients";
import { domainProjectId } from "./project-scope";

export function projectApi(services: ReturnType<typeof applicationServices>) {
  return {
    async select(scope: string) {
      const id = domainProjectId(scope);
      if (id) await services.projects.select(id);
    },
    rename: (id: string, name: string) => services.projects.rename(id, name),
    remove: (id: string) => services.projects.remove(id),
  };
}

import {
  PROJECT_CATALOG_CONTRACT,
  PROJECT_OPERATIONS_CONTRACT,
  type PluginAccessDefinition,
  type PluginPermissionDefinition,
  type PluginServiceMethod,
  type ServiceCallContext,
} from "@anypal/contracts";
import type { PluginSource } from "@anypal/plugin-host";
import { z } from "zod";
import type { ProjectService } from "../../projects/project-service";

const OWNER = "pal.app-projects";
const READ = `${OWNER}.read`;
const WRITE = `${OWNER}.write`;
const id = z.string().min(1).max(80);
const path = z.string().min(1).max(4096);
const name = z.string().trim().min(1).max(80);
const target = z.object({ id }).strict();

export interface ProjectProviderPorts {
  listOpeners(projectId: string): unknown;
  openProjectWith(
    opener: string,
    path: string,
    projectId: string,
  ): Promise<boolean>;
  revealPath(path: string): Promise<string>;
  remove(projectId: string): Promise<void>;
}

/** Domain implementation stays private; every consumer uses the same service declarations. */
export function projectsSource(
  projects: ProjectService,
  ports: ProjectProviderPorts,
): PluginSource {
  const permissions: readonly PluginPermissionDefinition[] = [
    {
      id: READ,
      title: "Read projects",
      description: "Read the project catalog and observe its changes",
      scope: "global",
    },
    {
      id: WRITE,
      title: "Manage projects",
      description: "Create, update, remove and open projects",
      scope: "global",
    },
  ];
  const readMethods = ["list", "snapshot", "get", "openers", "workspacePath"];
  const writeMethods = [
    "importDirectory",
    "createDirectory",
    "ensureWorkspace",
    "select",
    "rename",
    "relocate",
    "remove",
    "openWith",
    "reveal",
  ];
  const access: PluginAccessDefinition[] = [
    ...readMethods.map(
      (operation): PluginAccessDefinition => ({
        id: `${OWNER}.catalog.${operation}`,
        title: operation,
        description: `Project catalog: ${operation}`,
        effect: "read",
        scope: "global",
        target: {
          kind: "service-method",
          contract: PROJECT_CATALOG_CONTRACT.contract,
          operation,
        },
      }),
    ),
    ...writeMethods.map(
      (operation): PluginAccessDefinition => ({
        id: `${OWNER}.operations.${operation}`,
        title: operation,
        description: `Project operation: ${operation}`,
        effect:
          operation === "openWith" || operation === "reveal"
            ? "external"
            : "write",
        scope: "global",
        target: {
          kind: "service-method",
          contract: PROJECT_OPERATIONS_CONTRACT.contract,
          operation,
        },
      }),
    ),
    {
      id: `${OWNER}.catalog.changed`,
      title: "Project changes",
      description: "Observe committed project catalog changes",
      effect: "observe",
      scope: "global",
      target: {
        kind: "service-event",
        contract: PROJECT_CATALOG_CONTRACT.contract,
        operation: "changed",
      },
    },
  ];
  const projectId = (value: unknown, context: ServiceCallContext) => {
    const selected = target.parse(value).id;
    if (context.projectId && context.projectId !== selected)
      throw new Error("Project scope mismatch");
    return selected;
  };
  const method = (
    permission: string,
    call: PluginServiceMethod["call"],
  ): PluginServiceMethod => ({ requiredPermissions: [permission], call });
  return {
    manifest: {
      id: OWNER,
      name: "Projects",
      apiVersion: 1,
      version: "1.0.0",
      main: "embedded",
      activationScope: "global",
      category: "system",
      permissions: [READ, WRITE],
      contributions: ["permissions"],
      declarations: { provides: { permissions, access } },
      provides: {
        [`${OWNER}.catalog`]: PROJECT_CATALOG_CONTRACT,
        [`${OWNER}.operations`]: PROJECT_OPERATIONS_CONTRACT,
      },
    },
    async load() {
      return {
        async activate() {
          return {
            permissions,
            services: {
              [`${OWNER}.catalog`]: {
                ...PROJECT_CATALOG_CONTRACT,
                methods: {
                  list: method(READ, async () => projects.snapshot()),
                  snapshot: method(READ, async () =>
                    projects.versionedSnapshot(),
                  ),
                  get: method(READ, async (input, context) =>
                    projects.get(projectId(input, context)),
                  ),
                  openers: method(READ, async (input, context) => {
                    const selected = projectId(input, context);
                    return projects.get(selected).source === "ssh"
                      ? []
                      : ports.listOpeners(selected);
                  }),
                  workspacePath: method(READ, async (input, context) => {
                    const value = z
                      .object({ id, sessionId: z.string().uuid().optional() })
                      .strict()
                      .parse(input);
                    projectId({ id: value.id }, context);
                    return projects.workspacePath(value.id, value.sessionId);
                  }),
                },
                events: {
                  changed: {
                    requiredPermissions: [READ],
                    subscribe: (emit) => projects.onChanged(emit),
                  },
                },
              },
              [`${OWNER}.operations`]: {
                ...PROJECT_OPERATIONS_CONTRACT,
                methods: {
                  importDirectory: method(WRITE, async (input, context) => {
                    const value = z
                      .object({ path, displayName: name.optional() })
                      .strict()
                      .parse(input);
                    await projects.importDirectory(
                      value.path,
                      value.displayName,
                      context.signal,
                    );
                  }),
                  createDirectory: method(WRITE, async (input, context) => {
                    const value = z
                      .object({ parent: path, name })
                      .strict()
                      .parse(input);
                    await projects.createDirectory(
                      value.parent,
                      value.name,
                      context.signal,
                    );
                  }),
                  ensureWorkspace: method(WRITE, async (input, context) => {
                    const value = z
                      .object({ id, sessionId: z.string().uuid() })
                      .strict()
                      .parse(input);
                    context.signal.throwIfAborted();
                    return projects.ensureWorkspace(
                      projectId({ id: value.id }, context),
                      value.sessionId,
                    );
                  }),
                  select: method(WRITE, async (input, context) => {
                    await projects.select(
                      projectId(input, context),
                      context.signal,
                    );
                  }),
                  rename: method(WRITE, async (input, context) => {
                    const value = z.object({ id, name }).strict().parse(input);
                    await projects.rename(
                      projectId({ id: value.id }, context),
                      value.name,
                      context.signal,
                    );
                  }),
                  relocate: method(WRITE, async (input, context) => {
                    const value = z.object({ id, path }).strict().parse(input);
                    await projects.relocate(
                      projectId({ id: value.id }, context),
                      value.path,
                      context.signal,
                    );
                  }),
                  remove: method(WRITE, async (input, context) => {
                    await ports.remove(projectId(input, context));
                  }),
                  openWith: method(WRITE, async (input, context) => {
                    const value = z
                      .object({ id, opener: id })
                      .strict()
                      .parse(input);
                    const project = projects.get(
                      projectId({ id: value.id }, context),
                    );
                    if (project.source === "ssh")
                      throw new Error("远程项目请在 PAL 的文件面板中打开");
                    await projects.assertLocalDirectory(project.id);
                    context.signal.throwIfAborted();
                    if (
                      !(await ports.openProjectWith(
                        value.opener,
                        project.path,
                        project.id,
                      ))
                    )
                      throw new Error("Editor unavailable");
                  }),
                  reveal: method(WRITE, async (input, context) => {
                    const project = projects.get(projectId(input, context));
                    if (project.source === "ssh")
                      throw new Error("远程目录不能在本机文件管理器中打开");
                    await projects.assertLocalDirectory(project.id);
                    context.signal.throwIfAborted();
                    const error = await ports.revealPath(project.path);
                    if (error) throw new Error(error);
                  }),
                },
              },
            },
          };
        },
      };
    },
  };
}

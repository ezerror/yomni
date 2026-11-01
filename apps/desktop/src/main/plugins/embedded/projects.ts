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
import {
  accessGroup,
  accessOperationId,
  describeAccess,
  type AccessDescription,
} from "./access-presentation";

const OWNER = "pal.app-projects";
const READ = `${OWNER}.read`;
const WRITE = `${OWNER}.write`;
const id = z.string().min(1).max(80);
const path = z.string().min(1).max(4096);
const name = z.string().trim().min(1).max(80);
const target = z.object({ id }).strict();
const GROUP = accessGroup("pal.projects", "Projects", "项目");
const descriptions: Record<string, AccessDescription> = {
  list: [
    "List projects",
    "Read registered projects and the current selection",
    "列出项目",
    "读取已登记项目与当前选中项目",
  ],
  snapshot: [
    "Read project snapshot",
    "Read the project catalog with its revision",
    "读取项目快照",
    "读取项目目录及其版本",
  ],
  get: [
    "Read project details",
    "Read a project's name, location and connection settings",
    "读取项目详情",
    "读取项目名称、位置和连接设置",
  ],
  openers: [
    "List project editors",
    "Read applications available to open a local project",
    "列出项目编辑器",
    "读取可打开本地项目的应用列表",
  ],
  workspacePath: [
    "Read workspace location",
    "Resolve the working directory for a project or conversation",
    "读取工作区位置",
    "查询项目或会话使用的工作目录",
  ],
  importDirectory: [
    "Import a project",
    "Register an existing directory as a project",
    "导入项目",
    "将现有目录登记为项目",
  ],
  createDirectory: [
    "Create a project directory",
    "Create a directory and register it as a project",
    "创建项目目录",
    "创建目录并登记为项目",
  ],
  ensureWorkspace: [
    "Prepare a conversation workspace",
    "Create or reuse the working directory for a conversation",
    "准备会话工作区",
    "为会话创建或复用工作目录",
  ],
  select: [
    "Select a project",
    "Change the current project",
    "切换项目",
    "修改当前选中的项目",
  ],
  rename: [
    "Rename a project",
    "Change the project display name",
    "重命名项目",
    "修改项目显示名称",
  ],
  relocate: [
    "Change project location",
    "Update the directory associated with a project",
    "更改项目位置",
    "修改项目关联的目录",
  ],
  remove: [
    "Remove a project",
    "Remove a project from the application and clean up its registration",
    "移除项目",
    "从应用移除项目并清理登记信息",
  ],
  openWith: [
    "Open a project in an editor",
    "Launch a selected external editor for a local project",
    "在编辑器中打开项目",
    "使用选定的外部编辑器打开本地项目",
  ],
  reveal: [
    "Reveal a project directory",
    "Open a local project directory in the system file manager",
    "显示项目目录",
    "在系统文件管理器中打开本地项目目录",
  ],
};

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
    {
      id: READ,
      ...describeAccess(GROUP, [
        "Read projects",
        "Read project details, working directories and catalog changes",
        "读取项目",
        "读取项目详情、工作目录和目录变化",
      ]),
      effect: "read",
      scope: "global",
      target: { kind: "permission", id: READ },
    },
    {
      id: WRITE,
      ...describeAccess(GROUP, [
        "Manage projects",
        "Create, update, remove and open projects",
        "管理项目",
        "创建、修改、移除和打开项目",
      ]),
      effect: "write",
      scope: "global",
      target: { kind: "permission", id: WRITE },
    },
    ...readMethods.map(
      (operation): PluginAccessDefinition => ({
        id: accessOperationId(`${OWNER}.catalog`, operation),
        ...describeAccess(GROUP, descriptions[operation]!),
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
        id: accessOperationId(`${OWNER}.operations`, operation),
        ...describeAccess(GROUP, descriptions[operation]!),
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
      ...describeAccess(GROUP, [
        "Observe project changes",
        "Receive project catalog updates after they are saved",
        "订阅项目变化",
        "接收项目目录保存后的更新",
      ]),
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
          await projects.initialize();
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

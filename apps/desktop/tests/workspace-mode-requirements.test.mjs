import { it, expect } from "vitest";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import Ajv from "ajv";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  HOST_CAPABILITIES,
  WORKSPACE_MODE_KIND,
  WORKSPACE_MODE_SLOT,
  hostCompatibilityIssues,
  requiredHostCapabilities,
} from "@yomni/contracts";
import { inferHostRequirements } from "../../../packages/plugin-build/dist/requirements.mjs";

const routingCapability = "yomni.ui.workspace-mode.conversation-routing";
const layoutCapability = "yomni.ui.workspace-mode.layout";
it("requires shared-layout support for a mode opting into a persistent shell", () => {
  const shared = mode({ layout: "shared" });
  expect(requiredHostCapabilities(shared)[layoutCapability]).toBe(2);
  const oldHost = { ...HOST_CAPABILITIES };
  oldHost[layoutCapability] = 1;
  expect(hostCompatibilityIssues(shared, oldHost)).toContain(
    `Unsupported host capability: ${layoutCapability}@2`,
  );
  expect(hostCompatibilityIssues(mode(), oldHost)).toEqual([]);
});
it("only requires sidebar section support for explicitly shared navigation", () => {
  const capability = "yomni.ui.workspace-mode.sidebar-section";
  const section = mode({ layout: "shared", sidebarSection: true });
  const oldHost = { ...HOST_CAPABILITIES };
  delete oldHost[capability];
  expect(hostCompatibilityIssues(section, oldHost)).toContain(
    `Unsupported host capability: ${capability}@1`,
  );
  expect(hostCompatibilityIssues(mode({ layout: "shared" }), oldHost)).toEqual([]);
});
it("admits shared and legacy mode content through the published workspace kind", async () => {
  const manifest = JSON.parse(
    await readFile(
      new URL("../../../plugins/workbench/yomni-manifest.json", import.meta.url),
      "utf8",
    ),
  );
  const kind = manifest.declarations.provides.kinds.find(
    (item) => item.id === WORKSPACE_MODE_KIND,
  );
  const validate = new Ajv({ strict: false }).compile(kind.contentSchema);
  const content = mode().declarations.consumes.slots[0].content;
  expect(validate(content)).toBe(true);
  expect(validate({ ...content, layout: "shared", sidebarSection: true })).toBe(true);
  expect(validate({ ...content, layout: "shared" })).toBe(true);
});
const mode = (
  content = {},
  target = { slot: WORKSPACE_MODE_SLOT, version: 1 },
) => ({
  apiVersion: 1,
  id: "example.research",
  name: "Research",
  version: "1.0.0",
  main: "dist/index.cjs",
  permissions: [],
  declarations: {
    consumes: {
      slots: [
        {
          id: "example.research.mode",
          target,
          commands: ["example.research.resolve"],
          content: {
            title: "Research",
            component: { module: "mode", export: "default" },
            props: {},
            ...content,
          },
        },
      ],
    },
  },
});

async function sourceFixture(source, run) {
  const root = await mkdtemp(
    join(tmpdir(), "yomni-workspace-mode-requirements-"),
  );
  try {
    await mkdir(join(root, "ui"));
    await writeFile(
      join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          paths: {
            "@yomni/contracts": [
              fileURLToPath(
                new URL(
                  "../../../packages/contracts/src/index.ts",
                  import.meta.url,
                ),
              ),
            ],
          },
        },
      }),
    );
    await writeFile(join(root, "ui/mode.ts"), source);
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it.each([
  { resolveConversation: "example.research.resolve" },
  { conversationSource: "project" },
])(
  "infers conversation routing from optional workspace-mode metadata: %j",
  async (content) => {
    await sourceFixture("export {};", async (root) => {
      for (const target of [
        { slot: WORKSPACE_MODE_SLOT, version: 1 },
        { kind: WORKSPACE_MODE_KIND, version: 1 },
      ]) {
        const manifest = mode(content, target);
        expect(requiredHostCapabilities(manifest)[routingCapability]).toBe(1);
        expect(inferHostRequirements(root, manifest)[routingCapability]).toBe(
          1,
        );
        const oldHost = { ...HOST_CAPABILITIES };
        delete oldHost[routingCapability];
        expect(hostCompatibilityIssues(manifest, oldHost)).toContain(
          `Unsupported host capability: ${routingCapability}@1`,
        );
      }
    });
  },
);

it("keeps version-one workspace contributions compatible when they do not use conversation routing", () => {
  const legacy = mode();
  const oldHost = { ...HOST_CAPABILITIES };
  delete oldHost[routingCapability];
  expect(requiredHostCapabilities(legacy)["yomni.ui.workspace-mode"]).toBe(1);
  expect(requiredHostCapabilities(legacy)).not.toHaveProperty(
    routingCapability,
  );
  expect(hostCompatibilityIssues(legacy, oldHost)).toEqual([]);
  expect(
    requiredHostCapabilities(
      mode(
        {
          resolveConversation: "example.research.resolve",
          conversationSource: "project",
        },
        { slot: "example.other-slot", version: 1 },
      ),
    ),
  ).not.toHaveProperty(routingCapability);
});

it.each([
  'import type { WorkspaceModeSnapshot } from "@yomni/contracts"; export const target = (snapshot: WorkspaceModeSnapshot) => snapshot.navigation?.contextKey;',
  'import type { WorkspaceConversationResolutionInput, WorkspaceConversationResolutionResult } from "@yomni/contracts"; export const resolve = (input: WorkspaceConversationResolutionInput): WorkspaceConversationResolutionResult => input.projectId ? {contextKey: input.sessionId} : null;',
  'import type { WorkspaceModeConversationRouting } from "@yomni/contracts"; export const command = (routing: WorkspaceModeConversationRouting) => routing.resolveConversation;',
  'import type { WorkspaceModeNavigation } from "@yomni/contracts"; export const target = (navigation: WorkspaceModeNavigation) => [navigation.id, navigation.sessionId];',
])(
  "infers routing requirements from its published contract members",
  async (source) => {
    await sourceFixture(source, async (root) => {
      const result = inferHostRequirements(root, mode());
      expect(result).toMatchObject({
        "yomni.ui.workspace-mode": 1,
        [routingCapability]: 1,
      });
      expect(
        Object.keys(result).filter((key) => key.startsWith(routingCapability)),
      ).toEqual([routingCapability]);
    });
  },
);

it("does not require routing for ordinary workspace snapshot access", async () => {
  await sourceFixture(
    'import type { PluginWorkspaceModeProps } from "@yomni/contracts"; export const render = (props: PluginWorkspaceModeProps) => props.snapshot.projectId;',
    async (root) => {
      const result = inferHostRequirements(root, mode());
      expect(result["yomni.ui.workspace-mode"]).toBe(1);
      expect(result).not.toHaveProperty(routingCapability);
    },
  );
});

it.each([
  'import type { PluginWorkspaceModeProps } from "@yomni/contracts"; export const render = (props: PluginWorkspaceModeProps) => props.renderLayout({sidebar: null, main: null});',
  'import type { PluginWorkspaceModeProps } from "@yomni/contracts"; export const render = ({renderLayout}: PluginWorkspaceModeProps) => renderLayout({sidebar: null, main: null});',
  'import type { PluginWorkspaceModeProps } from "@yomni/contracts"; export const render = (props: PluginWorkspaceModeProps) => props["renderLayout"]({sidebar: null, main: null});',
])(
  "requires shared-layout support only for modes using that renderer",
  async (source) => {
    await sourceFixture(source, async (root) => {
      const requirements = inferHostRequirements(root, mode());
      expect(requirements[layoutCapability]).toBe(
        HOST_CAPABILITIES[layoutCapability],
      );
      const oldHost = { ...HOST_CAPABILITIES };
      delete oldHost[layoutCapability];
      expect(
        hostCompatibilityIssues(
          { ...mode(), requiresHost: requirements },
          oldHost,
        ),
      ).toContain(
        `Unsupported host capability: ${layoutCapability}@${requirements[layoutCapability]}`,
      );
      expect(hostCompatibilityIssues(mode(), oldHost)).toEqual([]);
    });
  },
);

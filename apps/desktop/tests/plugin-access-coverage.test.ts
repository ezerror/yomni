import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readPluginManifest } from "./fixtures/plugin-package";
import { collectPluginAccess } from "@yomni/ui/plugin-access-catalog";
import { createSkillSource } from "@yomni/plugin-sdk/skill-source";
import type { PluginContext } from "@yomni/contracts";

const directory = fileURLToPath(new URL("../../../plugins", import.meta.url));
const manifests = readdirSync(directory, { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isDirectory() &&
      existsSync(join(directory, entry.name, "yomni-manifest.json")),
  )
  .map((entry) => readPluginManifest(join(directory, entry.name)));

describe("built-in plugin access coverage", () => {
  it("describes every operation of the plugin-creation skill source as read-only", () => {
    const manifest = manifests.find(
      (row) => row.id === "yomni.plugin-manager",
    )!;
    const source = createSkillSource(
      {
        pluginId: manifest.id,
        signal: new AbortController().signal,
      } as PluginContext,
      [],
      "coverage",
    );
    const definitions = (manifest.declarations?.provides?.access ?? []).filter(
      (row) =>
        row.target.kind === "service-method" &&
        row.target.contract === source.contract,
    );
    expect(
      definitions
        .map(
          (row) => row.target.kind === "service-method" && row.target.operation,
        )
        .sort(),
    ).toEqual(Object.keys(source.methods ?? {}).sort());
    for (const definition of definitions) {
      expect(definition.effect).toBe("read");
      expect(definition.effects).toEqual(["read"]);
    }
  });
  it.each(manifests)(
    "$id describes every registered command, including private commands",
    (manifest) => {
      const provides = manifest.declarations?.provides;
      const definitions = provides?.access ?? [];
      for (const command of provides?.commands ?? []) {
        const matching = definitions.filter(
          (entry) =>
            entry.target.kind === "command" && entry.target.id === command.id,
        );
        expect(matching, command.id).toHaveLength(1);
      }
      for (const service of Object.values(manifest.provides ?? {})) {
        expect(
          definitions.some(
            (entry) =>
              (entry.target.kind === "service-method" ||
                entry.target.kind === "service-event") &&
              entry.target.contract === service.contract,
          ),
          `${manifest.id}: ${service.contract}`,
        ).toBe(true);
      }
      for (const entry of definitions) {
        const translated = entry.locales?.["zh-CN"] ?? entry.locales?.zh;
        const translatedGroup =
          entry.group?.locales?.["zh-CN"] ?? entry.group?.locales?.zh;
        expect(entry.group?.id, entry.id).toBeTruthy();
        expect(entry.group?.title, entry.id).toBeTruthy();
        expect(translatedGroup?.title, entry.id).toBeTruthy();
        expect(entry.title, entry.id).not.toMatch(/[\u4e00-\u9fff]/u);
        expect(entry.description, entry.id).not.toMatch(/[\u4e00-\u9fff]/u);
        expect(entry.title, entry.id).toBeTruthy();
        expect(entry.description, entry.id).toBeTruthy();
        expect(translated?.title, entry.id).toBeTruthy();
        expect(translated?.description, entry.id).toBeTruthy();
        expect(entry.effect, entry.id).not.toBe("unspecified");
        expect(entry.effects ?? [entry.effect], entry.id).toContain(
          entry.effect,
        );
      }
    },
  );

  it.each(manifests)(
    "$id shows its private commands only in its own declared capabilities",
    (manifest) => {
      const definitions = manifest.declarations?.provides?.access ?? [];
      const result = collectPluginAccess(manifest, [], undefined, "en");
      for (const command of manifest.declarations?.provides?.commands ?? []) {
        const declaration = definitions.find(
          (entry) =>
            entry.target.kind === "command" && entry.target.id === command.id,
        );
        expect(declaration, command.id).toBeDefined();
        const own = result.provided.find((row) => row.id === declaration!.id);
        expect(own, command.id).toBeDefined();
        expect(own?.effect, command.id).not.toBe("unspecified");
        expect(
          result.catalog.some((row) => row.id === declaration!.id),
          command.id,
        ).toBe(command.visibility === "public");
      }
    },
  );

  it("keeps agent configuration operations in one readable business group", () => {
    const agents = manifests.find(
      (manifest) => manifest.id === "yomni.agents",
    )!;
    const { provided } = collectPluginAccess(agents, [], undefined, "zh-CN");
    expect(
      new Set(
        provided
          .filter((row) => !row.id.startsWith("yomni.agents.tools."))
          .map((row) => row.group.id),
      ),
    ).toEqual(new Set(["yomni.agents"]));
    expect(
      provided.find((row) => row.id === "yomni.agents.source.list")?.title,
    ).toBe("列出可用智能体与团队");
    expect(
      provided.find((row) => row.id === "yomni.agents.source.resolve")?.title,
    ).toBe("读取所选执行策略");
    expect(
      provided.find((row) => row.id === "yomni.agents.settings.save")?.effects,
    ).toContain("write");
  });

  it.each([
    ["en", "Companions", "Read companion data", "Manage companion data"],
    ["zh-CN", "伙伴", "读取伙伴资料", "管理伙伴资料"],
  ])(
    "presents complete assistant capabilities in %s",
    (locale, group, read, write) => {
      const assistants = manifests.find(
        (manifest) => manifest.id === "yomni.app-assistants",
      )!;
      const result = collectPluginAccess(
        assistants,
        [],
        undefined,
        locale,
        manifests,
      );
      expect(new Set(result.provided.map((row) => row.group.id))).toEqual(
        new Set([
          "yomni.app-assistants",
          "yomni.tools",
          "yomni.agent-support",
          "yomni.agents",
        ]),
      );
      expect(
        result.provided.find((row) => row.id === "yomni.app-assistants.ui")
          ?.group.title,
      ).toBe(group);
      for (const [suffix, title, effect] of [
        ["read", read, "read"],
        ["write", write, "write"],
      ]) {
        const row = result.requested.find(
          (entry) => entry.technicalTarget === `yomni.app-assistants.${suffix}`,
        );
        expect(row?.title).toBe(title);
        expect(row?.effect).toBe(effect);
        expect(row?.description).toBeTruthy();
      }
      expect(
        new Set(
          result.provided.find(
            (row) => row.id === "yomni.app-assistants.ui",
          )?.effects,
        ),
      ).toEqual(new Set(["read", "write"]));
    },
  );
});

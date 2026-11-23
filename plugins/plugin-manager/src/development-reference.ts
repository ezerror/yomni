import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginDevelopmentCatalog } from "@yomni/contracts/plugin-catalog";

interface ReferenceEntry {
  id: string;
  section: string;
  title: string;
  path: string;
  content: string;
  imports?: string[];
  dependencies?: string[];
  format?: "source-map";
  runtime?: "frontend" | "node";
  files?: string[];
}
interface Reference {
  revision: string;
  versions: Record<string, string>;
  entries: ReferenceEntry[];
}
const sections = [
  "guides",
  "examples",
  "types",
  "services",
  "events",
  "slots",
  "kinds",
  "permissions",
  "commands",
  "access",
];
export function developmentReference(resourcePath: string) {
  let loaded: Promise<Reference> | undefined;
  const read = () =>
    (loaded ??= readFile(
      join(resourcePath, "skills/plugin-development/reference.json"),
      "utf8",
    ).then(JSON.parse) as Promise<Reference>);
  return {
    revision: async () => (await read()).revision,
    async query(
      input: Record<string, unknown>,
      live: () => Promise<PluginDevelopmentCatalog>,
    ) {
      const reference = await read();
      const section = input.section;
      const offset = input.offset === undefined ? 0 : Number(input.offset);
      const limit = input.limit === undefined ? 20 : Number(input.limit);
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 50
      )
        throw new Error("Use a nonnegative offset and limit between 1 and 50");
      if (!section)
        return {
          revision: reference.revision,
          versions: reference.versions,
          sections,
          startHere: { section: "guides", id: "guides/quick-reference.md" },
          handbook: { section: "guides", id: "guides/index.md" },
          counts: Object.fromEntries(
            ["guides", "examples", "types"].map((name) => [
              name,
              reference.entries.filter((entry) => entry.section === name)
                .length,
            ]),
          ),
          completeExamples: reference.entries
            .filter((entry) => entry.format === "source-map")
            .map(({ id, runtime, files }) => ({ id, runtime, files })),
          usage:
            "Start with guides/quick-reference.md, then the task's tutorial or complete example. Choose a section and optional query. Read an exact entry with id. Lists use item offsets; text pages use UTF-16 character offsets and nextOffset. Concatenate every page of a source-map example before parsing JSON; its keys and string values are the complete sources accepted by install. Live service methods/events report actual permissions; types provide payload signatures. Inactive providers have declarations only; availability never grants access.",
        };
      if (!sections.includes(String(section)))
        throw new Error("Choose a reference section from the directory");
      let entries: Record<string, unknown>[];
      if (["guides", "examples", "types"].includes(String(section))) {
        entries = reference.entries.filter(
          (entry) => entry.section === section,
        ) as unknown as Record<string, unknown>[];
      } else {
        const catalog = await live();
        if (section === "events") {
          entries = catalog.services.flatMap((service) =>
            Object.entries(service.events).map(([event, metadata]) => ({
              id: `${service.name}/${event}`,
              owner: service.owner,
              service: service.name,
              contract: service.contract,
              apiVersion: service.apiVersion,
              transport: service.transport,
              event,
              ...metadata,
              registered: true,
              available: service.available,
            })),
          );
        } else if (section === "services") {
          const registered = catalog.services.map((service) => ({
            id: service.name,
            ...service,
            registered: true,
          }));
          const known = new Set(registered.map((service) => service.name));
          entries = [
            ...registered,
            ...catalog.plugins.flatMap((plugin) =>
              Object.entries(plugin.provides)
                .filter(([name]) => !known.has(name))
                .map(([name, contract]) => ({
                  id: name,
                  name,
                  owner: plugin.id,
                  ...contract,
                  registered: false,
                  available: false,
                  state: plugin.state,
                  enabled: plugin.enabled,
                  methods: null,
                  events: null,
                })),
            ),
          ];
        } else if (
          section === "slots" ||
          section === "kinds" ||
          section === "permissions"
        ) {
          const registered = catalog[section].map(({ owner, definition }) => ({
            owner,
            ...definition,
            registered: true,
          }));
          const key = (entry: Record<string, unknown>) =>
            `${entry.owner}:${entry.id}:${entry.version ?? ""}`;
          const known = new Set(registered.map(key));
          entries = [
            ...registered,
            ...catalog.plugins.flatMap((plugin) =>
              (plugin.declarations.provides?.[section] ?? [])
                .map((definition) => ({
                  owner: plugin.id,
                  ...definition,
                  registered: false,
                  state: plugin.state,
                  enabled: plugin.enabled,
                }))
                .filter((entry) => !known.has(key(entry))),
            ),
          ];
        } else if (section === "commands") {
          const registered = catalog.commands.map(
            ({ owner, definition, available }) => ({
              owner,
              ...definition,
              available,
              registered: true,
            }),
          );
          const known = new Set(registered.map((entry) => entry.id));
          entries = [
            ...registered,
            ...catalog.plugins.flatMap((plugin) =>
              (plugin.declarations.provides?.commands ?? [])
                .filter((definition) => !known.has(definition.id))
                .map((definition) => ({
                  owner: plugin.id,
                  ...definition,
                  registered: false,
                  available: false,
                  state: plugin.state,
                  enabled: plugin.enabled,
                })),
            ),
          ];
        } else {
          entries = catalog.plugins.flatMap((plugin) =>
            (
              plugin.declarations.provides?.[
                section as "commands" | "access"
              ] ?? []
            ).map((definition) => ({
              owner: plugin.id,
              ...definition,
              state: plugin.state,
              enabled: plugin.enabled,
            })),
          );
        }
      }
      if (typeof input.query === "string" && input.query.trim()) {
        const words = input.query.toLowerCase().trim().split(/\s+/);
        entries = entries.filter((entry) =>
          words.every((word) =>
            JSON.stringify(entry).toLowerCase().includes(word),
          ),
        );
      }
      entries.sort((a, b) => String(a.id).localeCompare(String(b.id)));
      if (typeof input.id === "string") {
        const matches = entries.filter((entry) => entry.id === input.id);
        if (!matches.length)
          return {
            section,
            id: input.id,
            found: false,
            suggestion:
              "Search the section without id, then use the returned exact id",
          };
        if (matches.length === 1 && typeof matches[0]!.content === "string") {
          const { content, ...metadata } = matches[0]!;
          const text = content as string;
          const end = Math.min(offset + 12000, text.length);
          return {
            ...metadata,
            revision: reference.revision,
            content: text.slice(offset, end),
            nextOffset: end < text.length ? end : null,
          };
        }
        return { section, entries: matches };
      }
      return {
        section,
        total: entries.length,
        offset,
        revision: reference.revision,
        entries: entries
          .slice(offset, offset + limit)
          .map(({ content: _content, ...entry }) => {
            if (section !== "services") return entry;
            const { methods, events, ...metadata } = entry;
            return {
              ...metadata,
              methods: methods ? Object.keys(methods) : null,
              events: events ? Object.keys(events) : null,
            };
          }),
        nextOffset: offset + limit < entries.length ? offset + limit : null,
      };
    },
  };
}

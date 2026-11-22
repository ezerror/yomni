import type {
  PluginKindDefinition,
  PluginSlotDefinition,
  PluginSlotContribution,
} from "@yomni/contracts";

/** Provider local.cards returns these arrays from activate and repeats them in declarations.provides. */
export const kinds: PluginKindDefinition[] = [
  {
    id: "local.cards.item",
    version: 1,
    mode: "data",
    contextSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    contentSchema: {
      type: "object",
      properties: { title: { type: "string" } },
      required: ["title"],
      additionalProperties: false,
    },
  },
];
export const slots: PluginSlotDefinition[] = [
  {
    id: "local.cards.items",
    version: 1,
    kind: { id: "local.cards.item", version: 1 },
  },
];

/** Consumer local.greeting declares this entry in declarations.consumes.slots. No private cross-import. */
export const contribution: PluginSlotContribution = {
  id: "local.greeting.card",
  target: { slot: "local.cards.items", version: 1 },
  content: { title: "Hello" },
};

/** Use a page-bound API; only local.cards, the slot owner, mounts its concrete slot. */
export async function mountCards(
  api: import("@yomni/contracts").PluginFrontendApi,
  apply: (titles: string[]) => void,
) {
  const mount = await api.slots.mount({
    slot: "local.cards.items",
    context: {},
  });
  const stop = mount.subscribe((snapshot) =>
    apply(snapshot.contributions.map((item) => String(item.content.title))),
  );
  return async () => {
    stop();
    await mount.dispose();
  };
}

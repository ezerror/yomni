import Ajv, { type ValidateFunction } from "ajv";
import type {
  PluginMenuSlot,
  PluginMenuContribution,
  ToolContext,
  PluginUiRequest,
} from "@modera/contracts";
import type { CommandRegistry } from "./command-registry";

export class MenuSlotRegistry {
  private readonly slots = new Map<
    string,
    { owner: string; value: PluginMenuSlot; validate: ValidateFunction }
  >();
  private readonly menus = new Map<
    string,
    { owner: string; value: PluginMenuContribution }
  >();
  private readonly validator = new Ajv({ strict: false });
  constructor(
    private readonly available: (owner: string, projectId?: string) => boolean,
    private readonly commands: CommandRegistry,
  ) {}

  register(
    owner: string,
    slots: readonly PluginMenuSlot[],
    menus: readonly PluginMenuContribution[],
  ): () => void {
    const ids = new Set<string>();
    for (const value of [...slots, ...menus]) {
      if (
        !value.id.startsWith(owner + ".") ||
        value.id.length > 120 ||
        ids.has(value.id) ||
        this.slots.has(value.id) ||
        this.menus.has(value.id) ||
        !value.title.trim() ||
        value.title.length > 120
      )
        throw new Error("Invalid or duplicate menu contribution");
      ids.add(value.id);
    }
    if (slots.length > 8 || menus.length > 30)
      throw new Error("Menu contribution limit exceeded");
    const prepared = slots.map((value) => {
      if (
        value.kind !== "commandMenu" ||
        !Number.isSafeInteger(value.version) ||
        value.version < 1
      )
        throw new Error("Invalid menu slot version");
      return {
        owner,
        value: structuredClone(value),
        validate: this.validator.compile(value.contextSchema),
      };
    });
    for (const value of menus) {
      if (
        !Number.isSafeInteger(value.slotVersion) ||
        value.slotVersion < 1 ||
        typeof value.slot !== "string" ||
        value.slot.length > 120
      )
        throw new Error("Invalid menu dependency");
      this.commands.bound(owner, value.command);
    }
    const entries = menus.map((value) => ({
      owner,
      value: structuredClone(value),
    }));
    for (const entry of prepared) this.slots.set(entry.value.id, entry);
    for (const entry of entries) this.menus.set(entry.value.id, entry);
    return () => {
      for (const entry of prepared)
        if (this.slots.get(entry.value.id) === entry)
          this.slots.delete(entry.value.id);
      for (const entry of entries)
        if (this.menus.get(entry.value.id) === entry)
          this.menus.delete(entry.value.id);
    };
  }

  list(owner: string, slot: string, input: unknown, projectId?: string) {
    const position = this.slots.get(slot);
    if (
      !position ||
      position.owner !== owner ||
      !this.available(owner, projectId)
    )
      throw new Error("Menu slot unavailable");
    if (!position.validate(input)) throw new Error("Invalid menu slot context");
    return [...this.menus.values()]
      .filter(
        (entry) =>
          entry.value.slot === slot &&
          entry.value.slotVersion === position.value.version &&
          this.available(entry.owner, projectId),
      )
      .sort((a, b) => a.value.id.localeCompare(b.value.id))
      .map((entry) => ({
        id: entry.value.id,
        owner: entry.owner,
        title: entry.value.title,
      }));
  }

  async execute(
    owner: string,
    slot: string,
    id: string,
    input: unknown,
    context: ToolContext,
    request: PluginUiRequest,
  ) {
    if (
      !this.list(owner, slot, input, context.projectId).some(
        (item) => item.id === id,
      )
    )
      throw new Error("Menu contribution unavailable");
    const target = this.menus.get(id)!;
    const result = await this.commands.executeBound(
      target.owner,
      target.value.command,
      input,
      context,
      request,
      [target.value.command],
    );
    if (
      !this.list(owner, slot, input, context.projectId).some(
        (item) => item.id === id,
      )
    )
      throw new Error("Menu contribution changed");
    return result;
  }
}

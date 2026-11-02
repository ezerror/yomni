import type { ServiceCallScope, ServiceHandle } from "@anypal/contracts/plugin";
import type {
  ApplicationAppearanceSnapshot,
  ApplicationThemeMode,
} from "@anypal/contracts/application-appearance";
export * from "@anypal/contracts/application-appearance";

/** Browser-safe consumer. The selected application owner persists its own preferences. */
export class ApplicationAppearanceClient {
  constructor(
    private readonly handle: ServiceHandle,
    private readonly scope?: ServiceCallScope,
  ) {}
  snapshot(): Promise<ApplicationAppearanceSnapshot> {
    return this.handle.call(
      "snapshot",
      {},
      this.scope,
    ) as Promise<ApplicationAppearanceSnapshot>;
  }
  setMode(mode: ApplicationThemeMode): Promise<ApplicationAppearanceSnapshot> {
    return this.handle.call(
      "setMode",
      { mode },
      this.scope,
    ) as Promise<ApplicationAppearanceSnapshot>;
  }
  changes(
    scope?: ServiceCallScope,
  ): AsyncIterableIterator<ApplicationAppearanceSnapshot> {
    return this.handle.subscribe("changed", {
      ...this.scope,
      ...scope,
    }) as AsyncIterableIterator<ApplicationAppearanceSnapshot>;
  }
}

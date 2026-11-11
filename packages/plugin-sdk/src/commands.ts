import type { ServiceHandle, ServiceCallScope } from "@yomni/contracts/plugin";
import type {
  CommandInvocation,
  CommandMenuInvocation,
  CommandsOperations,
} from "@yomni/contracts/commands";
import type { PluginCommandDescriptor } from "@yomni/contracts/plugin";
export * from "@yomni/contracts/commands";
/** Ordinary command services. Native actions retain their original dispatcher and permissions. */
export class CommandsClient implements CommandsOperations {
  constructor(
    private readonly handles: {
      query: ServiceHandle;
      invocations: ServiceHandle;
    },
    private readonly scope?: ServiceCallScope,
  ) {}
  list(): Promise<readonly PluginCommandDescriptor[]> {
    return this.handles.query.call("list", {}, this.scope) as Promise<
      readonly PluginCommandDescriptor[]
    >;
  }
  executeMenu(input: CommandMenuInvocation): Promise<void> {
    return this.handles.invocations.call(
      "executeMenu",
      input,
      this.scope,
    ) as Promise<void>;
  }
  execute(input: CommandInvocation): Promise<unknown> {
    return this.handles.invocations.call("execute", input, this.scope);
  }
}

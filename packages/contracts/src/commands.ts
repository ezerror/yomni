import type { PluginCommandDescriptor } from "./plugins";
export const COMMANDS_QUERY_CONTRACT = {
  contract: "yomni.commands.query",
  apiVersion: 1,
  transport: "clone",
} as const;
export const COMMANDS_INVOCATIONS_CONTRACT = {
  contract: "yomni.commands.invocations",
  apiVersion: 1,
  transport: "clone",
} as const;
export const COMMANDS_READ_PERMISSION = "yomni.commands.read";
export const COMMANDS_INVOKE_PERMISSION = "yomni.commands.invoke";
export interface CommandInvocation {
  readonly id: string;
  readonly input?: unknown;
  readonly workspacePath?: string;
  readonly locale?: string;
}
export interface CommandMenuInvocation {
  readonly id: string;
  readonly locale?: string;
}
export interface CommandsOperations {
  list(): Promise<readonly PluginCommandDescriptor[]>;
  executeMenu(input: CommandMenuInvocation): Promise<void>;
  execute(input: CommandInvocation): Promise<unknown>;
}

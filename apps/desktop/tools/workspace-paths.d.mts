export const pluginsRoot: string | undefined;
export const examplesRoot: string | undefined;
export const pluginSourcesRoot: string;
export function pluginSourcePath(name: string, ...parts: string[]): string;
export function pluginSourceAliases(): Record<string, string>;
export function pluginPath(...parts: string[]): string;
export function examplePath(...parts: string[]): string;

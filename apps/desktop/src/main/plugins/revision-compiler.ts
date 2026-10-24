import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { RevisionBuilder } from "./plugin-revisions";

export function revisionCompilerPath(
  packaged: boolean,
  resources: string,
  mainDirectory: string,
): string {
  return packaged
    ? join(resources, "plugin-build/build.mjs")
    : resolve(mainDirectory, "../../../../packages/plugin-build/dist/build.mjs");
}

export function revisionCompiler(path: string): RevisionBuilder {
  return async (sources) => {
    const compiler = (await import(
      /* @vite-ignore */ pathToFileURL(path).href
    )) as { buildCandidate: RevisionBuilder };
    return compiler.buildCandidate(sources);
  };
}

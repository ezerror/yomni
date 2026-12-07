import { readFile, realpath, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { piCommand } from "./native-process";

interface PiPackageFilter {
  readonly source: string;
  readonly extensions?: readonly string[];
  readonly autoload?: boolean;
}

interface PiSettings {
  readonly packages?: readonly (string | PiPackageFilter)[];
  readonly extensions?: readonly string[];
  readonly retry?: Readonly<Record<string, unknown>>;
  readonly compaction?: Readonly<Record<string, unknown>>;
}

export function nativePiHome() {
  return process.env.PI_CODING_AGENT_DIR
    ? resolve(expandHome(process.env.PI_CODING_AGENT_DIR))
    : join(homedir(), ".pi", "agent");
}

async function settings(home: string): Promise<PiSettings> {
  try {
    const value: unknown = JSON.parse(await readFile(join(home, "settings.json"), "utf8"));
    return value && typeof value === "object" ? value : {};
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

function expandHome(path: string) {
  return /^~(?:[/\\]|$)/.test(path) ? join(homedir(), path.slice(1)) : path;
}

/** Use Pi's package resolver for installed npm, git and local paths. */
function listedPackages(output: string) {
  const paths = new Map<string, string>();
  let inUserPackages = false;
  let source: string | undefined;
  for (const line of output.split(/\r?\n/)) {
    if (line === "User packages:") {
      inUserPackages = true;
      continue;
    }
    if (!inUserPackages) continue;
    if (line.startsWith("    ")) {
      const path = line.trim();
      if (source && isAbsolute(path)) paths.set(source, path);
      source = undefined;
    } else if (line.startsWith("  ")) {
      source = line.trim().replace(/ \(filtered\)$/, "");
    } else break;
  }
  return paths;
}

async function installedPackages(home: string, executable: string, signal: AbortSignal) {
  const config = await settings(home);
  const entries = Array.isArray(config.packages) ? config.packages : [];
  const paths = entries.length
    ? listedPackages(await piCommand(executable, ["list", "--no-approve"], home,
      AbortSignal.any([signal, AbortSignal.timeout(15_000)])))
    : new Map<string, string>();
  const packages: { identity: string; entry: PiPackageFilter }[] = [];
  for (const configured of entries) {
    const source = typeof configured === "string" ? configured : configured?.source;
    if (typeof source !== "string") continue;
    const path = paths.get(source);
    if (!path) continue;
    const canonical = await realpath(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!canonical) continue;
    const npmName = /^npm:(@[^/@]+\/[^@]+|[^@/]+)(?:@|$)/.exec(source)?.[1];
    packages.push({
      identity: npmName ? `npm:${npmName}` : source.startsWith("git:")
        ? source.replace(/@[^/@]+$/, "")
        : canonical,
      entry: typeof configured === "string"
        ? { source: canonical }
        : { ...configured, source: canonical },
    });
  }

  // Pi applies these filters relative to the original home before loading.
  const entriesForExtensions = Array.isArray(config.extensions)
    ? config.extensions.filter((entry): entry is string => typeof entry === "string")
    : [];
  const isFilter = (entry: string) => /^[!+-]|[*?]/.test(entry);
  const filters = entriesForExtensions.filter(isFilter);
  const extra = entriesForExtensions.filter((entry) => !isFilter(entry))
    .map((entry) => resolve(home, expandHome(entry)));
  return {
    config,
    packages,
    extensions: extra,
    defaults: {
      source: home,
      ...(filters.length ? { extensions: filters } : {}),
      skills: [],
      prompts: [],
      themes: [],
    },
  };
}

/** Pi reads a per-run view of both installations. The CLI keeps ownership of both source directories. */
export async function writePiChatExtensions(
  runHome: string,
  cliHome: string,
  legacyHome: string,
  executable: string,
  signal: AbortSignal,
) {
  const homes = [...new Set([resolve(cliHome), resolve(legacyHome)])];
  const installed = await Promise.all(homes.map((home) =>
    installedPackages(home, executable, signal),
  ));
  const packages = new Map<string, PiPackageFilter>();
  for (const { packages: entries } of installed)
    for (const { identity, entry } of entries)
      if (!packages.has(identity)) packages.set(identity, entry);
  const legacy = installed.at(-1)?.config;
  await writeFile(join(runHome, "settings.json"), JSON.stringify({
    retry: { enabled: true, maxRetries: 3, ...legacy?.retry },
    compaction: { enabled: true, ...legacy?.compaction },
    packages: [
      ...packages.values(),
      ...installed.map(({ defaults }) => defaults),
    ],
    extensions: [...new Set(installed.flatMap(({ extensions }) => extensions))],
  }), { mode: 0o600 });
}

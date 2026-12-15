import { homedir } from "node:os";
import { isAbsolute, join, win32 } from "node:path";

function localDataRoots(env: NodeJS.ProcessEnv, home: string) {
  const value = Object.entries(env).find(([name]) => name.toLowerCase() === "localappdata")?.[1]?.trim();
  const fallback = join(home, "AppData", "Local");
  return value && win32.isAbsolute(value) ? [value, fallback] : [fallback];
}

export function windowsLocalAppDataBinDirectories(env: NodeJS.ProcessEnv, home: string, folder: string) {
  return [...new Set(localDataRoots(env, home).map(root => join(root, folder, "bin")))];
}

// Installer fallbacks are scoped to the requested executable. Never add them to the child's PATH.
export function vendorInstallDirs(executable: string, env: NodeJS.ProcessEnv, home = homedir()) {
  const command = process.platform === "win32" ? executable.toLowerCase().replace(/\.(exe|cmd)$/, "") : executable;
  if (command === "kilo") return [join(home, ".kilo", "bin")];
  if (command === "grok" && env.GROK_HOME && isAbsolute(env.GROK_HOME)) return [join(env.GROK_HOME, "bin")];
  if (command === "mimo") return [join(home, ".mimocode", "bin")];
  if (process.platform !== "win32") return [];
  switch (command) {
    case "kiro-cli": return localDataRoots(env, home).map(root => join(root, "Kiro-Cli"));
    case "qwen": return windowsLocalAppDataBinDirectories(env, home, "qwen-code");
    case "agy": return windowsLocalAppDataBinDirectories(env, home, "agy");
    case "devin": return windowsLocalAppDataBinDirectories(env, home, join("devin", "cli"));
    default: return [];
  }
}

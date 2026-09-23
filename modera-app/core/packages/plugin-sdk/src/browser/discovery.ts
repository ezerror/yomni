import { access, realpath, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, join } from "node:path";

export async function scanBrowsers(
  manual = "",
): Promise<{ name: string; path: string }[]> {
  const candidates = manual.trim()
    ? [manual.trim()]
    : process.platform === "win32"
      ? [
          process.env.PROGRAMFILES,
          process.env["PROGRAMFILES(X86)"],
          process.env.LOCALAPPDATA,
        ]
          .filter((root): root is string => !!root)
          .flatMap((root) => [
            join(root, "Google/Chrome/Application/chrome.exe"),
            join(root, "Microsoft/Edge/Application/msedge.exe"),
          ])
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/usr/bin/microsoft-edge",
          ];
  const found: { name: string; path: string }[] = [];
  for (const candidate of candidates) {
    try {
      if (!isAbsolute(candidate)) continue;
      const path = await realpath(candidate);
      if (process.platform === "win32" && !path.toLowerCase().endsWith(".exe"))
        continue;
      if (!(await stat(path)).isFile()) continue;
      await access(
        path,
        process.platform === "win32" ? constants.F_OK : constants.X_OK,
      );
      if (!found.some((item) => item.path.toLowerCase() === path.toLowerCase()))
        found.push({
          name: /edge/i.test(path)
            ? "Microsoft Edge"
            : /chromium/i.test(path)
              ? "Chromium"
              : "Google Chrome",
          path,
        });
    } catch {
      /* Only inspect this bounded set of known locations. */
    }
  }
  return found;
}
export async function browserExecutable(manual: string): Promise<string> {
  const found = await scanBrowsers(manual);
  if (found[0]) return found[0].path;
  throw new Error(
    "BROWSER_NOT_FOUND: configure the Chrome/Edge executable in plugin settings / 请在插件配置中填写 Chrome 或 Edge 程序的完整路径",
  );
}

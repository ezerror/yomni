import { inspectInstaller } from "./installer-inventory.mjs";
import { verifyBundledProduct } from "./bundled-product.mjs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile, readFile, access } from "node:fs/promises";
import { resolve, join } from "node:path";
import { readInstallerPayload } from "./installer-integrity.mjs";
const product = resolve(process.argv[2] ?? "");
if (!process.argv[2])
  throw new Error("Pass the packaged Windows product directory");
await access(join(product, "Modera.exe"));
await access(join(product, "resources/modera.ico"));
const output = resolve("release", `installer-${Date.now()}`);
await mkdir(output, { recursive: true });
const actual = await verifyBundledProduct(
  product,
  join(output, "verified-plugin-cache"),
);
const config = join(output, "builder.json");
await writeFile(
  config,
  JSON.stringify(
    {
      appId: "ai.modera.desktop",
      productName: "Modera",
      artifactName: "Modera-Setup-${version}-${arch}.${ext}",
      directories: { output },
      win: {
        target: [{ target: "nsis", arch: ["x64"] }],
        icon: resolve("core/assets/modera.ico"),
        signAndEditExecutable: false,
      },
      nsis: {
        oneClick: false,
        perMachine: false,
        allowElevation: false,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        shortcutName: "Modera",
        runAfterFinish: false,
        deleteAppDataOnUninstall: false,
        installerLanguages: ["zh_CN", "en_US"],
        include: resolve("core/tools/distribution/installer.nsh"),
        installerIcon: resolve("core/assets/modera.ico"),
        uninstallerIcon: resolve("core/assets/modera.ico"),
      },
      compression: "normal",
      publish: null,
    },
    null,
    2,
  ),
);
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run through npm run package:installer -- <product>");
const result = await promisify(execFile)(
  process.execPath,
  [
    npm,
    "exec",
    "--yes",
    "--package=electron-builder@26.15.3",
    "--",
    "electron-builder",
    "--win",
    "nsis",
    "--x64",
    "--prepackaged",
    product,
    "--config",
    config,
    "--publish",
    "never",
  ],
  { maxBuffer: 32 * 1024 * 1024, windowsHide: true },
);
await writeFile(join(output, "build.log"), result.stdout + result.stderr);
const { version } = actual;
const installer = join(output, `Modera-Setup-${version}-x64.exe`);
const installerBytes = await readFile(installer);
const payload = readInstallerPayload(installerBytes);
const packaged = await inspectInstaller(installerBytes, actual.lock);
if (packaged.version !== version)
  throw new Error("Installer product version mismatch");
await writeFile(
  join(output, "integrity.json"),
  JSON.stringify(
    { installer, payloadBytes: payload.length, passed: true },
    null,
    2,
  ),
);
console.log(`Installer: ${output}`);

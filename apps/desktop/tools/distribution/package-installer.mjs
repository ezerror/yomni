import { inspectInstaller } from "./installer-inventory.mjs";
import { verifyBundledProduct } from "./bundled-product.mjs";
import { createPackageOutput } from "./package-output.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile, readFile, access, open } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readInstallerPayload } from "./installer-integrity.mjs";
import { productBrand } from "../../../../tools/product-brand.mjs";
const product = resolve(process.argv[2] ?? "");
if (!process.argv[2])
  throw new Error("Pass the packaged Windows product directory");
await access(join(product, productBrand.executable));
await access(join(product, "resources/yomni.ico"));
const output = await createPackageOutput(resolve("release"), "installer");
const actual = await verifyBundledProduct(product);
const builder = fileURLToPath(import.meta.resolve("electron-builder/cli.js"));
const { getPath7za } = createRequire(
  import.meta.resolve("electron-builder/package.json"),
)("app-builder-lib/out/toolsets/7zip.js");
const sevenZip = await getPath7za();
const sevenZipLicenses = dirname(dirname(sevenZip));
const installerInclude = join(output, "installer.nsh");
await writeFile(
  installerInclude,
  [
    `!define YOMNI_7ZA "${sevenZip}"`,
    `!define YOMNI_7ZA_LICENSE "${join(sevenZipLicenses, "LICENSE.txt")}"`,
    `!define YOMNI_7ZA_COPYING "${join(sevenZipLicenses, "COPYING")}"`,
    `!define YOMNI_7ZA_SOURCE "${resolve("tools/distribution/7zip-source.txt")}"`,
    `!include "${resolve("tools/distribution/installer.nsh")}"`,
    "",
  ].join("\n"),
);
const config = join(output, "builder.json");
await writeFile(
  config,
  JSON.stringify(
    {
      appId: productBrand.appId,
      productName: productBrand.name,
      artifactName: `${productBrand.installerPrefix}-\${version}-\${arch}.\${ext}`,
      directories: { output },
      win: {
        target: [{ target: "nsis", arch: ["x64"] }],
        icon: resolve("assets/yomni.ico"),
        signAndEditExecutable: false,
      },
      nsis: {
        oneClick: false,
        perMachine: false,
        allowElevation: false,
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        shortcutName: productBrand.name,
        runAfterFinish: false,
        deleteAppDataOnUninstall: false,
        installerLanguages: ["zh_CN", "en_US"],
        differentialPackage: false,
        include: installerInclude,
        installerIcon: resolve("assets/yomni.ico"),
        uninstallerIcon: resolve("assets/yomni.ico"),
      },
      compression: "normal",
      publish: null,
    },
    null,
    2,
  ),
);
const buildLog = join(output, "build.log");
const log = await open(buildLog, "w");
console.log(`Installer build log: ${buildLog}`);
try {
  const child = spawn(
    process.execPath,
    [
      builder,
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
    { stdio: ["ignore", log.fd, log.fd], windowsHide: true },
  );
  const [code, signal] = await once(child, "close").catch((cause) => {
    throw new Error(`Could not start the installer builder. See ${buildLog}`, {
      cause,
    });
  });
  if (code !== 0) {
    const reason = signal ? `signal ${signal}` : `exit code ${code}`;
    throw new Error(`Installer build failed (${reason}). See ${buildLog}`);
  }
} finally {
  await log.close();
}
const { version } = actual;
const installer = join(
  output,
  `${productBrand.installerPrefix}-${version}-x64.exe`,
);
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

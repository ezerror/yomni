import { inspectInstaller } from "./installer-inventory.mjs";
import { verifyBundledProduct } from "./bundled-product.mjs";
import { createPackageOutput } from "./package-output.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash, createHmac } from "node:crypto";
import { writeFile, readFile, access, open } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readInstallerPayload } from "./installer-integrity.mjs";
import { productBrand } from "../../../../tools/product-brand.mjs";
const product = resolve(process.argv[2] ?? "");
const options = process.argv.slice(3);
const configured =
  process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL !== undefined ||
  process.env.ELECTRON_BUILDER_7Z_FILTER !== undefined;
const profile = options[0] ?? (configured ? undefined : "--balanced");
const compressionLevel =
  new Map([
    ["--fast", "3"],
    ["--balanced", "5"],
    ["--compact", "9"],
  ]).get(profile) ?? /^--level=([0-9])$/.exec(profile ?? "")?.[1];
if (
  !process.argv[2] ||
  options.length > 1 ||
  (options.length && compressionLevel === undefined)
)
  throw new Error(
    "Pass the packaged Windows product directory, optionally followed by --balanced, --compact, --fast or --level=0..9",
  );
const verificationKey = process.env.YOMNI_RELEASE_VERIFICATION_KEY;
delete process.env.YOMNI_RELEASE_VERIFICATION_KEY;
const builderEnv = {
  ...process.env,
  YOMNI_BALANCED_INSTALLER: profile === "--balanced" ? "1" : "0",
};
if (compressionLevel) {
  builderEnv.ELECTRON_BUILDER_COMPRESSION_LEVEL = compressionLevel;
  if (profile === "--compact") delete builderEnv.ELECTRON_BUILDER_7Z_FILTER;
  else builderEnv.ELECTRON_BUILDER_7Z_FILTER = "BCJ";
}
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
    {
      stdio: ["ignore", log.fd, log.fd],
      windowsHide: true,
      env: builderEnv,
    },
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
const integrity = { installer, payloadBytes: payload.length, passed: true };
if (verificationKey) {
  const inspection = {
    installer,
    sha256: createHash("sha256").update(installerBytes).digest("hex"),
    bytes: installerBytes.length,
    inventory: packaged,
  };
  integrity.inspection = inspection;
  integrity.authentication = createHmac("sha256", verificationKey)
    .update(JSON.stringify(inspection))
    .digest("hex");
}
await writeFile(
  join(output, "integrity.json"),
  JSON.stringify(integrity, null, 2),
);
console.log(`Installer: ${output}`);

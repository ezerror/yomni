import { generateKeyPairSync } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
const target = process.argv[2];
if (!target)
  throw new Error(
    "Usage: node keygen.mjs <private-key-path-outside-repository>",
  );
const path = resolve(target);
const root = fileURLToPath(new URL("../../../", import.meta.url));
const inside = relative(root, path);
if (!inside.startsWith("..") && !/^[A-Za-z]:/.test(inside))
  throw new Error("Keep the private signing key outside the repository");
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
await writeFile(path, privateKey.export({ type: "pkcs8", format: "pem" }), {
  flag: "wx",
  mode: 0o600,
});
await writeFile(
  path + ".pub",
  publicKey.export({ type: "spki", format: "pem" }),
  { flag: "wx" },
);
console.log(
  `Key files created in ${dirname(path)}. Back up the private key securely; publish only the .pub file.`,
);

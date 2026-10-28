import { cp } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
await cp(join(dirname(fileURLToPath(import.meta.resolve("@anypal/ui"))), "third-party"), "dist/third-party", { recursive: true });

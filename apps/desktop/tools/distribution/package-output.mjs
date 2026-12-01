import { mkdir, mkdtemp } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

export async function createPackageOutput(root, prefix) {
  const requested = process.env.YOMNI_PACKAGE_OUTPUT;
  if (requested) {
    if (!isAbsolute(requested))
      throw new Error("YOMNI_PACKAGE_OUTPUT must be an absolute path");
    await mkdir(requested);
    return requested;
  }
  await mkdir(root, { recursive: true });
  return mkdtemp(join(root, `${prefix}-${Date.now()}-`));
}

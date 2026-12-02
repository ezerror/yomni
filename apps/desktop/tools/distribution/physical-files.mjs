import * as fs from "node:fs/promises";
import { createRequire } from "node:module";

// The Electron test runner exposes ASARs as directories. Distribution tools
// verify and remove the physical archive file instead.
export const physicalFiles = process.versions.electron
  ? createRequire(import.meta.url)("original-fs").promises
  : fs;

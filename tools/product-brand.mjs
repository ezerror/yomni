import { readFileSync } from "node:fs";

// Branding is presentation and distribution metadata, never plugin identity.
export const productBrand = Object.freeze(
  JSON.parse(
    readFileSync(
      new URL("../apps/desktop/config/branding.json", import.meta.url),
      "utf8",
    ),
  ),
);

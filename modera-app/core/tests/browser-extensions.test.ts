import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import {
  crxPayload,
  chromiumExtensionId,
  BrowserExtensions,
} from "../apps/desktop/src/main/web-preview/browser-extensions";

it("accepts only Chrome store IDs and links", () => {
  const id = "a".repeat(32);
  expect(
    chromiumExtensionId(
      `https://chromewebstore.google.com/detail/example/${id}`,
    ),
  ).toBe(id);
  expect(() => chromiumExtensionId(`https://example.com/${id}`)).toThrow();
});
it("extracts CRX2 payload and rejects truncated envelopes", () => {
  const header = Buffer.alloc(16);
  header.write("Cr24");
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(3, 8);
  const zip = Buffer.from([0x50, 0x4b, 3, 4, 0]);
  expect(crxPayload(Buffer.concat([header, Buffer.from("key"), zip]))).toEqual({
    key: "a2V5",
    zip,
  });
  expect(() => crxPayload(header)).toThrow();
});
it("chooses the CRX3 developer key by signed extension identity", () => {
  const field = (tag: number, value: Buffer) => {
    const bytes: number[] = [];
    let key = tag * 8 + 2;
    do {
      bytes.push((key & 127) | (key > 127 ? 128 : 0));
      key >>>= 7;
    } while (key);
    return Buffer.concat([Buffer.from([...bytes, value.length]), value]);
  };
  const developer = Buffer.from("developer");
  const header = Buffer.alloc(12);
  header.write("Cr24");
  header.writeUInt32LE(3, 4);
  const proof = Buffer.concat([
    field(2, field(1, Buffer.from("publisher"))),
    field(2, field(1, developer)),
    field(
      10000,
      field(1, createHash("sha256").update(developer).digest().subarray(0, 16)),
    ),
  ]);
  header.writeUInt32LE(proof.length, 8);
  expect(
    crxPayload(Buffer.concat([header, proof, Buffer.from([0x50, 0x4b, 3, 4])]))
      .key,
  ).toBe(developer.toString("base64"));
});
it("exposes only extension-owned popup pages and loaded origins", () => {
  const manager = new BrowserExtensions("unused");
  const session = {
    extensions: {
      getExtension: (id: string) =>
        id === "loaded"
          ? { manifest: { action: { default_popup: "popup.html" } } }
          : null,
    },
  } as unknown as Electron.Session;
  expect(
    manager.isLoadedUrl(session, "chrome-extension://loaded/content.js"),
  ).toBe(true);
  expect(
    manager.isLoadedUrl(session, "chrome-extension://unknown/content.js"),
  ).toBe(false);
  expect(manager.page(session, "loaded")).toBe(
    "chrome-extension://loaded/popup.html",
  );
});

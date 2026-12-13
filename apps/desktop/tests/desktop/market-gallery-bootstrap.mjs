import { net } from "electron";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";

// Exercise GitHub catalog parsing without an external request or an installable archive.
const releases = JSON.parse(
  await readFile(join(process.env.YOMNI_TEST_DATA, "gallery.json"), "utf8"),
);
const responses = new Map();
for (const { repository, metadata } of releases) {
  const tag = "v" + metadata.package.version;
  const base = `https://github.com/${repository}/releases/download/${tag}/`;
  const { name, bytes } = metadata.asset;
  responses.set(`https://api.github.com/repos/${repository}/releases/latest`, {
    tag_name: tag,
    draft: false,
    prerelease: false,
    assets: [
      {
        name: "plugin-release.json",
        browser_download_url: base + "plugin-release.json",
      },
      { name, browser_download_url: base + name, size: bytes },
    ],
  });
  responses.set(base + "plugin-release.json", metadata);
}
const original = net.request.bind(net);
net.request = (input, ...args) => {
  const url = typeof input === "string" ? input : input.url;
  if (url?.startsWith("http://127.0.0.1:")) return original(input, ...args);
  const request = new EventEmitter();
  request.setHeader = () => {};
  request.abort = () => {
    request.aborted = true;
    request.emit("close");
  };
  request.end = () =>
    queueMicrotask(() => {
      if (request.aborted) return;
      const data = responses.get(url);
      const bytes = Buffer.from(JSON.stringify(data ?? {}));
      const response = Readable.from([bytes]);
      response.statusCode = data ? 200 : 404;
      response.headers = { "content-length": String(bytes.length) };
      response.once("end", () => request.emit("close"));
      request.emit("response", response);
    });
  return request;
};

await import("./bootstrap.mjs");

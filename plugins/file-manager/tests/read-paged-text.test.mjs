import assert from "node:assert/strict";
import { test } from "node:test";
import { readPagedText } from "../ui/state/read-paged-text.ts";

const file = {
  path: "large.txt",
  version: "v1",
  size: 11,
  content: "😃",
  textPage: { offset: 7, nextOffset: 11, eof: true, identity: "file-1" },
};

const first = {
  ...file,
  content: "汉\r\nA\n",
  textPage: { offset: 0, nextOffset: 7, eof: false, identity: "file-1" },
};

test("starts at byte zero on a later page and reuses version and identity", async () => {
  const requests = [];
  const result = await readPagedText(
    file,
    async (request) => {
      requests.push(request);
      return request.offset === 0 ? first : file;
    },
    new AbortController().signal,
  );

  assert.deepEqual(requests, [
    { offset: 0, version: "v1", identity: "file-1" },
    { offset: 7, version: "v1", identity: "file-1" },
  ]);
  assert.equal(result, "汉\r\nA\n😃");
});

test("rejects a replaced file, stale version, short read and stalled cursor", async () => {
  const changes = [
    { ...file, version: "v2" },
    { ...file, textPage: { ...file.textPage, identity: "file-2" } },
    { ...file, textPage: { ...file.textPage, nextOffset: 10 } },
    { ...file, textPage: { ...file.textPage, nextOffset: 7, eof: false } },
  ];
  for (const changed of changes) {
    await assert.rejects(
      readPagedText(
        file,
        async ({ offset }) => (offset === 0 ? first : changed),
        new AbortController().signal,
      ),
      /Cannot finish reading/,
    );
  }
});

test("discards chunks that arrive after a copy is cancelled", async () => {
  const controller = new AbortController();
  const requests = [];
  let finishRead;
  const copy = readPagedText(
    file,
    (request) => {
      requests.push(request.offset);
      return new Promise((resolve) => {
        finishRead = resolve;
      });
    },
    controller.signal,
  );
  controller.abort();
  finishRead(first);

  await assert.rejects(copy, { name: "AbortError" });
  assert.deepEqual(requests, [0]);
});

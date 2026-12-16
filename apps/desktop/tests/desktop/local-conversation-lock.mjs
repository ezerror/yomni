import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import JSZip from "jszip";
import { expect } from "@playwright/test";
import { setTimeout as delay } from "node:timers/promises";

export async function persistenceEvents(profile) {
  const root = join(profile, "logs");
  const events = [];
  for (const name of (await readdir(root)).sort()) {
    if (!/^diagnostics-.*\.jsonl$/.test(name)) continue;
    const text = await readFile(join(root, name), "utf8");
    // A write may be in flight. Only consider complete diagnostic frames.
    for (const line of text.split("\n").slice(0, -1)) {
      const row = JSON.parse(line);
      if (row.source === "yomni.runs" && row.operation.startsWith("run.save."))
        events.push(row);
    }
  }
  return events;
}

// Exercise the desktop's actual export action. Only the native destination
// picker is replaced inside this isolated Electron process.
export async function verifySaveArchive(app, page, output, failure, recovery) {
  const path = join(output, "diagnostics.zip");
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
  }, path);
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("yomni.open-settings")),
  );
  await page
    .locator(".settings-nav")
    .getByText("Logs and diagnostics", { exact: true })
    .first()
    .click();
  await page
    .getByRole("button", { name: "Export ZIP", exact: true })
    .first()
    .click();
  await expect
    .poll(
      async () =>
        readFile(path).then(
          (data) => data.length,
          () => 0,
        ),
      { timeout: 10000 },
    )
    .toBeGreaterThan(0);
  const zip = await JSZip.loadAsync(await readFile(path));
  const report = JSON.parse(await zip.file("report.json").async("string"));
  const attempts = report.timeline.filter(
    (event) =>
      event.trace === failure.trace &&
      event.operation.startsWith(failure.operation),
  );
  assert.equal(attempts[0].code, "EBUSY");
  assert.equal(attempts[0].syscall, "open");
  assert.equal(attempts[0].attempt, 1);
  if (recovery) {
    assert.equal(attempts.at(-1).operation, recovery.operation);
    assert.equal(attempts.at(-1).attempt, recovery.attempt);
  } else {
    assert.deepEqual(
      attempts.map((row) => [row.code, row.level, row.attempt]),
      [
        ["EBUSY", "warn", 1],
        ["EBUSY", "warn", 2],
        ["EBUSY", "error", 3],
      ],
    );
  }
  assert.ok(
    report.groups.some(
      (group) =>
        group.example.operation === failure.operation &&
        group.example.code === "EBUSY",
    ),
  );
  const text = (
    await Promise.all(
      Object.values(zip.files).map((file) => file.async("string")),
    )
  ).join("\n");
  assert.doesNotMatch(
    text,
    /YOMNI_(?:REOPENED|INTERRUPT|EDITED)_TEST|Local reopened reply|test-only-yomni-local|Yomni Codex edit |yomni\.conversations[\\/]+records[\\/]/i,
  );
  console.log(
    "diagnostics ZIP verified",
    attempts.map((event) => event.operation + " #" + event.attempt).join(", "),
  );
}

// Hold only the synthetic log until a real save attempt reaches the log.
// Release either during the retry window or after the last allowed attempt.
export async function blockConversationAppend(
  profile,
  id,
  env,
  respond,
  attempts,
) {
  assert.equal(process.platform, "win32");
  assert.equal(env.YOMNI_TEST_DATA, profile);
  assert.match(id, /^[a-f0-9-]{36}$/i);
  const file = join(
    profile,
    "data",
    "plugins",
    "storage",
    "yomni.conversations",
    "records",
    id + ".jsonl",
  );
  const count = (await persistenceEvents(profile)).length;
  const child = spawn(
    "powershell.exe",
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$ErrorActionPreference='Stop'; $f=[IO.File]::Open($env:YOMNI_LOCK_TEST_RECORD,'Open','Read','Read'); try { [Console]::WriteLine('ready'); [void][Console]::In.ReadLine() } finally { $f.Dispose() }",
    ],
    {
      windowsHide: true,
      env: { ...env, YOMNI_LOCK_TEST_RECORD: file },
      timeout: 10000,
    },
  );
  const result = once(child, "close");
  child.stdin.on("error", () => {});
  try {
    const ready = await Promise.race([
      once(child.stdout, "data").then(([data]) => data.toString().trim()),
      result.then(() => "closed"),
    ]);
    assert.equal(ready, "ready");
    respond();
    const until = Date.now() + 3000;
    while (Date.now() < until) {
      const failures = (await persistenceEvents(profile)).slice(count);
      if (failures.length >= attempts) return failures[0];
      await delay(5);
    }
    throw new Error("No failed save observed while the record was locked");
  } finally {
    child.stdin.end("\n");
    const [status] = await result;
    assert.equal(status, 0);
  }
}

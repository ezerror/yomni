import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const checkouts =
  process.env.MODERA_PLUGIN_REPOSITORIES_DIR || resolve(root, "../plugins");
const evidence = join(root, "artifacts/independent-repositories");
const results = JSON.parse(
  await readFile(join(evidence, "results.json"), "utf8"),
);
if (
  results.length !== 31 ||
  results.some((item) => !item.passed || !item.pushed)
)
  throw new Error(
    "All plugin checkouts must pass verification and be pushed first",
  );
const gh = process.env.MODERA_GH_COMMAND || "gh";
await exec(gh, ["auth", "status"]);
for (const result of results) {
  const directory = join(checkouts, result.repository.split("/").at(-1));
  const release = join(directory, "release/plugin-market");
  const metadata = JSON.parse(
    await readFile(join(release, "plugin-release.json"), "utf8"),
  );
  const entry = metadata.entries[0];
  const asset = entry.url.split("/").at(-1);
  const bytes = await readFile(join(release, asset));
  if (
    bytes.length !== entry.bytes ||
    createHash("sha256").update(bytes).digest("hex") !== entry.sha256
  )
    throw new Error("Prebuilt package changed: " + result.repository);
  const tag = `v${entry.manifest.version}`;
  const commit = (
    await exec("git", ["rev-parse", "HEAD"], { cwd: directory })
  ).stdout.trim();
  const remote = JSON.parse(
    (await exec(gh, ["api", `repos/${result.repository}/git/ref/heads/main`]))
      .stdout,
  );
  if (remote.object.sha !== commit)
    throw new Error("Remote source changed: " + result.repository);
  let exists = false;
  try {
    await exec(gh, ["api", `repos/${result.repository}/releases/tags/${tag}`]);
    exists = true;
  } catch (error) {
    if (!error.stderr?.includes("Not Found")) throw error;
  }
  if (exists) {
    // Never overwrite an existing version, even during a retry.
    const old = JSON.parse(
      (
        await exec(gh, [
          "api",
          `repos/${result.repository}/releases/tags/${tag}`,
        ])
      ).stdout,
    );
    const found = old.assets.find((item) => item.name === asset);
    if (
      !found ||
      found.size !== entry.bytes ||
      found.digest !== `sha256:${entry.sha256}`
    )
      throw new Error(
        "Existing release must be inspected: " + result.repository,
      );
    console.log(`Already published ${result.repository} ${tag}`);
    continue;
  }
  metadata.repository = result.repository;
  metadata.tag = tag;
  metadata.sourceCommit = commit;
  entry.url = `https://github.com/${result.repository}/releases/download/${tag}/${asset}`;
  await writeFile(
    join(release, "plugin-release.json"),
    JSON.stringify(metadata, null, 2) + "\n",
  );
  await exec(
    gh,
    [
      "release",
      "create",
      tag,
      "--repo",
      result.repository,
      "--target",
      commit,
      "--title",
      `${entry.manifest.name} ${entry.manifest.version}`,
      "--notes",
      "Initial independently built Modera plugin package.",
      join(release, asset),
      join(release, "plugin-release.json"),
    ],
    { maxBuffer: 1024 * 1024 },
  );
  await exec(gh, [
    "repo",
    "edit",
    result.repository,
    "--add-topic",
    "modera-plugin",
  ]);
  console.log(`Published ${result.repository} ${tag}`);
}

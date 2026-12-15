import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export async function comparePiBranches(upstream, local, home) {
  const { piBranchInTree, piBranchSince } = await upstream.import("/src/main/pi/rpc/history/rpc-history-import.ts");
  const { PiSessionFile } = await local.import("/src/pi/session-file.ts");
  const counts = { straight: 0, rewound: 0, refused: 0 };
  await mkdir(home, { recursive: true });
  const path = join(home, "tree.jsonl");
  const header = { type: "session", version: 3, id: "tree", cwd: home };
  async function compare(entries, claims) {
    const answer = { entries, leafId: entries.at(-1)?.id ?? null };
    await writeFile(path, [header, ...entries].map(row => JSON.stringify(row)).join("\n"));
    const file = PiSessionFile.open(path);
    for (const claim of claims) {
      const expected = piBranchInTree(answer, claim);
      if (!expected || expected === "unknown-claim") {
        assert.throws(() => file.entriesAfter(claim));
        counts.refused++;
      } else {
        const actual = file.entriesAfter(claim);
        assert.deepEqual(actual, expected.path);
        if (claim && !expected.rewound) assert.deepEqual(actual, piBranchSince(answer, claim).path);
        counts[expected.rewound ? "rewound" : "straight"]++;
      }
    }
  }
  await compare([], [null, "missing"]);
  const entry = (i, parent) => ({
    id: String(i), parentId: parent < 0 ? null : String(parent),
    ...(i % 5 ? { type: "message", message: { role: "user", content: String(i) } } : { type: "model_change" }),
  });
  for (const size of [8, 32, 256]) {
    for (const parent of [i => i - 1, i => (i >> 1) - 1, i => i - 3]) {
      const entries = Array.from({ length: size }, (_, i) => entry(i, parent(i)));
      await compare(entries, [null, "missing", ...entries.map(e => e.id)]);
    }
  }
  await compare([entry(0, 1), entry(1, 0)], [null]);
  await compare([entry(0, -1), entry(1, 3)], [null, "0"]);
  return counts;
}

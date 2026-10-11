import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { MemoryDatabaseClient } from "@modera-fixtures/memory/src/database-client";
import { OllamaEmbeddings } from "@modera-fixtures/memory/src/embeddings";
import {
  rebuildVectors,
  semanticRecall,
  fuseRecall,
} from "@modera-fixtures/memory/src/semantic-memory";
import { memoryCases } from "./memory-cases";

const queries = [
  "Which language should responses use?",
  "How verbose should answers be?",
  "How should calendar dates be formatted?",
  "Which time zone does the user work in?",
  "What units should distances use?",
  "Which dependency manager does this project use?",
  "How do we run the acceptance checks?",
  "Which port does the development server listen on?",
  "What prefix should new branches have?",
  "Which database stores business data?",
  "Where is the configuration file?",
  "Where are the troubleshooting logs?",
  "How are exported spreadsheets encoded?",
  "What JavaScript runtime major version is supported?",
  "Which tool formats source code?",
  "What currency should amounts use?",
  "Which day starts the calendar week?",
  "What is the preferred editor?",
  "How should a work report begin?",
  "What temperature scale should we use?",
  "What is the preproduction environment called?",
  "How many retries does the payment endpoint allow?",
  "When does an upload request time out?",
  "What does the missing configuration error mean?",
  "How long are cached entries valid?",
];
const negatives = [
  "What is the user's favorite ice cream?",
  "What is the annual hiring budget?",
  "Who owns the project?",
  "When is the next release?",
  "Which hotel was booked?",
];

async function main() {
  if (!process.argv.includes("--live")) {
    console.log(
      JSON.stringify({
        positiveQueries: queries.length,
        negativeQueries: negatives.length,
        corpus: memoryCases.length,
        live: false,
      }),
    );
    return;
  }
  const resourcePath = process.env.MODERA_EVAL_RESOURCE_PATH;
  if (!resourcePath)
    throw new Error("Use memory-learning.mjs --semantic-recall");
  const values = {
    embeddingEndpoint:
      process.env.MODERA_EMBEDDING_URL ?? "http://127.0.0.1:11434",
    embeddingModel: process.env.MODERA_EMBEDDING_MODEL ?? "embeddinggemma",
  };
  const root = resolve("artifacts/agent-eval");
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "memory-semantic-"));
  const scopes = ["global", "project:p"];
  const identity = await new OllamaEmbeddings(
    values.embeddingEndpoint,
    values.embeddingModel,
  ).identify(AbortSignal.timeout(10000));
  const db = new MemoryDatabaseClient(
    join(resourcePath, "database.worker.cjs"),
    join(directory, "memory.sqlite"),
  );
  const report = {
    sourceCommit: process.env.MODERA_EVAL_SOURCE_COMMIT,
    bundleSha256: process.env.MODERA_EVAL_BUNDLE_HASH,
    identity,
    queries,
    negatives,
    limitation:
      "English probes over the existing Chinese synthetic corpus; all development probes, not a new heldout set. Measures candidate retrieval only, not model answer accuracy or lifecycle learning. Fixed production fusion/threshold, 700 ms warm query deadline. Indexing time includes model cold load. Unknown-query candidates are reported, not treated as asserted answers.",
    indexingMs: 0,
    results: [] as unknown[],
  };
  const persist = () =>
    writeFile(join(directory, "report.json"), JSON.stringify(report, null, 2));
  try {
    const ids: string[] = [];
    for (const [name, scope, text] of memoryCases)
      ids.push(
        (await db.call("save", { scope, text, status: "active", source: name }))
          .id,
      );
    const started = performance.now();
    await rebuildVectors(db, scopes, values, AbortSignal.timeout(120000));
    report.indexingMs = performance.now() - started;
    await persist();
    for (const [index, query] of [...queries, ...negatives].entries()) {
      const keyword = await db.call("list", scopes, query);
      const at = performance.now();
      let semantic: Awaited<ReturnType<typeof semanticRecall>> = [];
      let error: string | undefined;
      try {
        semantic = await semanticRecall(
          db,
          scopes,
          values,
          query,
          AbortSignal.timeout(700),
        );
      } catch (cause) {
        error = String(cause);
      }
      const hybrid = fuseRecall(keyword, semantic);
      const expected = index < queries.length ? ids[index]! : null;
      const ranks = (records: typeof semantic) => {
        const rank = records.findIndex((record) => record.id === expected);
        return rank < 0 ? null : rank + 1;
      };
      report.results.push({
        query,
        expected,
        keywordRank: ranks(keyword),
        semanticRank: ranks(semantic),
        hybridRank: ranks(hybrid),
        keywordCount: keyword.length,
        semanticCount: semantic.length,
        hybridCount: hybrid.length,
        semanticMs: performance.now() - at,
        error,
        scopeLeak: hybrid.some((record) => !scopes.includes(record.scope)),
        keywordIds: keyword.map((record) => record.id),
        semanticIds: semantic.map((record) => record.id),
        hybridIds: hybrid.map((record) => record.id),
      });
      await persist();
      console.log(
        JSON.stringify({
          query: index + 1,
          keywordRank: ranks(keyword),
          hybridRank: ranks(hybrid),
          error: !!error,
        }),
      );
    }
  } finally {
    await db.close();
  }
  console.log(join(directory, "report.json"));
}
void main().catch((error) => {
  console.error(String(error));
  process.exitCode = 1;
});

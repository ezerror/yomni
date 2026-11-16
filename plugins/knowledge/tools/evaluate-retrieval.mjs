import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { KnowledgeStore } from "../src/store.ts";
import { knowledgeChunks, searchKnowledge } from "../src/search.ts";
import { VectorIndex } from "../src/vector-index.ts";

// Small, hand-labelled diagnostic set. It is not a production benchmark.
const documents = [
  ["回滚", "发布后若错误率持续上升，执行回滚，将服务切回上一个稳定版本并通知值班人员。"],
  ["身份认证", "OAuth access token 默认一小时过期，refresh token 用于获取新的访问令牌。"],
  ["备份", "PostgreSQL 数据库每晚两点执行全量备份，异地存储保留三十天。"],
  ["发布", "Deployment runs through staging, canary rollout, and then production after approval."],
  ["限流", "HTTP 429 表示请求频率超限。客户端应按照 Retry-After 等待，然后使用指数退避重试。"],
  ["项目代号", "Aster 项目的验收代号是风铃，负责人是林工，验收截止日期为五月二十日。"],
  ["容器", "Kubernetes 集群的 Pod 健康检查失败时，检查 readiness probe 和应用日志。"],
  ["请假", "员工申请年假时，至少提前三个工作日在系统中提交申请，经主管批准后生效。"],
];
const queries = [
  ["服务上线后报错增加怎样恢复旧版本", "回滚"],
  ["撤销发布并恢复之前的稳定服务", "回滚"],
  ["访问令牌有效期有多久", "身份认证"],
  ["refresh token 的用途", "身份认证"],
  ["数据库备份保存多久", "备份"],
  ["what happens before a production deployment", "发布"],
  ["canary rollout approval", "发布"],
  ["接口返回 429 应该怎么办", "限流"],
  ["too many requests retry strategy", "限流"],
  ["Aster 风铃是哪个项目的验收代号", "项目代号"],
  ["Pod readiness probe 故障排查", "容器"],
  ["休年假需要提前多久申请", "请假"],
  ["误操作后撤销更新恢复旧状态", "回滚"],
  ["登录凭证什么时候失效", "身份认证"],
  ["throttled API exponential delay", "限流"],
  ["带薪休息提前几天提报", "请假"],
  ["如何制作草莓蛋糕", null],
  ["solar system orbital mechanics", null],
];
const cacheIndex = process.argv.indexOf("--cache");
const cache = cacheIndex >= 0 && process.argv[cacheIndex + 1] ? resolve(process.argv[cacheIndex + 1]) : undefined;
const model = "BAAI/bge-small-zh-v1.5";
const root = await mkdtemp(join(tmpdir(), "yomni-retrieval-eval-"));
try {
  const store = new KnowledgeStore(root);
  for (const [title, content] of documents) await store.create("eval", title, content);
  const corpus = await store.list("eval");
  const texts = [...new Set([...corpus.flatMap((document) => knowledgeChunks(document).map((chunk) => chunk.text)), ...queries.map(([query]) => query)])];
  const python = String.raw`import json, sys
from fastembed import TextEmbedding
payload = json.load(sys.stdin)
model = TextEmbedding(model_name=payload['model'], cache_dir=payload.get('cache'))
vectors = [[float(x) for x in row] for row in model.embed(payload['texts'])]
print('YOMNI_EVAL:' + json.dumps(vectors, separators=(',', ':')))
`;
  const stdout = execFileSync("uv", ["run", "--no-project", "--python", "3.12", "--with", "fastembed==0.7.4", "python", "-c", python], {
    input: JSON.stringify({ model, ...(cache ? { cache } : {}), texts }), encoding: "utf8", maxBuffer: 16 * 1024 * 1024,
    timeout: 900_000, windowsHide: true, env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },
  });
  const line = stdout.split(/\r?\n/u).find((item) => item.startsWith("YOMNI_EVAL:"));
  if (!line) throw new Error("本地模型未返回向量");
  const vectors = JSON.parse(line.slice(9));
  assert.equal(vectors.length, texts.length);
  const lookup = new Map(texts.map((text, index) => [text, vectors[index]]));
  const models = { listEmbeddings: async () => [{ id: model, label: model, provider: "local" }], embed: async (_id, inputs) => inputs.map((text) => { const vector = lookup.get(text); if (!vector) throw new Error("fixture text missing"); return vector; }) };
  const index = new VectorIndex(root, store, models, () => {});
  await index.configure("eval", model);
  for (let i = 0; i < 500; i++) { const status = (await index.snapshot("eval")).status; if (status === "ready") break; if (status === "failed") throw new Error("索引失败"); await new Promise((done) => setTimeout(done, 10)); }
  assert.equal((await index.snapshot("eval")).status, "ready");
  const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0) / (Math.hypot(...a) * Math.hypot(...b));
  const rows = [];
  for (const [query, expected] of queries) {
    const lexical = searchKnowledge(corpus, query, 12).map((item) => item.title);
    const similarities = corpus.flatMap((doc) => knowledgeChunks(doc).map((chunk) => ({ title: doc.title, score: dot(lookup.get(query), lookup.get(chunk.text)) }))).sort((a, b) => b.score - a.score);
    const semantic = similarities.filter((item) => item.score > 0).map((item) => item.title);
    const hybrid = (await index.search("eval", corpus, query, 12)).map((item) => item.title);
    rows.push({ query, expected, topSimilarity: Number((similarities[0]?.score ?? 0).toFixed(3)), lexical: [...new Set(lexical)], semantic: [...new Set(semantic)], hybrid: [...new Set(hybrid)] });
  }
  const positives = rows.filter((row) => row.expected);
  const metric = (mode) => ({ top1: positives.filter((row) => row[mode][0] === row.expected).length, top3: positives.filter((row) => row[mode].slice(0, 3).includes(row.expected)).length, reciprocalRank: Number((positives.reduce((sum, row) => { const rank = row[mode].indexOf(row.expected); return sum + (rank < 0 ? 0 : 1 / (rank + 1)); }, 0) / positives.length).toFixed(3)), negativeReturned: rows.filter((row) => !row.expected && row[mode].length).length });
  console.log(JSON.stringify({ model, cases: positives.length, negativeCases: rows.length - positives.length, metrics: { lexical: metric("lexical"), semantic: metric("semantic"), hybrid: metric("hybrid") }, rows }, null, 2));
} finally { await rm(root, { recursive: true, force: true }); }

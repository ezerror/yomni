import { build } from "esbuild";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const evidence = join(
  root,
  "artifacts/m2-service-substrate",
  `isolated-${Date.now()}`,
);
const consumer = await mkdtemp(join(tmpdir(), "modera-service-substrate-"));
await mkdir(evidence, { recursive: true });
const output = join(consumer, "fixture.mjs");
const result = {
  passed: false,
  consumer,
  scope: "service substrate, not full Agent-free desktop",
  inputs: [],
};
try {
  const compiled = await build({
    stdin: {
      resolveDir: root,
      contents: `
import assert from 'node:assert/strict';
import { ServiceRegistry } from './core/packages/plugin-host/src/service-registry.ts';
import { parseCompositionDocument, resolveComposition } from './core/packages/plugin-host/src/composition.ts';
const registry = new ServiceRegistry(() => true);
assert.deepEqual(Object.keys(registry.handles('consumer', {})), []);
const log = ['empty service substrate started without Agent'];
const stops = [];
for (const [id, transform] of [['upper', text => text.toUpperCase()], ['bracket', text => '[' + text + ']']]) {
  stops.push(registry.register(id, { [id + '.text']: { contract: 'example.text', apiVersion: 1,
    methods: { transform: { call: async input => transform(input), stream: async function* (input) { yield transform(input); } } } } }));
}
for (const [id, expected] of [['upper', 'HELLO'], ['bracket', '[hello]']]) {
  const document = parseCompositionDocument({version:1, profiles:{default:{ services:{consumer:{text:{provider:id,service:id+'.text'}}}}}});
  const composition = resolveComposition({profile:'default',known:['upper','bracket','consumer'],layers:[{level:'global',path:'config.yml',document}]});
  const handle = registry.handles('consumer', {text:{contract:'example.text',apiVersion:1}}, undefined, composition.serviceBindings.consumer).text;
  assert.equal(await handle.call('transform','hello'), expected);
  const values = []; for await (const value of handle.stream('transform','hello')) values.push(value);
  assert.deepEqual(values, [expected]); log.push('configuration selected '+id+' for unchanged consumer');
}
for (const stop of stops.reverse()) stop();
assert.equal(registry.resolve('upper.text'),undefined);
assert.equal(registry.resolve('bracket.text'),undefined);
log.push('all service registrations released');
console.log(JSON.stringify({passed:true,log}));
`,
    },
    outfile: output,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    metafile: true,
    tsconfig: join(root, "tsconfig.json"),
    logLevel: "silent",
  });
  result.inputs = Object.keys(compiled.metafile.inputs);
  if (
    result.inputs.some((path) =>
      /core\/packages\/kernel|core\/apps|plugins\//.test(
        path.replaceAll("\\", "/"),
      ),
    )
  )
    throw new Error("Agent or desktop entered the service-only fixture");
  await writeFile(
    join(evidence, "bundle-inputs.json"),
    JSON.stringify(compiled.metafile, null, 2),
  );
  const child = await promisify(execFile)(process.execPath, [output], {
    cwd: consumer,
    env: { ...process.env, NODE_PATH: "" },
  });
  await writeFile(join(evidence, "execution.txt"), child.stdout + child.stderr);
  result.execution = JSON.parse(child.stdout);
  result.passed = result.execution.passed === true;
} catch (error) {
  result.error = String(error.stack ?? error);
  process.exitCode = 1;
} finally {
  await writeFile(
    join(evidence, "result.json"),
    JSON.stringify(result, null, 2),
  );
  process.stdout.write(
    `Service substrate ${result.passed ? "passed" : "failed"}: ${evidence}\n`,
  );
}

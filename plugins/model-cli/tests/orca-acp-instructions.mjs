import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function compareAcpInstructions(upstream, local, temp) {
  const orca = await upstream.import(
    "/src/main/acp/launch/acp-instructions.ts",
  );
  const target = await local.import("/src/protocols/acp-instructions.ts");
  const text = "Review the changes";
  const input = {
    text,
    cwd: temp,
    env: {},
    version: null,
    file: async () => "/fixture/goal.md",
  };
  let meta = 0;
  for (const [provider, actual] of [
    ["Grok", target.grokRules],
    ["Kiro", target.kiroSteering],
    ["Antigravity", target.antigravityPrompt],
  ]) {
    const launch =
      await orca["deliver" + provider + "Instructions"].launch(input);
    const handshake = {
      agentCapabilities: {
        _meta: { antigravity: { systemPrompt: { append: true } } },
      },
    };
    for (const restoring of [true, false]) {
      const ref =
        restoring && !launch.sessionMetaOnReopen
          ? undefined
          : structuredClone(launch.sessionMeta);
      if (ref?.kiro) ref.kiro.steering[0].name = "yomni";
      assert.deepEqual(actual(text, restoring, handshake), ref);
      meta++;
    }
    if (launch.takesSessionMeta) {
      assert.equal(launch.takesSessionMeta({}), false);
      assert.throws(() => actual(text, false, {}));
    }
  }
  const samples = [
    undefined,
    " ",
    "{}",
    '{"model":"kept","instructions":["existing"]}',
    "{bad",
    "null",
    "[]",
    '{"instructions":"bad"}',
  ];
  for (const config of samples) {
    const ref = await orca.deliverKiloInstructions.launch({
      ...input,
      env: { KILO_CONFIG_CONTENT: config },
    });
    assert.equal(
      target.appendInstruction(config, await input.file()),
      ref?.env?.KILO_CONFIG_CONTENT,
    );
  }
  const droid = await target.instructionFile("droid")(temp, text);
  try {
    const ref = await orca.deliverDroidInstructions.launch({
      ...input,
      file: async () => droid.args[1],
    });
    assert.deepEqual(droid.args, ref.args);
    assert.equal((await readFile(droid.args[1], "utf8")).trimEnd(), text);
  } finally {
    await droid.release();
  }
  const copilot = await target.instructionFile("copilot")(temp, text);
  try {
    const dir = copilot.env.COPILOT_CUSTOM_INSTRUCTIONS_DIRS.split(",").at(-1);
    const ref = await orca.deliverCopilotInstructions.launch({
      ...input,
      env: process.env,
      folder: async (path, content) => {
        assert.equal(
          await readFile(
            join(dir, path.replace("orca.instructions", "yomni.instructions")),
            "utf8",
          ),
          content,
        );
        return dir;
      },
    });
    assert.deepEqual(copilot.env, ref.env);
  } finally {
    await copilot.release();
  }
  return { meta, inline: samples.length, files: 2 };
}

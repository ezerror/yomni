import Ajv from "ajv";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parsePluginPackage } from "@yomni/plugin-host";
import { samples, extraSamples, markdown } from "./samples";
export async function collect(pluginsRoot: string) {
  // Read only public package declarations. Previewing a tool never loads its backend.
  const manifests = [
    "websearch",
    "browser",
    "filesystem",
    "search",
    "terminal",
    "todo",
    "interaction",
  ].map((name) => {
    const directory = join(pluginsRoot, name);
    const pkg = JSON.parse(
      readFileSync(join(directory, "package.json"), "utf8"),
    );
    return parsePluginPackage(
      pkg,
      JSON.parse(readFileSync(join(directory, pkg.yomni.manifest), "utf8")),
    ).manifest;
  });
  const definitions = manifests.flatMap((m) => m.tools ?? []);
  const ajv = new Ajv({ strict: false });
  const fixtures = [];
  for (const definition of definitions) {
    if (!definition.presentation || !samples[definition.id])
      throw new Error(`Missing presentation/fixture: ${definition.id}`);
    fixtures.push({
      id: definition.id,
      tool: definition.id,
      ...samples[definition.id],
    });
  }
  fixtures.push(...extraSamples);
  fixtures.find((f) => f.tool === "browser_screenshot").images = [
    {
      mimeType: "image/png",
      data: readFileSync("tools/tool-gallery/screenshot.png").toString(
        "base64",
      ),
    },
  ];
  for (const fixture of fixtures) {
    const definition = definitions.find((d) => d.id === fixture.tool)!;
    if (!ajv.validate(definition.inputSchema, fixture.input))
      throw new Error(`${fixture.id}: ${ajv.errorsText()}`);
  }
  return { definitions, fixtures, markdown };
}

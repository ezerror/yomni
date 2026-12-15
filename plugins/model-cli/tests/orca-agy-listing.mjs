import { antigravityExtensions } from "../src/protocols/antigravity-acp.ts";

// The upstream fixture feeds tab-separated names. Yomni obtains those names
// through ACP. Only reshape the input and output, leaving grouping to the plugin.
export function parseAgyModelListing(data) {
  const availableModels = data.split(/\r?\n/).flatMap(line => {
    const fields = line.split("\t").map(value => value.trim());
    return fields.length === 2 && fields[0] && fields[1] ? [{modelId:fields[0], name:fields[1]}] : [];
  });
  return antigravityExtensions.sessionModels({
    sessionId:"test", models:{currentModelId:"",availableModels},
  }).map(model => ({ id:model.id, label:model.name,
    efforts:model.reasoningOptions.map(option=>({ value:option.id, label:option.label })) }));
}

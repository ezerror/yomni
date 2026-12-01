import type { ApiCliRoute } from "../api-harness";

export const codexModelTokenEnv = "YOMNI_MODEL_TOKEN";

/** TOML values shared by the Codex app-server and interactive CLI. */
export function codexApiProviderConfig(route: Pick<
  ApiCliRoute,
  "baseUrl" | "compatibility" | "subscription" | "nativeTools"
>): Record<string, string> {
  const retries = route.compatibility || route.subscription
    ? ",request_max_retries=0,stream_max_retries=0"
    : "";
  const webSearch = route.nativeTools?.webSearch === true;
  const imageGeneration = route.nativeTools?.imageGeneration === true;
  const nativeSearch = webSearch ? ",supports_standalone_web_search=true" : "";
  const imageActor = imageGeneration
    ? ',http_headers={"x-openai-actor-authorization"="local-image-transport"}'
    : "";
  return {
    model_provider: '"yomni_api"',
    // The provider ID stays stable as the lease URL changes.
    "model_providers.yomni_api": `{name="Yomni API",base_url=${JSON.stringify(route.baseUrl)},env_key="${codexModelTokenEnv}",wire_api="responses",requires_openai_auth=false,supports_websockets=false${retries}${nativeSearch}${imageActor}}`,
    web_search: webSearch ? '"cached"' : '"disabled"',
    "features.image_generation": String(imageGeneration),
    ...(webSearch ? { "features.standalone_web_search": "true" } : {}),
  };
}

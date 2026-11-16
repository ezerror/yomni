import { vi } from "vitest";
import { unwrapHostResult, type HostResult } from "@yomni/contracts";
import type { FrontendServiceCallRequest } from "@yomni/contracts/frontend-services";
import { createFrontendServiceTransport } from "@yomni/plugin-sdk/frontend-services";

let respond: (request: FrontendServiceCallRequest) => HostResult<unknown>;
const transport = createFrontendServiceTransport(async (operation, input) => {
  if (operation !== "call")
    throw new Error("This fixture exercises ordinary service calls");
  return unwrapHostResult(respond(input as FrontendServiceCallRequest));
});

/** Mirrors the generic native transport envelope; domain clients still build their real service requests. */
export function stubFrontendServiceCall(response: typeof respond): void {
  respond = response;
  vi.stubGlobal("yomniPlatform", { services: transport });
}

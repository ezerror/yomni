import type {
  ModelInferenceRequest,
  ModelInferenceOutputEvent,
} from "@yomni/contracts/model-inference";
import type { RetryGate } from "./retry-gate";
export interface ModelRequest extends ModelInferenceRequest {
  readonly signal: AbortSignal;
  readonly recovery: Pick<RetryGate, "request">;
}
export interface ModelAdapter {
  stream(request: ModelRequest): AsyncIterable<ModelInferenceOutputEvent>;
}

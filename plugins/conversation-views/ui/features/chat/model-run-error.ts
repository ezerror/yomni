import {
  MODEL_INPUT_IMAGE_BUDGET,
  MODEL_INPUT_MEDIA_LIMIT,
  MODEL_NO_VISIBLE_RESPONSE,
  MODEL_RESPONSE_REFUSED,
  reportedModelConnectionError,
  reportedCliRunError,
  type CliRunError,
} from "@yomni/contracts";
import {
  modelConnectionError,
  type ModelConnectionError,
} from "@yomni/contracts/model-inference";

export function modelRunError(
  message?: string,
):
  | ModelConnectionError
  | CliRunError
  | "MODEL_NO_VISIBLE_RESPONSE"
  | typeof MODEL_INPUT_IMAGE_BUDGET
  | typeof MODEL_INPUT_MEDIA_LIMIT
  | typeof MODEL_RESPONSE_REFUSED
  | undefined {
  if (!message) return undefined;
  if (
    message === MODEL_NO_VISIBLE_RESPONSE ||
    message.endsWith(`: ${MODEL_NO_VISIBLE_RESPONSE}`)
  )
    return "MODEL_NO_VISIBLE_RESPONSE";
  const terminal = [
    MODEL_INPUT_IMAGE_BUDGET,
    MODEL_INPUT_MEDIA_LIMIT,
    MODEL_RESPONSE_REFUSED,
  ] as const;
  const code = terminal.find(
    (value) => message === value || message.endsWith(`: ${value}`),
  );
  if (code) return code;
  const known = reportedCliRunError(message) ?? reportedModelConnectionError(message);
  if (known) return known;

  // Saved API failures can contain the same wrapper at multiple service boundaries.
  const wrapper =
    /^(?:(?:MODEL_REQUEST_REJECTED|MODEL_REQUEST_ACCEPTANCE_UNKNOWN):\s*)+/.exec(
      message,
    );
  if (!wrapper) return undefined;
  const detail = message.slice(wrapper[0].length);
  const status = /^(?:HTTP\s+(?:status\s+)?)?([45]\d{2})(?=[:\s]|$)/i.exec(
    detail,
  );
  if (status) return modelConnectionError(Number(status[1]));
  return message.startsWith("MODEL_REQUEST_REJECTED:")
    ? "MODEL_CONNECTION_REQUEST"
    : "MODEL_CONNECTION_UNAVAILABLE";
}

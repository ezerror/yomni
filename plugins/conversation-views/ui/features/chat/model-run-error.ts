import {
  MODEL_CONNECTION_ERRORS,
  modelConnectionError,
  type ModelConnectionError,
} from "@yomni/contracts/model-inference";

export function modelRunError(
  message?: string,
): ModelConnectionError | undefined {
  if (!message) return undefined;
  const known = MODEL_CONNECTION_ERRORS.find(
    (code) => message === code || message.endsWith(`: ${code}`),
  );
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

import { stripVTControlCharacters } from "node:util";

// URL user-info in command output is often not a valid URL until redacted.
const credentialsAt = /[^\s/@:?#]+:[^\s/?#]+@/y;
const httpToken = /(https?:\/\/)[^\s/@:?#]+@/gi;

function hasSchemeBefore(value: string, delimiter: number): boolean {
  for (let cursor = delimiter - 1; cursor >= 0; cursor--) {
    const ch = value.charCodeAt(cursor);
    if ((ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122)) return true;
    if ((ch < 48 || ch > 57) && ch !== 43 && ch !== 45 && ch !== 46)
      return false;
  }
  return false;
}

/** Keep SSH usernames while removing URL passwords and HTTP(S) user-info. */
function stripUrlCredentials(message: string): string {
  const spans: string[] = [];
  let retainedStart = 0;
  for (
    let delimiter = message.indexOf("://");
    delimiter >= 0;
    delimiter = message.indexOf("://", delimiter + 3)
  ) {
    if (delimiter < retainedStart || !hasSchemeBefore(message, delimiter))
      continue;
    const authority = delimiter + 3;
    credentialsAt.lastIndex = authority;
    const credentials = credentialsAt.exec(message);
    if (!credentials) continue;
    spans.push(message.slice(retainedStart, authority));
    retainedStart = authority + credentials[0].length;
  }
  return (
    retainedStart ? spans.join("") + message.slice(retainedStart) : message
  ).replace(httpToken, "$1");
}

const csi = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g;
const controls = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g;

/** Remove control bytes before redacting, including escapes inside credentials. */
export function sanitizeCommandDiagnostic(
  message: string,
  headClipped = false,
): string {
  if (headClipped) {
    const lineEnd = message.search(/[\r\n]/);
    if (lineEnd < 0) return "";
    message = message.slice(lineEnd + 1);
  }
  return stripUrlCredentials(
    stripVTControlCharacters(message.replace(csi, "")).replace(controls, ""),
  );
}

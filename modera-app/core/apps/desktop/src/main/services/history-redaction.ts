export function redactHistory(text: string): string {
  return text.replace(
    /\b(?:sk|ghp|github_pat)[-_][a-zA-Z0-9_-]{16,}|\bBearer\s+\S{16,}|-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gi,
    "[REDACTED]",
  );
}

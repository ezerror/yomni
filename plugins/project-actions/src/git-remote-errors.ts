import { sanitizeCommandDiagnostic } from "@yomni/plugin-sdk/workspace-process";

const staleLease = /^[ \t]*![ \t]+\[rejected\][^\r\n]*\(stale info\)[ \t]*$/m;
const remoteRejection =
  /authentication failed|repository not found|not a git repository|does not appear to be a git repository|permission denied|protected branch|pre-receive hook declined|non-fast-forward|fetch first|updates were rejected|stale info|submodule|unable to access|could not resolve host|network is unreachable|connection timed out|failed to connect|rpc failed|remote end hung up/i;
const pushHook = /\b(?:pre-push|prepush)\b|hook declined to push/i;
const hookRunner = /\b(?:husky|lefthook|lint-staged|eslint|oxlint|lint)\b/i;
const pushContext = /\b(?:failed to push|git push)\b/i;
const nestedPush =
  /failed to push all needed submodules|Unable to push submodule/i;
const nestedPath = /Unable to push submodule ['"](.+?)['"]/i;
const nestedRefused =
  /non-fast-forward|fetch first|updates were rejected|remote contains work that you do not have/i;
const normalizedNestedPush =
  /(?:^|:\s)((?:Submodule '[^'\n]+'|A submodule) (?:has remote changes\. Pull inside the submodule, then try again\.|could not be pushed\. Resolve the submodule push error, then try again\.))(?:$|\s)/i;

function submodulePushDetail(diagnostic: string): string | null {
  const prior = normalizedNestedPush.exec(diagnostic);
  if (prior) return prior[1] ?? null;
  if (!nestedPush.test(diagnostic)) return null;
  const path = nestedPath.exec(diagnostic)?.[1]?.trim();
  const subject = path ? `Submodule '${path}'` : "A submodule";
  return nestedRefused.test(diagnostic)
    ? `${subject} has remote changes. Pull inside the submodule, then try again.`
    : `${subject} could not be pushed. Resolve the submodule push error, then try again.`;
}

export function gitPushDiagnostic(message: string): string {
  const diagnostic = sanitizeCommandDiagnostic(message).trim();
  const submodule = submodulePushDetail(diagnostic);
  if (submodule) return submodule;
  if (
    staleLease.test(diagnostic) ||
    (!remoteRejection.test(diagnostic) &&
      (pushHook.test(diagnostic) ||
        (hookRunner.test(diagnostic) && pushContext.test(diagnostic))))
  )
    return diagnostic;
  return (
    diagnostic
      .split(/[\r\n]+/)
      .at(-1)
      ?.trim() ?? ""
  );
}

export function isNoUpstreamError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message
      .split(/[\r\n]+/)
      .some((line) =>
        /^fatal:.*(?:no upstream configured|no tracking information|HEAD does not point|Needed a single revision|ambiguous argument 'HEAD@\{u\}'|no such branch:|upstream branch .* not stored as a remote-tracking branch)/i.test(
          line,
        ),
      )
  );
}

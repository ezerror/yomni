export interface OperationErrorNotice {
  readonly kind: "missing" | "connection" | "permission" | "timeout" | "other";
  readonly title: string;
  readonly description: string;
}

/** Keep the actual OS/service failure while removing Electron's transport wrapper. */
export function operationErrorDetail(cause: unknown): string {
  const value =
    cause && typeof cause === "object"
      ? (cause as { message?: unknown }).message
      : undefined;
  let message = typeof value === "string" ? value : String(cause);
  for (let i = 0; i < 4; i++) {
    const next = message
      .replace(
        /^(?:Error:\s*)*Error invoking remote method ['"][^'"]+['"]:\s*(?:Error:\s*)?/,
        "",
      )
      .replace(/^Error:\s*/, "");
    if (next === message) break;
    message = next;
  }
  return message
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

/** Convert known failures, including Electron's rejected-invoke wrapper, into UI copy. */
export function operationErrorNotice(
  cause: unknown,
  locale = "zh",
): OperationErrorNotice {
  const record =
    cause && typeof cause === "object"
      ? (cause as { code?: unknown; message?: unknown })
      : undefined;
  const message = `${record?.code ?? ""} ${record?.message ?? String(cause)}`;
  const zh = locale.startsWith("zh");
  const notice = (
    kind: OperationErrorNotice["kind"],
    title: string,
    enTitle: string,
    description: string,
    enDescription: string,
  ): OperationErrorNotice => ({
    kind,
    title: zh ? title : enTitle,
    description: zh ? description : enDescription,
  });
  if (/此文件夹已经属于另一个项目/.test(message))
    return notice(
      "other",
      "文件夹已被使用",
      "Folder already in use",
      "此文件夹已经属于另一个项目，请选择其他文件夹。",
      "This folder belongs to another project. Choose a different folder.",
    );
  if (
    /\b(ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|CONNECTION_FAILED)\b|连接失败|连接被拒绝|连接已断开/i.test(
      message,
    )
  )
    return notice(
      "connection",
      "连接暂时不可用",
      "Connection unavailable",
      "无法连接到服务或远程主机。请检查连接和代理设置后重试。",
      "Cannot reach the service or remote host. Check your connection and proxy settings, then retry.",
    );
  if (
    /\b(ETIMEDOUT|ESOCKETTIMEDOUT|TimeoutError)\b|timed? out|超时/i.test(
      message,
    )
  )
    return notice(
      "timeout",
      "连接或操作超时",
      "Operation timed out",
      "服务未及时响应，请检查连接后重试。",
      "The service did not respond in time. Check the connection and retry.",
    );
  if (/\b(EACCES|EPERM)\b|permission denied|权限不足|拒绝访问/i.test(message))
    return notice(
      "permission",
      "无法访问此位置",
      "Access denied",
      "当前没有访问权限。请检查文件夹权限或连接授权后重试。",
      "Check folder permissions or connection authorization, then retry.",
    );
  if (
    /\b(ENOENT|ENOTDIR)\b|no such file or directory|Failed to open path|项目文件夹不存在/i.test(
      message,
    )
  )
    return notice(
      "missing",
      "找不到项目文件夹或文件",
      "Folder or file unavailable",
      "原位置可能已移动、改名或删除。请恢复原位置，或重新选择项目文件夹。",
      "The location may have been moved, renamed, or deleted. Restore it or choose the project folder again.",
    );
  return notice(
    "other",
    "操作未完成",
    "Operation failed",
    "请重试。如果问题仍然存在，请检查相关服务或插件设置。",
    "Retry the operation. If it still fails, check the service or plugin settings.",
  );
}

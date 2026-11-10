export function validProjectName(name: string): boolean {
  return name.trim().length > 0 && name.trim().length <= 80;
}

/** Keep initial folder names consistent with the workspace-resource provider. */
export function validProjectDirectoryName(name: string): boolean {
  const segment = name.trim();
  return (
    validProjectName(segment) &&
    !/[<>:"/\\|?*\u0000-\u001f]/.test(segment) &&
    !/[. ]$/.test(segment) &&
    segment !== "." &&
    segment !== ".." &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(segment)
  );
}

export function repositoryFolderName(repository: string): string {
  return (
    repository
      .trim()
      .replace(/[?#].*$/, "")
      .replace(/[\\/]+$/, "")
      .split(/[\\/:]/)
      .pop()
      ?.replace(/\.git$/i, "") ?? ""
  );
}

// Legacy workspace API adapter; remove after remaining callers migrate to fs.read.
export {
  readDirectoryMetadata as readWorkspaceDirectory,
  workspaceRelativePath,
} from "../plugins/files/directory-metadata";

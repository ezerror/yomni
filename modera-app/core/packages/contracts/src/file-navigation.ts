/** A file viewer is an existing panel contribution with accepts: "file". */
export interface FileProviderSnapshot {
  id: "files.open";
  selected?: string | undefined;
  providers: readonly { id: string; title: string }[];
}
export interface OpenFileInput {
  path: string;
}
export interface OpenFileResult {
  opened: boolean;
}

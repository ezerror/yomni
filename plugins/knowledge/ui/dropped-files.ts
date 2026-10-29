/** Read native dropped directories in batches, preserving the same paths as folder upload. */
export async function droppedFiles(transfer: DataTransfer): Promise<File[]> {
  const entries = Array.from(transfer.items)
    .map((item) => item.webkitGetAsEntry?.())
    .filter((item): item is FileSystemEntry => !!item);
  if (!entries.length) return Array.from(transfer.files);
  const result: File[] = [];
  const visit = async (entry: FileSystemEntry, parent: string) => {
    const path = parent ? parent + "/" + entry.name : entry.name;
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (entry as FileSystemFileEntry).file(resolve, reject),
      );
      if (parent)
        Object.defineProperty(file, "webkitRelativePath", { value: path });
      result.push(file);
    } else if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      for (;;) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          reader.readEntries(resolve, reject),
        );
        if (!batch.length) break;
        for (const child of batch) await visit(child, path);
      }
    }
  };
  for (const entry of entries) await visit(entry, "");
  return result;
}

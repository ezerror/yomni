export function filePathLabels(paths: readonly string[]) {
  const groups = new Map<string, { path: string; parents: string[] }[]>();
  for (const path of paths) {
    const parents = path.split(/[\\/]/);
    const name = parents.pop() || path;
    const group = groups.get(name) ?? [];
    group.push({ path, parents });
    groups.set(name, group);
  }

  const labels = new Map<string, { name: string; directory?: string }>();
  const suffix = (parents: string[], depth: number) =>
    parents.slice(-depth).join("/") || (parents.length ? "/" : ".");

  for (const [name, group] of groups) {
    for (const entry of group) {
      if (group.length === 1) {
        labels.set(entry.path, { name });
        continue;
      }
      let depth = 1;
      while (
        depth < entry.parents.length &&
        group.some(
          (other) =>
            other !== entry &&
            suffix(other.parents, depth) === suffix(entry.parents, depth),
        )
      ) {
        depth++;
      }
      labels.set(entry.path, { name, directory: suffix(entry.parents, depth) });
    }
  }
  return labels;
}

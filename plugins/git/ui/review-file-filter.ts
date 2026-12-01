const testDirectories = new Set([
  "__tests__",
  "__mocks__",
  "__fixtures__",
  "__snapshots__",
  "fixtures",
  "mocks",
  "test",
  "tests",
  "spec",
  "specs",
  "e2e",
  "cypress",
  "testdata",
]);

function isTestFile(path: string) {
  const segments = path.split("/");
  const name = segments.pop() ?? "";
  return (
    segments.some((directory) => testDirectories.has(directory.toLowerCase())) ||
    /\.(test|spec|e2e|fixtures?|mocks?)\.[^.]+$|\.snap$/i.test(name) ||
    /^(vitest|jest)\.setup\.[^.]+$/i.test(name) ||
    /_(test|spec)\.[^.]+$|^test_.+\.py$|^conftest\.py$/i.test(name) ||
    /(Tests?|Spec)\.(java|kt|kts|scala|cs|php|swift)$/.test(name)
  );
}

/** Filters the view of Git paths, preserving the original paths and order. */
export function filterReviewFiles<File extends { path: string }>(
  files: readonly File[],
  hideTests: boolean,
  revealedPath?: string,
) {
  const testPaths = new Set(
    files.filter(({ path }) => isTestFile(path)).map(({ path }) => path),
  );
  const visibleFiles = hideTests
    ? files.filter(({ path }) => path === revealedPath || !testPaths.has(path))
    : files;
  return { visibleFiles, hasTestFiles: testPaths.size > 0 };
}

import { expect, it } from "vitest";
import { filterReviewFiles } from "../ui/review-file-filter";

const production = [
  "src/Latest.java",
  "src/Mockup.ts",
  "src/specification.ts",
  "src/contest/readme.md",
];
const tests = [
  "src/Parser.test.ts",
  "src/Parser.spec.ts",
  "src/ParserTest.java",
  "src/__tests__/Parser.ts",
  "spec/parser.rb",
  "plugins/core/tests/runtime.ts",
  "packages/service/parser_test.go",
  "tools/test_parser.py",
  "tools/conftest.py",
  "vitest.setup.ts",
  "fixtures/parser.json",
  "src/parser.mocks.ts",
  "Parser.test.ts.snap",
];

it("hides common tests and support files while keeping original Git paths and order", () => {
  const files = [...tests, ...production].map((path, index) => ({ path, index }));
  expect(filterReviewFiles(files, false)).toEqual({
    visibleFiles: files,
    hasTestFiles: true,
  });
  expect(filterReviewFiles(files, true)).toEqual({
    visibleFiles: files.slice(tests.length),
    hasTestFiles: true,
  });
  expect(filterReviewFiles(files.slice(tests.length), true).hasTestFiles).toBe(
    false,
  );
});

it("reveals only the exact test target and allows all other tests to stay hidden", () => {
  const files = [
    { path: "src/Parser.test.ts" },
    { path: "other/Parser.test.ts" },
    { path: "src/Parser.ts" },
  ];
  const testsOnly = files.slice(0, 2);
  expect(
    filterReviewFiles(files, true, "other/Parser.test.ts").visibleFiles,
  ).toEqual(files.slice(1));
  expect(filterReviewFiles(testsOnly, true, "Parser.test.ts")).toEqual({
    visibleFiles: [],
    hasTestFiles: true,
  });
  expect(filterReviewFiles(testsOnly, false).visibleFiles).toEqual(testsOnly);
});

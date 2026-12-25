import * as t from "node:assert/strict";
import jsxTestSuite from "jsx-test-suite";
import { it, describe } from "bun:test";
import { parseMeriyah } from "./parser-meriyah.ts";
import { parseAcorn, isAcornParseError } from "./parser-acorn.ts";

const IS_CI = Boolean(Bun.env.CI);
const FOCUSING_TEST = "";

const failingTests: {
  unableToParse: Set<string>;
  notAligned: Set<string>;
} = {
  unableToParse: new Set([]),
  notAligned: new Set([]),
};

let comparedCount = 0;

console.debug("Running AST alignment tests (JSX)");

if (IS_CI) {
  t.ok(!FOCUSING_TEST);
}

let testCases = jsxTestSuite;
if (FOCUSING_TEST) {
  testCases = testCases.filter(({ name }) => name === FOCUSING_TEST);
  t.equal(testCases.length, 1);
}

describe("AST alignment with Acorn (JSX)", () => {
  comparedCount = 0;
  for (const testCase of testCases) {
    if (testCase.error) {
      continue;
    }

    it(testCase.name, () => {
      runTest(testCase);
    });
  }
});

function runTest(testCase: (typeof jsxTestSuite)[number]) {
  let acornAst;
  let parseError;
  try {
    acornAst = parseAcorn(testCase.input, {
      sourceFile: testCase.name,
      jsx: true,
    });
  } catch (error) {
    if (!isAcornParseError(error)) {
      throw error;
    }

    parseError = error;
  }

  const shouldFailToParse = failingTests.unableToParse.has(testCase.name);
  if (shouldFailToParse) {
    t.ok(parseError);
  } else {
    t.ok(acornAst);
  }

  if (parseError) {
    return;
  }

  const meriyahAst = parseMeriyah(testCase.input, { jsx: true });

  const shouldNotAlign = failingTests.notAligned.has(testCase.name);
  if (shouldNotAlign) {
    t.notDeepEqual(meriyahAst, acornAst);
  } else {
    t.deepEqual(meriyahAst, acornAst);
  }
}

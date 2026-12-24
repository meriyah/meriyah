import * as t from "node:assert/strict";
import jsxTestSuite from "jsx-test-suite";
import { it } from "bun:test";
import { parseMeriyah } from "./parser-meriyah.ts";
import { parseAcorn } from "./parser-acorn.ts";

const { TEST_JSX_FILE } = Bun.env;

const notAlignedTests: Set<string> = new Set([]);

// How many of the `jsx-test-suite` cases are actually compared against Acorn.
// `runTest` silently skips every case Acorn cannot parse, so a `parseAcorn` that
// lost its JSX support skips all of them and this test passes while comparing
// nothing. `jsx-test-suite` is version pinned, so this is an exact number.
const EXPECTED_COMPARED_COUNT = 40;

let comparedCount = 0;

console.debug("Running AST alignment tests with Acorn (JSX)");

it(
  "AST alignment with Acorn (JSX)",
  () => {
    let testCases = jsxTestSuite;
    if (TEST_JSX_FILE) {
      testCases = testCases.filter(({ name }) => name === TEST_JSX_FILE);
      t.equal(testCases.length, 1);
    }

    comparedCount = 0;
    for (const testCase of testCases) {
      runTest(testCase);
    }

    if (!TEST_JSX_FILE) {
      t.equal(
        comparedCount,
        EXPECTED_COMPARED_COUNT,
        `Compared ${comparedCount} of ${testCases.length} 'jsx-test-suite' cases against Acorn, expected ${EXPECTED_COMPARED_COUNT}. ` +
          "Cases Acorn cannot parse are skipped, so a drop means Acorn is no longer parsing JSX and this test is comparing nothing.",
      );
    }
  },
  Infinity,
);

function runTest(testCase: (typeof jsxTestSuite)[number]) {
  let acornAst;
  try {
    acornAst = parseAcorn(testCase.input, { jsx: true });
  } catch (error) {
    if (error instanceof SyntaxError && "loc" in error) {
      return;
    }
    throw error;
  }

  comparedCount++;

  const meriyahAst = parseMeriyah(testCase.input, { jsx: true });

  if (notAlignedTests.has(testCase.name)) {
    try {
      t.notDeepEqual(meriyahAst, acornAst);
    } catch {
      throw new Error(
        `'${testCase.name}' now have the same AST shape as Acorn, please remove from the 'notAlignedTests'.`,
      );
    }

    return;
  }

  try {
    t.deepEqual(meriyahAst, acornAst);
  } catch (error) {
    if (!TEST_JSX_FILE)
      console.log(
        `Test faild, use this commmand to debug\n$ TEST_JSX_FILE=${testCase.name} bun test ./test/conformance/jsx-ast-alignment.test.ts`,
      );
    console.error(testCase);
    throw error;
  }
}

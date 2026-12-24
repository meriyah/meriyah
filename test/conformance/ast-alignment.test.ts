import * as t from "node:assert/strict";
import * as acorn from "acorn";
import { it } from "bun:test";
import getTest262Fixtures, {
  type TestCase,
} from "../../test262/get-test262-fixtures.ts";
import { parseAcorn } from "./acorn.ts";
import { parseMeriyah } from "./meriyah.ts";

const { TEST262_FILE } = Bun.env;

const notAlignedTests = new Set<string>();

// `runTest` silently skips every fixture Acorn cannot parse, so a `parseAcorn`
// that stopped working would skip all of them and this test would pass while
// comparing nothing. The number of fixtures is checked as well, because a ratio
// on its own is vacuously true when there are none to compare. Acorn parses
// nearly every fixture, but both numbers move with the test262 pin, with
// `test262/unsupported-features.txt` and with `test262/whitelist.txt`, so these
// are floors rather than exact counts.
const MINIMUM_FIXTURE_COUNT = 40_000;
const MINIMUM_COMPARED_RATIO = 0.9;

let comparedCount = 0;

console.debug("Running AST alignment tests with Acorn");

it(
  "AST alignment with Acorn",
  async () => {
    // For some unknown reason, can't run tests directly inside the `for..await..of` loop
    const tests = [];
    for await (const testCase of getTest262Fixtures(
      TEST262_FILE ? [TEST262_FILE] : undefined,
    )) {
      tests.push(testCase);
    }

    if (TEST262_FILE) {
      t.equal(tests.length, 1);
    }

    comparedCount = 0;
    for (const testCase of tests) {
      runTest(testCase);
    }

    if (!TEST262_FILE) {
      t.ok(
        tests.length >= MINIMUM_FIXTURE_COUNT,
        `Loaded ${tests.length} test262 fixtures, expected at least ${MINIMUM_FIXTURE_COUNT}. ` +
          "Nothing is compared when the fixtures are missing, so this has to be checked separately from the ratio below.",
      );
      t.ok(
        comparedCount >= tests.length * MINIMUM_COMPARED_RATIO,
        `Compared ${comparedCount} of ${tests.length} test262 fixtures against Acorn, expected at least ${MINIMUM_COMPARED_RATIO * 100}%. ` +
          "Fixtures Acorn cannot parse are skipped, so a drop means Acorn is no longer parsing them and this test is comparing nothing.",
      );
    }
  },
  Infinity,
);

function runTest(testCase: TestCase) {
  let acornAst;
  try {
    acornAst = parseAcorn(testCase.contents, {
      sourceType: testCase.sourceType,
    });
  } catch (error) {
    if (error instanceof SyntaxError && "loc" in error) {
      return;
    }
    throw error;
  }

  comparedCount++;

  const meriyahAst = parseMeriyah(testCase.contents, {
    sourceType: testCase.sourceType,
  });

  if (notAlignedTests.has(testCase.file)) {
    try {
      t.notDeepEqual(meriyahAst, acornAst);
    } catch {
      throw new Error(
        `'${testCase.file}' now have the same AST shape as Acorn, please remove from the 'notAlignedTests'.`,
      );
    }

    return;
  }

  try {
    t.deepEqual(meriyahAst, acornAst);
  } catch (error) {
    if (!TEST262_FILE)
      console.log(
        `Test faild, use this commmand to debug\n$ TEST262_FILE=${testCase.file} bun test ./test/conformance/ast-alignment.test.ts`,
      );
    console.error(testCase);
    throw error;
  }
}

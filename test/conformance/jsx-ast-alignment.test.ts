import * as t from "node:assert/strict";
import jsxTestSuite from "jsx-test-suite";
import { it, describe } from "bun:test";
import { MeriyahAstWithComments, parseMeriyah } from "./parser-meriyah.ts";
import { parseAcorn, isAcornParseError } from "./parser-acorn.ts";
import { isBabelParseError, parseBabel } from "./parser-babel.ts";

const IS_CI = Boolean(Bun.env.CI);
const FOCUSING_TEST = "";

const parsers = [
  {
    name: "acorn",
    parse: (testCase: (typeof jsxTestSuite)[number]) =>
      parseAcorn(testCase.input, {
        sourceFile: testCase.name,
        jsx: true,
      }),
    isParseError: isAcornParseError,
    unableToParse: new Set<string>([]),
    notAligned: new Set<string>([]),
  },
  {
    name: "babel",
    parse: (testCase: (typeof jsxTestSuite)[number]) =>
      parseBabel(testCase.input, { plugins: ["jsx"] }),
    isParseError: isBabelParseError,
    unableToParse: new Set<string>([]),
    notAligned: new Set<string>([]),
  },
];

console.debug("Running AST alignment tests (JSX)");

if (IS_CI) {
  t.ok(!FOCUSING_TEST);
}

let testCases = jsxTestSuite;
if (FOCUSING_TEST) {
  testCases = testCases.filter(({ name }) => name === FOCUSING_TEST);
  t.equal(testCases.length, 1);
}

describe("AST alignment (JSX)", () => {
  for (const testCase of testCases) {
    if (testCase.error) {
      continue;
    }

    runTest(testCase);
  }
});

function runTest(testCase: (typeof jsxTestSuite)[number]) {
  const results = parsers.map((parser) => {
    let parseResult;
    let parseError;

    try {
      parseResult = parser.parse(testCase);
    } catch (error) {
      if (!parser.isParseError(error)) {
        throw error;
      }
      parseError = error;
    }

    return { parser, parseResult, parseError };
  });

  let meriyahAst;
  for (const { parser, parseResult, parseError } of results) {
    it(`${parser.name}: ${testCase.name}`, () => {
      assertParseResult({
        testCase,
        parser,
        parseResult,
        parseError,
        shouldFail: parser.unableToParse.has(testCase.name),
      });

      if (!parseResult) {
        return;
      }

      meriyahAst ??= parseMeriyah(testCase.input, { jsx: true });
      assertAst({
        testCase,
        parser,
        foreignAst: parseResult,
        meriyahAst,
        shouldFail: parser.notAligned.has(testCase.name),
      });
    });
  }
}

function assertParseResult({
  testCase,
  parser,
  parseResult,
  parseError,
  shouldFail,
}: {
  testCase: (typeof testCases)[number];
  parser: (typeof parsers)[number];
  parseResult: MeriyahAstWithComments | undefined;
  parseError: Error | undefined;
  shouldFail: boolean;
}) {
  if (shouldFail) {
    try {
      t.ok(parseError);
    } catch (error) {
      throw new Error(
        `'${testCase.name}' now can be parsed by '${parser.name}' succsfully, please remove from 'unableToParse'.`,
        { cause: error },
      );
    }

    return;
  }

  t.ok(parseResult);
}

function assertAst({
  testCase,
  parser,
  foreignAst,
  meriyahAst,
  shouldFail,
}: {
  testCase: (typeof testCases)[number];
  parser: (typeof parsers)[number];
  foreignAst: MeriyahAstWithComments;
  meriyahAst: MeriyahAstWithComments;
  shouldFail: boolean;
}) {
  if (shouldFail) {
    try {
      t.notDeepEqual(meriyahAst, foreignAst);
    } catch (error) {
      throw new Error(
        `'${testCase.name}' now have the same AST shape as '${parser.name}', please remove from 'notAligned'.`,
        { cause: error },
      );
    }

    return;
  }

  t.deepEqual(meriyahAst, foreignAst);
}

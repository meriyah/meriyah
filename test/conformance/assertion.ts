import * as t from "node:assert/strict";
import { MeriyahAstWithComments } from "./parser-meriyah.ts";

function assertParseResult({
  testCase,
  parser,
  parseResult,
  parseError,
  shouldFail,
}: {
  testCase: { name: string };
  parser: { name: string };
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
  testCase: { name: string };
  parser: { name: string };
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

export { assertAst, assertParseResult };

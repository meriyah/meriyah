import * as babel from "@babel/parser";
import * as babelTypes from "@babel/types";
import { visitNode } from "../test-utils.ts";
import type * as ESTree from "../../src/estree.ts";
import type { MeriyahAstWithComments } from "./parser-meriyah.ts";
import assert from "node:assert/strict";

const getSingleLineCommentType = (
  comment: babelTypes.CommentLine,
  text: string,
): ESTree.CommentType => {
  const firstFourCharacters = text.slice(comment.start, comment.start! + 4);

  if (firstFourCharacters === "<!--") {
    return "HTMLOpen";
  }

  const firstThreeCharacters = firstFourCharacters.slice(0, -1);

  if (firstThreeCharacters === "-->") {
    return "HTMLClose";
  }

  const firstTwoCharacters = firstThreeCharacters.slice(0, -1);

  if (firstTwoCharacters === "#!") {
    return "HashbangComment";
  }

  return "SingleLine";
};

function transformAcornBabelAst({
  file,
  text,
}: {
  file: ReturnType<typeof babel.parse>;
  text: string;
}): MeriyahAstWithComments {
  return visitNode(
    { ...file.program, comments: file.comments },
    (babelNode: babelTypes.Node | babelTypes.Comment) => {
      // Convert to plain object
      const node = {
        ...babelNode,
        loc: {
          start: {
            line: babelNode.loc!.start.line,
            column: babelNode.loc!.start.column,
          },
          end: {
            line: babelNode.loc!.end.line,
            column: babelNode.loc!.end.column,
          },
        },
      };

      switch (babelNode.type) {
        case "Program":
          // @ts-expect-error -- missing in types
          if (node.interpreter === null) {
            // @ts-expect-error -- missing in types
            delete node.interpreter;
          }
          return node;

        case "CommentBlock":
          return Object.assign(node, {
            type: "MultiLine",
            range: [node.start, node.end],
          });

        case "CommentLine":
          return Object.assign(node, {
            type: getSingleLineCommentType(babelNode, text),
            range: [node.start, node.end],
          });

        case "FunctionDeclaration":
          // @ts-expect-error -- missing in types
          if (node.expression === false) {
            // @ts-expect-error -- missing in types
            delete node.expression;
          }
          return node;
      }

      return node;
    },
  );
}

const enforecedOptions = {
  allowImportExportEverywhere: false,
  allowReturnOutsideFunction: false,
  allowNewTargetOutsideFunction: false,
  allowSuperOutsideMethod: false,
  allowUndeclaredExports: false,
  errorRecovery: false,
  createParenthesizedExpressions: true,
  attachComment: false,
  tokens: false,
} satisfies babel.ParserOptions;

function parseBabel(
  text: string,
  options?: Omit<babel.ParserOptions, keyof typeof enforecedOptions>,
) {
  const plugins = options?.plugins ?? [];
  assert.ok(!plugins.includes("estree"), "Please remove 'esree' plugin.");

  const file = babel.parse(text, {
    ranges: true,
    ...options,
    plugins: [...plugins, "estree"],
    ...enforecedOptions,
  });

  return transformAcornBabelAst({
    file,
    text,
  });
}

const isBabelParseError = (error: unknown) =>
  error instanceof SyntaxError && "loc" in error;

export { parseBabel, isBabelParseError };

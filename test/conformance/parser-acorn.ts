import * as acorn from "acorn";
import { visitNode } from "../test-utils.ts";
import type * as ESTree from "../../src/estree.ts";
import acornJsx from "acorn-jsx";
import type { MeriyahAstWithComments } from "./parser-meriyah.ts";

const getSingleLineCommentType = (
  comment: acorn.Comment,
  text: string,
): ESTree.CommentType => {
  const firstFourCharacters = text.slice(comment.start, comment.start + 4);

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

function transformAcornAst({
  program,
  comments,
  text,
}: {
  program: acorn.Program;
  comments: acorn.Comment[];
  text: string;
}): MeriyahAstWithComments {
  return visitNode({ ...program, comments }, (node: Record<string, any>) => {
    // Convert to plain object
    node = {
      ...node,
      loc: { start: { ...node.loc!.start }, end: { ...node.loc!.end } },
    };

    switch (node.type) {
      case "Block":
        return Object.assign(node, { type: "MultiLine" });
      case "Line": {
        const type = getSingleLineCommentType(node as acorn.Comment, text);
        return Object.assign(node, { type });
      }
      case "FunctionExpression":
      case "FunctionDeclaration":
        // Depreacted property https://github.com/acornjs/acorn/pull/1361
        if (node.expression === false) {
          delete node.expression;
        }
        return node;
      case "ArrowFunctionExpression":
        // Not in ESTree
        if (node.id === null) {
          delete node.id;
        }
        return node;
      case "ImportDeclaration":
      case "ImportExpression":
        if (!("phase" in node)) {
          node.phase = null;
        }
        return node;
      case "ClassExpression":
      case "ClassDeclaration":
      case "AccessorProperty":
      case "PropertyDefinition":
      case "MethodDefinition":
        if (!("decorators" in node)) {
          node.decorators = [];
        }
        return node;
      case "JSXOpeningFragment":
        // Not in ESTree, `acorn-jsx` adds them, Babel doesn't
        // https://github.com/react/jsx/blob/main/AST.md#jsx-fragment
        delete node.attributes;
        delete node.selfClosing;
        return node;
    }

    return node;
  });
}

const isAcornParseError = (error: unknown) =>
  error instanceof SyntaxError && "loc" in error;

let acornJsxParser;
function parseAcorn(
  text: string,
  options?: Partial<Omit<acorn.Options, "OnComment">> & { jsx?: boolean },
) {
  let parser = acorn;

  if (options?.jsx) {
    acornJsxParser ??= acorn.Parser.extend(acornJsx());
    parser = acornJsxParser;
  }

  const comments: acorn.Comment[] = [];

  let program;
  try {
    program = parser.parse(text, {
      ecmaVersion: "latest",
      locations: true,
      ranges: true,
      preserveParens: true,
      ...options,
      onComment: comments,
    });
  } catch (error) {
    if (isAcornParseError(error)) {
      return;
    }

    throw error;
  }

  return transformAcornAst({
    program,
    comments,
    text,
  });
}

export { parseAcorn };

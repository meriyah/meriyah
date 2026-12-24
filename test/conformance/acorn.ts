import * as acorn from "acorn";
import { visitNode } from "../test-utils.ts";
import type * as ESTree from "../../src/estree.ts";
import acornJsx from "acorn-jsx";
import type { MeriyahAstWithComments } from "./meriyah.ts";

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

function transformAcornAstToMeriyah({
  program,
  text,
}: {
  program: acorn.Program;
  comments: acorn.Comment[];
  text: string;
}): MeriyahAstWithComments {
  return visitNode(program, (node: Record<string, any>) => {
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
    }

    return node;
  });
}

function parseAcorn(
  text: string,
  options?: Partial<Omit<acorn.Options, "OnComment">>,
) {
  const comments: acorn.Comment[] = [];
  const program = acorn.parse(text, {
    ecmaVersion: "latest",
    locations: true,
    ranges: true,
    preserveParens: true,
    ...options,
    onComment: comments,
  });

  return transformAcornAstToMeriyah({
    program,
    comments,
    text,
  });
}

export { parseAcorn };

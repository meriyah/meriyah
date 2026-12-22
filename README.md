<h1 align="center">Meriyah</h1>

<p align="center"> 100% compliant, self-hosted javascript parser with high focus on both performance and stability. Stable and already used in production.</p>

<p align="center">
    <a href="https://www.npmjs.com/package/meriyah"><img src="https://img.shields.io/npm/v/meriyah.svg?style=flat-square" alt="Meriyah NPM"/></a>
    <a href="https://github.com/meriyah/meriyah/actions/workflows/node.js.yml?query=branch%3Amain"><img src="https://img.shields.io/github/actions/workflow/status/meriyah/meriyah/node.js.yml?branch=main&label=test&style=flat-square" alt="Node.js CI"/></a>
    <a href="https://app.codecov.io/gh/meriyah/meriyah"><img src="https://img.shields.io/codecov/c/github/meriyah/meriyah?style=flat-square" alt="Coverage"/></a>
    <a href="https://github.com/meriyah/meriyah/blob/master/LICENSE.md"><img src="https://img.shields.io/github/license/meriyah/meriyah.svg?style=flat-square" alt="License" /></a>
</p>

<br>

[Interactive Playground](https://meriyah.github.io/meriyah)
[Benchmark](https://meriyah.github.io/meriyah/performance)

## Features

- Conforms to the standard ECMAScript® 2024 (ECMA-262 15th Edition) language specification
  - See [RegExp support](#regexp-support)
- Support some TC39 stage 3 proposals via option "next"
- Support for additional ECMAScript features for Web Browsers (Annex B)
- JSX support via option "jsx"
- Does **NOT** support TypeScript or Flow syntax
- Track syntactic node locations with option "ranges" or "loc"
- Emits an ESTree-compatible abstract syntax tree
- No backtracking
- Low memory usage

## ESNext Stage 3 features

### Supported stage 3 features:

These features need to be enabled with the `next` option.

- [Decorators](https://github.com/tc39/proposal-decorators)
- [Source Phase Imports](https://github.com/tc39/proposal-source-phase-imports)
- [Deferring Module Evaluation](https://github.com/tc39/proposal-defer-import-eval)

## RegExp support

Meriyah doesn't parse RegExp internal syntax, ESTree spec didn't require internal structure of RegExp. Meriyah
does use JavaScript runtime to validate the RegExp literal by default. That means Meriyah's RegExp support is only as good
as JavaScript runtime's RegExp support.

As of May 2025, some latest RegExp features requires Node.js>=24.

- [RegExp modifiers](https://github.com/tc39/proposal-regexp-modifiers)
- [RegExp duplicate named groups](https://github.com/tc39/proposal-duplicate-named-capturing-groups)

Use `validateRegex: false` if you want consistent behavior in different environments or don't need errors for invalid RegExp.

## Installation

```sh
npm install meriyah --save-dev
```

Note since v8.0.0, meriyah only ships ESM build. If users want to use UMD or CommonJS builds, please use v7.4.7.

For those who really want alternative format from latest release, you may bundle with following commands:

```sh
# CommonJS
bun build node_modules/meriyah/dist/meriyah.mjs --format=cjs --outfile=meriyah.cjs
# UMD (Rollup)
bunx rollup node_modules/meriyah/dist/meriyah.mjs --format=umd --name=meriyah --file meriyah.umd.js
# UMD (Rolldown)
bunx rolldown node_modules/meriyah/dist/meriyah.mjs --format=umd --name=meriyah --file meriyah.umd.js
```

## API

Meriyah generates `AST` according to [ESTree AST format](https://github.com/estree/estree), and can be used to perform [syntactic analysis](https://en.wikipedia.org/wiki/Parsing) (parsing) of a JavaScript program, and with `ES2015` and later a JavaScript program can be either [a script or a module](https://tc39.github.io/ecma262/index.html#sec-ecmascript-language-scripts-and-modules).

The `parse` method exposed by meriyah takes an optional `options` object which allows you to specify whether to parse in [`script`](https://tc39.github.io/ecma262/#sec-parse-script) mode (the default) or in [`module`](https://tc39.github.io/ecma262/#sec-parsemodule) mode.

```js
import { parse } from "meriyah";
const result = parse('let some = "code";', { ranges: true });
```

The available options:

```ts
{
  // Indicate the mode the code should be parsed in 'script', 'module', or 'commonjs' mode, default `'script'`
  sourceType: 'script' | 'module' | 'commonjs';

  // The flag to enable stage 3 support (ESNext), default `false`
  next: boolean;

  // Enable start/end offsets to each node, default `false`
  // true: emit start, end, and range: [start, end] (backwards compatible)
  // object: selectively enable { start, end, range } — e.g. { start: true, end: true }
  ranges: boolean | { start?: boolean; end?: boolean; range?: boolean };

  // Enable web compatibility, default `false`
  webcompat: boolean;

  // The flag to enable line/column location information to each node, default `false`
  loc: boolean;

  // The flag to attach raw property to each literal and identifier node, default `false`
  raw: boolean;

  // The flag to enable implied strict mode, default `false`
  impliedStrict: boolean;

  // Allows comment extraction. Accepts either a function or array, default `undefined`
  onComment: [];

  // Allows detection of automatic semicolon insertion. Accepts a callback function that will be passed the character offset where the semicolon was inserted, default `undefined`
  onInsertedSemicolon: (position: number) => {};

  // Allows token extraction. Accepts either a function or array, default `undefined`
  onToken: [];

  // Enable non-standard parenthesized expression node, default `false`
  preserveParens: boolean;

  // Enable lexical binding and scope tracking, default `false`
  lexical: boolean;

  // Adds a source attribute in every node’s loc object when the locations option is `true`
  source: string; // Set to source: 'source-file.js'

  // Enable React JSX parsing, default `false`
  jsx: boolean;

  // Validate regular expressions with runtime, default `true`
  validateRegex: boolean;
}
```

### onComment and onToken

If an array is supplied, comments/tokens will be pushed to the array, the item in the array contains `start/end/range` information when ranges flag is true, it will also contain `loc` information when loc flag is true.

If a function callback is supplied, the signature must be

```ts
declare function onComment(
  type: string,
  value: string,
  start: number,
  end: number,
  loc: SourceLocation,
): void;

declare function onToken(
  token: string,
  start: number,
  end: number,
  loc: SourceLocation,
): void;
```

Note the `start/end/loc` information are provided to the function callback regardless of the settings on ranges and loc flags. onComment callback has one extra argument `value: string` for the body string of the comment.

#### Attaching comments to nodes

Comments are not part of the AST. To find the comments that belong to a node, collect them with `onComment` and attach them by position, for example with [estree-util-attach-comments](https://github.com/syntax-tree/estree-util-attach-comments):

```js
import { parse } from "meriyah";
import { attachComments } from "estree-util-attach-comments";

const comments = [];
const ast = parse("const a = /* @__PURE__ */ f();", {
  ranges: true,
  onComment: comments,
});
attachComments(ast, comments);

console.log(ast.body[0].declarations[0].init.comments);
// [{ type: 'MultiLine', value: ' @__PURE__ ', start: 10, end: 25, range: [10, 25], leading: true, trailing: false }]
```

The comments are matched to nodes by their positions, so `ranges` or `loc` must be enabled. Without them the comments carry no position and nothing is attached.

### onInsertedSemicolon

If a function callback is supplied, the signature must be

```ts
declare function onInsertedSemicolon(position: number): void;
```

### `isParseError`

Exposed for error instance checking.

```js
import { parse, isParseError } from "./meriyah";

try {
  parse("invalid code");
} catch (error) {
  if (isParseError(error)) {
    console.error(error.description);
  } else {
    throw error;
  }
}
```

## Example usage

```js
import { parse } from "./meriyah";

parse("({x: [y] = 0} = 1)");
```

This will return when serialized in json:

```js
{
    type: "Program",
    sourceType: "script",
    body: [
        {
            type: "ExpressionStatement",
            expression: {
                type: "AssignmentExpression",
                left: {
                    type: "ObjectPattern",
                    properties: [
                        {
                            type: "Property",
                            key: {
                                type: "Identifier",
                                name: "x"
                            },
                            value: {
                                type: "AssignmentPattern",
                                left: {
                                    type: "ArrayPattern",
                                    elements: [
                                        {
                                            "type": "Identifier",
                                            "name": "y"
                                        }
                                    ]
                                },
                                right: {
                                    type: "Literal",
                                    value: 0
                                }
                            },
                            kind: "init",
                            computed: false,
                            method: false,
                            shorthand: false
                        }
                    ]
                },
                operator: "=",
                right: {
                    type: "Literal",
                    value: 1
                }
            }
        }
    ]
}
```

## Development

For contributors, please read [DEVELOPMENT.md](./DEVELOPMENT.md) file.

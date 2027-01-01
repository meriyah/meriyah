import {
  AssignmentTargetKind,
  DestructuringKind,
  Flags,
  type Location,
} from "../common.ts";
import { Errors, ParseError } from "../errors.ts";
import type * as ESTree from "../estree.ts";
import { Features } from "../features.ts";
import { convertTokenType } from "../lexer/index.ts";
import {
  type InternalOptions,
  type NormalizedOptions,
  normalizeOptions,
  type OnComment,
  type OnToken,
} from "../options.ts";
import { descKeywordTable, KeywordDescTable, Token } from "../token.ts";
import { PrivateScope } from "./private-scope.ts";
import { Scope, type ScopeKind } from "./scope.ts";

export class Parser {
  private lastOnToken: [string, number, number, ESTree.SourceLocation] | null =
    null;

  options: NormalizedOptions;

  token = Token.EOF;
  /**
   * The mutable parser flags, in case any flags need passed by reference.
   */
  flags = Flags.None;

  /**
   * Optional syntax features
   */
  features = Features.None;

  /**
   * The current index
   */
  index = 0;

  /**
   * Beginning of current line
   */
  line = 1;

  /**
   * Beginning of current column
   */
  column = 0;

  /**
   * Start position of whitespace/comment before current token
   */
  startIndex = 0;

  /**
   * The end of the source code
   */
  end = 0;

  /**
   * Start position of text of current token
   */
  tokenIndex = 0;

  /**
   * Start position of the column before newline
   */
  startColumn = 0;

  /**
   * Position in the input code of the first character after the last newline
   */
  tokenColumn = 0;

  /**
   * The number of newlines
   */
  tokenLine = 1;

  /**
   * Start position of text of current token
   */
  startLine = 1;

  /**
   * Holds the scanned token value
   */
  tokenValue: any = "";

  /**
   * Holds the raw text that have been scanned by the lexer
   */
  tokenRaw = "";

  /**
   * Holds the error for an invalid escape sequence in the scanned template token.
   * Only an untagged template reports it, and the lexer cannot know if a template is tagged.
   */
  templateEscapeError: ParseError | undefined = undefined;

  /**
   * Holds the regExp info text that have been collected by the lexer
   */
  tokenRegExp: void | {
    pattern: string;
    flags: string;
  } = void 0;

  /**
   * The code point at the current index
   */
  currentChar = 0;

  /**
   *  https://tc39.es/ecma262/#sec-module-semantics-static-semantics-exportednames
   */
  exportedNames = new Set<string>();

  /**
   * https://tc39.es/ecma262/#sec-exports-static-semantics-exportedbindings
   */

  exportedBindings = new Map<string, [start: Location, end: Location]>();

  /**
   * Assignable state
   */
  assignable = AssignmentTargetKind.None;

  /**
   * Destructuring state
   */
  destructible = DestructuringKind.None;

  /**
   * Source range of the first strict-mode reserved word seen in a parameter
   * list while strict mode was not yet known (e.g. a future-reserved parameter
   * name). Used to report a later `"use strict"` directive error at the
   * offending parameter instead of the current token. Reset per parameter list.
   */
  strictReservedRange: [Location, Location] | null = null;

  /**
   * Range of the first element of an array or object literal that can't be an
   * assignment target, innermost first. Used to report `[a, b + c] = d` at `b + c`.
   */
  invalidTargetRange: [Location, Location] | null = null;

  /**
   * Range of the shorthand property initializer in an array or object literal that is
   * only valid in a pattern, the first one in source order that still makes the literal
   * need to be a pattern. Used to report `for ({a = 1}.x of y)` at `a = 1`.
   */
  shorthandInitRange: [Location, Location] | null = null;

  /**
   * Index of the token that directly follows a `yield` expression without an
   * operand or an unparenthesized arrow function, or of the `.`, `?.`, `[`, `(`
   * or template that directly follows a postfix `++` or `--`, or `-1`.
   * That token can not extend the expression before it: after a line break it
   * can only start a new statement through ASI. The member
   * and binary parsers stop when the current token starts at this index. It is
   * never reset: token indexes never repeat, so a stale value can not match.
   */
  noContinuationAt = -1;

  /**
   * Location of the first 'await' keyword seen. Used to report deferred errors in async arrow parameters.
   */
  firstAwaitLocation: { start: Location; end: Location } | null = null;

  /**
   * Location of the first 'yield' keyword seen. Used to report deferred errors in arrow parameters.
   */
  firstYieldLocation: { start: Location; end: Location } | null = null;

  /**
   * Holds leading decorators before "export" or "class" keywords
   */
  leadingDecorators: {
    start?: Location;
    decorators: ESTree.Decorator[];
  } = { decorators: [] };

  constructor(
    /**
     * The source code to be parsed
     */
    public readonly source: string,
    rawOptions: InternalOptions = {},
  ) {
    this.end = source.length;
    this.currentChar = source.charCodeAt(0);
    this.options = normalizeOptions(rawOptions);
    this.features = this.options.features;

    // Accepts either a callback function to be invoked or an array to collect comments (as the node is constructed)
    if (Array.isArray(this.options.onComment)) {
      this.options.onComment = pushComment(
        this.options.onComment,
        this.options,
      );
    }

    // Accepts either a callback function to be invoked or an array to collect tokens
    if (Array.isArray(this.options.onToken)) {
      this.options.onToken = pushToken(this.options.onToken, this.options);
    }
  }

  /**
   * Get the current token in the stream to consume
   * This function exists as workaround for TS issue
   * https://github.com/microsoft/TypeScript/issues/9998
   */
  getToken() {
    return this.token;
  }

  /**
   * Set the current token in the stream to consume
   * This function exists as workaround for TS issue
   * https://github.com/microsoft/TypeScript/issues/9998
   */
  setToken(value: Token, replaceLast = false) {
    this.token = value;

    const { onToken } = this.options;

    if (onToken) {
      if (value !== Token.EOF) {
        const loc = {
          start: {
            line: this.tokenLine,
            column: this.tokenColumn,
          },
          end: {
            line: this.line,
            column: this.column,
          },
        };

        if (!replaceLast && this.lastOnToken) {
          onToken(...this.lastOnToken);
        }
        // Escaped words have tokens of their own, report them like the same words without escapes
        const token =
          value & Token.IsEscaped
            ? (descKeywordTable.get(this.tokenValue) ?? Token.Identifier)
            : value;
        this.lastOnToken = [
          convertTokenType(token),
          this.tokenIndex,
          this.index,
          loc,
        ];
      } else {
        if (this.lastOnToken) {
          onToken(...this.lastOnToken);
          this.lastOnToken = null;
        }
      }
    }
    return value;
  }

  get tokenStart(): Location {
    return {
      index: this.tokenIndex,
      line: this.tokenLine,
      column: this.tokenColumn,
    };
  }

  get startPosition(): Location {
    return {
      index: this.startIndex,
      line: this.startLine,
      column: this.startColumn,
    };
  }

  get currentLocation(): Location {
    return { index: this.index, line: this.line, column: this.column };
  }

  finishNode<T extends ESTree.Node>(
    node: T,
    start: Location,
    end: Location | void,
  ): T {
    const { ranges } = this.options;
    if (ranges) {
      const endIndex = end ? end.index : this.startIndex;
      if (ranges.start) node.start = start.index;
      if (ranges.end) node.end = endIndex;
      if (ranges.range) node.range = [start.index, endIndex];
    }

    if (this.options.loc) {
      node.loc = {
        start: {
          line: start.line,
          column: start.column,
        },
        end: end
          ? { line: end.line, column: end.column }
          : { line: this.startLine, column: this.startColumn },
      };

      if (this.options.source) {
        node.loc.source = this.options.source;
      }
    }

    return node;
  }

  /**
   * Appends a name to the `ExportedBindings` of the `ExportsList`,
   *
   * @see [Link](https://tc39.es/ecma262/$sec-exports-static-semantics-exportedbindings)
   *
   * @param name Exported binding name
   * @param start Start of the name, for the error if it is not declared
   * @param end End of the name
   */
  addBindingToExports(name: string, start: Location, end: Location): void {
    if (!this.exportedBindings.has(name)) {
      this.exportedBindings.set(name, [start, end]);
    }
  }

  /**
   * Appends a name to the `ExportedNames` of the `ExportsList`, and checks
   * for duplicates
   *
   * @see [Link](https://tc39.github.io/ecma262/$sec-exports-static-semantics-exportednames)
   *
   * @param name Exported name
   * @param start Start of the name
   * @param end End of the name
   */
  declareUnboundVariable(name: string, start: Location, end: Location): void {
    const { exportedNames } = this;

    if (exportedNames.has(name)) {
      throw new ParseError(start, end, Errors.DuplicateExportBinding, name);
    }

    exportedNames.add(name);
  }

  /**
   * Throws an error
   *
   * @export
   * @param {Errors} type
   * @param {...string[]} params
   * @returns {never}
   */
  report(type: Errors, ...params: string[]): never {
    throw new ParseError(
      this.tokenStart,
      this.currentLocation,
      type,
      ...params,
    );
  }

  reportUnexpectedToken(): never {
    const token = this.getToken();
    const description = KeywordDescTable[token & Token.Type];

    throw new ParseError(
      this.tokenStart,
      this.currentLocation,
      Errors.UnexpectedToken,
      description,
    );
  }

  createScopeIfLexical(type?: ScopeKind, parent?: Scope) {
    if (this.options.lexical) {
      return this.createScope(type, parent);
    }

    return undefined;
  }

  createScope(type?: ScopeKind, parent?: Scope) {
    return new Scope(this, type, parent);
  }

  createPrivateScopeIfLexical(parent?: PrivateScope) {
    if (this.options.lexical) {
      return new PrivateScope(this, parent);
    }

    return undefined;
  }

  cloneIdentifier(original: ESTree.Identifier): ESTree.Identifier {
    return this.cloneLocationInformation({ ...original }, original);
  }

  cloneStringLiteral(original: ESTree.StringLiteral): ESTree.StringLiteral {
    return this.cloneLocationInformation({ ...original }, original);
  }

  // Runs for every shorthand property, where `structuredClone()` is too slow
  private cloneLocationInformation<T extends ESTree.Node>(
    node: T,
    original: T,
  ) {
    const { ranges } = this.options;
    if (ranges) {
      if (ranges.start) node.start = original.start;
      if (ranges.end) node.end = original.end;
      if (ranges.range) node.range = [...original.range!];
    }

    if (this.options.loc) {
      node.loc = {
        ...original.loc,
        start: { ...original.loc!.start },
        end: { ...original.loc!.end },
      };
    }

    return node;
  }
}

function pushComment(
  comments: ESTree.Comment[],
  options: NormalizedOptions,
): OnComment {
  return function (
    type: ESTree.CommentType,
    value: string,
    start: number,
    end: number,
    loc: ESTree.SourceLocation,
  ) {
    const comment: ESTree.Comment = {
      type,
      value,
    };

    const { ranges } = options;
    if (ranges) {
      if (ranges.start) comment.start = start;
      if (ranges.end) comment.end = end;
      if (ranges.range) comment.range = [start, end];
    }
    if (options.loc) {
      comment.loc = loc;
      if (options.source) comment.loc.source = options.source;
    }
    comments.push(comment);
  };
}

function pushToken(tokens: Token[], options: NormalizedOptions): OnToken {
  return function (
    type: string,
    start: number,
    end: number,
    loc: ESTree.SourceLocation,
  ) {
    const token: any = {
      token: type,
    };

    const { ranges } = options;
    if (ranges) {
      if (ranges.start) token.start = start;
      if (ranges.end) token.end = end;
      if (ranges.range) token.range = [start, end];
    }

    if (options.loc) {
      token.loc = loc;
      if (options.source) token.loc.source = options.source;
    }
    tokens.push(token);
  };
}

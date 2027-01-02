import {
  AssignmentTargetKind,
  BindingKind,
  classifyIdentifier,
  consume,
  consumeOpt,
  Context,
  DestructuringKind,
  Flags,
  HoistedClassFlags,
  HoistedFunctionFlags,
  isEqualTagName,
  isPropertyWithPrivateFieldKey,
  isStrictReservedWord,
  isValidIdentifier,
  isValidLabel,
  isValidStrictMode,
  type Location,
  matchOrInsertSemicolon,
  optionalBit,
  Origin,
  PropertyKind,
  reinterpretToPattern,
  validateAndDeclareLabel,
  validateBindingIdentifier,
  validateFunctionName,
} from "./common.ts";
import { Errors, ParseError } from "./errors.ts";
import type * as ESTree from "./estree.ts";
import { Features } from "./features.ts";
import { isIdentifierPart } from "./lexer/charClassifier.ts";
import { rescanEscapedWord } from "./lexer/identifier.ts";
import { nextToken, skipHashBang } from "./lexer/index.ts";
import {
  nextJSXToken,
  rescanJSXIdentifier,
  scanJSXAttributeValue,
} from "./lexer/jsx.ts";
import { scanTemplateTail } from "./lexer/template.ts";
import { type InternalOptions } from "./options.ts";
import { Parser } from "./parser/parser.ts";
import { type PrivateScope } from "./parser/private-scope.ts";
import {
  createArrowHeadParsingScope,
  type Scope,
  ScopeKind,
} from "./parser/scope.ts";
import { descKeywordTable, KeywordDescTable, Token } from "./token.ts";

/**
 * Consumes a sequence of tokens and produces an syntax tree
 */
export function parseSource(
  source: string,
  rawOptions: InternalOptions = {},
  context: Context = Context.None,
): ESTree.Program {
  // Initialize parser state
  const parser = new Parser(source, rawOptions);

  try {
    return parseProgram(parser, context);
  } catch (error) {
    if (!isStackOverflowError(error)) throw error;

    // The parser recurses on nested input, so a deeply nested source can
    // exhaust the engine stack. Report it as a normal parse error instead of
    // letting the `RangeError` escape.
    const location = parser.currentLocation;
    throw new ParseError(location, location, Errors.StackOverflow);
  }
}

/**
 * Whether the error is a stack overflow thrown by the JavaScript engine
 */
function isStackOverflowError(error: unknown): error is RangeError {
  return error instanceof RangeError && /stack|recursion/i.test(error.message);
}

/**
 * Parses the entire program
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseProgram(parser: Parser, context: Context): ESTree.Program {
  if (parser.options.sourceType === "module")
    context |= Context.Module | Context.Strict;
  if (parser.options.sourceType === "commonjs")
    context |= Context.InReturnContext | Context.AllowNewTarget;
  if (parser.options.impliedStrict) context |= Context.Strict;

  // See: https://github.com/tc39/proposal-hashbang
  skipHashBang(parser);

  const scope = parser.createScopeIfLexical();

  let body: (ESTree.Statement | ESTree.ModuleDeclaration)[];

  // https://tc39.es/ecma262/#sec-scripts
  // https://tc39.es/ecma262/#sec-modules

  let sourceType: "module" | "script" = "script";

  try {
    if (context & Context.Module) {
      sourceType = "module";
      body = parseModuleItemList(parser, context | Context.InGlobal, scope);

      if (scope) {
        for (const [name, [start, end]] of parser.exportedBindings) {
          if (!scope.hasVariable(name))
            throw new ParseError(
              start,
              end,
              Errors.UndeclaredExportedBinding,
              name,
            );
        }
      }
    } else {
      body = parseStatementList(parser, context | Context.InGlobal, scope);
    }
  } catch (error) {
    // Deeply nested code can run out of stack, report it as a parse error like acorn does
    if (isStackOverflow(error)) parser.report(Errors.StackOverflow);
    throw error;
  }

  return parser.finishNode<ESTree.Program>(
    {
      type: "Program",
      sourceType,
      body,
    },
    { index: 0, line: 1, column: 0 },
    parser.currentLocation,
  );
}

function isStackOverflow(error: unknown): boolean {
  return (
    error instanceof Error &&
    !(error instanceof ParseError) &&
    (/\bstack\b.*\b(?:exceeded|overflow)\b/i.test(error.message) ||
      /\btoo much recursion\b/i.test(error.message))
  );
}

/**
 * Parses statement list items
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseStatementList(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
): ESTree.Statement[] {
  // StatementList ::
  //   (StatementListItem)* <end_token>

  nextToken(
    parser,
    context | Context.AllowRegExp | Context.AllowEscapedKeyword,
  );

  const statements: ESTree.Statement[] = [];

  while (parser.getToken() === Token.StringLiteral) {
    // "use strict" must be the exact literal without escape sequences or line continuation.
    const { index, tokenValue, tokenStart, tokenIndex } = parser;
    const token = parser.getToken();
    const expr = parseLiteral<ESTree.StringLiteral>(parser, context);
    if (isValidStrictMode(parser, index, tokenIndex, tokenValue)) {
      context |= Context.Strict;
      rescanEscapedWord(parser, context);

      if (parser.flags & Flags.Octal) {
        throw new ParseError(
          parser.tokenStart,
          parser.currentLocation,
          Errors.StrictOctalLiteral,
        );
      }

      if (parser.flags & Flags.EightAndNine) {
        throw new ParseError(
          parser.tokenStart,
          parser.currentLocation,
          Errors.StrictEightAndNine,
        );
      }
    }
    const statement = parseDirective(
      parser,
      context,
      undefined,
      expr,
      token,
      tokenStart,
    );
    statements.push(statement);
    // The directive prologue ends at the first statement that isn't just a string literal
    if (statement.expression !== expr) break;
  }

  while (parser.getToken() !== Token.EOF) {
    statements.push(
      parseStatementListItem(
        parser,
        context,
        scope,
        undefined,
        {},
        Origin.TopLevel,
      ) as ESTree.Statement,
    );
  }
  return statements;
}

/**
 * Parse module item list
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-ModuleItemList)
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseModuleItemList(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
): (ESTree.Statement | ESTree.ModuleDeclaration)[] {
  // ecma262/#prod-Module
  // Module :
  //    ModuleBody?
  //
  // ecma262/#prod-ModuleItemList
  // ModuleBody :
  //    ModuleItem*

  nextToken(parser, context | Context.AllowRegExp);

  const statements: (ESTree.Statement | ESTree.ModuleDeclaration)[] = [];

  while (parser.getToken() === Token.StringLiteral) {
    const { tokenStart } = parser;
    const token = parser.getToken();
    const expr = parseLiteral<ESTree.StringLiteral>(parser, context);
    const statement = parseDirective(
      parser,
      context,
      undefined,
      expr,
      token,
      tokenStart,
    );
    statements.push(statement);
    // The directive prologue ends at the first statement that isn't just a string literal
    if (statement.expression !== expr) break;
  }

  while (parser.getToken() !== Token.EOF) {
    statements.push(parseModuleItem(parser, context, scope));
  }
  return statements;
}

/**
 * Parse module item
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-ModuleItem)
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope Scope object
 */

function parseModuleItem(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
): ESTree.Statement | ESTree.ModuleDeclaration {
  if (parser.getToken() === Token.Decorator) {
    Object.assign(parser.leadingDecorators, {
      start: parser.tokenStart,
      decorators: parseDecorators(parser, context, undefined),
    });
  }

  // ecma262/#prod-ModuleItem
  // ModuleItem :
  //    ImportDeclaration
  //    ExportDeclaration
  //    StatementListItem

  let moduleItem;
  switch (parser.getToken()) {
    case Token.ExportKeyword:
      moduleItem = parseExportDeclaration(parser, context, scope);
      break;
    case Token.ImportKeyword:
      if (parser.leadingDecorators.decorators.length) {
        parser.report(Errors.InvalidLeadingDecorator);
      }
      moduleItem = parseImportDeclaration(parser, context, scope);
      break;
    default:
      moduleItem = parseStatementListItem(
        parser,
        context,
        scope,
        undefined,
        {},
        Origin.TopLevel,
      );
  }

  return moduleItem;
}

/**
 *  Parse statement list
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope Scope object
 */

function parseStatementListItem(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
  origin: Origin = Origin.BlockStatement,
): ESTree.Statement {
  // ECMA 262 10th Edition
  // StatementListItem[Yield, Return] :
  //   Statement[?Yield, ?Return]
  //   Declaration[?Yield]
  //
  // Declaration[Yield] :
  //   HoistableDeclaration[?Yield]
  //   ClassDeclaration[?Yield]
  //   LexicalDeclaration[In, ?Yield]
  //
  // HoistableDeclaration[Yield, Default] :
  //   FunctionDeclaration[?Yield, ?Default]
  //   GeneratorDeclaration[?Yield, ?Default]
  //
  // LexicalDeclaration[In, Yield] :
  //   LetOrConst BindingList[?In, ?Yield] ;
  const start = parser.tokenStart;

  if (
    parser.leadingDecorators.decorators.length &&
    parser.getToken() !== Token.ClassKeyword
  ) {
    parser.report(Errors.InvalidLeadingDecorator);
  }

  switch (parser.getToken()) {
    //   HoistableDeclaration[?Yield, ~Default]
    case Token.FunctionKeyword:
      return parseFunctionDeclaration(
        parser,
        context,
        scope,
        privateScope,
        1,
        HoistedFunctionFlags.None,
        0,
        start,
        origin,
      );

    case Token.Decorator: // @decorator
      if (!(parser.features & Features.Decorators)) {
        parser.report(Errors.UnexpectedToken, "@");
      }
    // fall through to parseClassDeclaration which handles decorators
    case Token.ClassKeyword: // ClassDeclaration[?Yield, ~Default]
      return parseClassDeclaration(
        parser,
        context,
        scope,
        privateScope,
        HoistedClassFlags.None,
      );
    // LexicalDeclaration[In, ?Yield]
    // LetOrConst BindingList[?In, ?Yield]
    case Token.ConstKeyword:
      return parseLexicalDeclaration(
        parser,
        context,
        scope,
        privateScope,
        BindingKind.Const,
      );
    case Token.LetKeyword:
      return parseLetIdentOrVarDeclarationStatement(
        parser,
        context,
        scope,
        privateScope,
        labels,
        origin,
      );
    case Token.UsingKeyword:
      return parseUsingDeclarationOrExpressionStatement(
        parser,
        context,
        scope,
        privateScope,
        labels,
        origin,
      );
    case Token.AwaitKeyword:
      if (
        (context & Context.InAwaitContext ||
          (context & Context.Module && context & Context.InGlobal)) &&
        nextTokenIsUsingOnSameLine(parser)
      ) {
        return parseAwaitUsingDeclarationOrExpressionStatement(
          parser,
          context,
          scope,
          privateScope,
          labels,
          origin,
        );
      }
      return parseStatement(
        parser,
        context,
        scope,
        privateScope,
        labels,
        1,
        origin,
      );
    // ExportDeclaration
    case Token.ExportKeyword:
      parser.report(Errors.InvalidImportExportSloppy, "export");
    // ImportDeclaration
    case Token.ImportKeyword:
      nextToken(parser, context);
      switch (parser.getToken()) {
        case Token.LeftParen:
          return parseImportCallDeclaration(
            parser,
            context,
            privateScope,
            start,
          );
        case Token.Period:
          return parseImportMetaDeclaration(
            parser,
            context,
            privateScope,
            start,
          );
        default:
          parser.report(Errors.InvalidImportExportSloppy, "import");
      }
    //   async [no LineTerminator here] AsyncArrowBindingIdentifier ...
    //   async [no LineTerminator here] ArrowFormalParameters ...
    case Token.AsyncKeyword:
      return parseAsyncArrowOrAsyncFunctionDeclaration(
        parser,
        context,
        scope,
        privateScope,
        labels,
        1,
        1,
        origin,
      );
    default:
      return parseStatement(
        parser,
        context,
        scope,
        privateScope,
        labels,
        1,
        origin,
      );
  }
}

/**
 * Parse statement
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope Scope object
 * @param privateScope Private scope object
 * @param labels Labels object
 * @param allowFuncDecl Allow / disallow func statement
 * @param origin Origin of the statement
 */

function parseStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
  allowFuncDecl: 0 | 1,
  origin: Origin = Origin.None,
): ESTree.Statement {
  // Statement ::
  //   Block
  //   VariableStatement
  //   EmptyStatement
  //   ExpressionStatement
  //   IfStatement
  //   IterationStatement
  //   ContinueStatement
  //   BreakStatement
  //   ReturnStatement
  //   WithStatement
  //   LabelledStatement
  //   SwitchStatement
  //   ThrowStatement
  //   TryStatement
  //   DebuggerStatement

  switch (parser.getToken()) {
    // VariableStatement[?Yield]
    case Token.VarKeyword:
      return parseVariableStatement(parser, context, scope, privateScope);
    // [+Return] ReturnStatement[?Yield]
    case Token.ReturnKeyword:
      return parseReturnStatement(parser, context, privateScope);
    case Token.IfKeyword:
      return parseIfStatement(parser, context, scope, privateScope, labels);
    case Token.ForKeyword:
      return parseForStatement(parser, context, scope, privateScope, labels);
    // BreakableStatement[Yield, Return]:
    //   IterationStatement[?Yield, ?Return]
    //   SwitchStatement[?Yield, ?Return]
    case Token.DoKeyword:
      return parseDoWhileStatement(
        parser,
        context,
        scope,
        privateScope,
        labels,
      );
    case Token.WhileKeyword:
      return parseWhileStatement(parser, context, scope, privateScope, labels);
    case Token.SwitchKeyword:
      return parseSwitchStatement(parser, context, scope, privateScope, labels);
    case Token.Semicolon:
      // EmptyStatement
      return parseEmptyStatement(parser, context);
    // BlockStatement[?Yield, ?Return]
    case Token.LeftBrace:
      return parseBlock(
        parser,
        context,
        scope?.createChildScope(),
        privateScope,
        labels,
        parser.tokenStart,
      ) as ESTree.Statement;

    // ThrowStatement[?Yield]
    case Token.ThrowKeyword:
      return parseThrowStatement(parser, context, privateScope);
    case Token.BreakKeyword:
      // BreakStatement[?Yield]
      return parseBreakStatement(parser, context, labels);
    // ContinueStatement[?Yield]
    case Token.ContinueKeyword:
      return parseContinueStatement(parser, context, labels);
    // TryStatement[?Yield, ?Return]
    case Token.TryKeyword:
      return parseTryStatement(parser, context, scope, privateScope, labels);
    // WithStatement[?Yield, ?Return]
    case Token.WithKeyword:
      return parseWithStatement(parser, context, scope, privateScope, labels);
    case Token.DebuggerKeyword:
      // DebuggerStatement
      return parseDebuggerStatement(parser, context);
    case Token.AsyncKeyword:
      return parseAsyncArrowOrAsyncFunctionDeclaration(
        parser,
        context,
        scope,
        privateScope,
        labels,
        0,
        allowFuncDecl,
        origin,
      );
    // Miscellaneous error cases arguably better caught here than elsewhere
    case Token.CatchKeyword:
      parser.report(Errors.CatchWithoutTry);
    case Token.FinallyKeyword:
      parser.report(Errors.FinallyWithoutTry);
    case Token.FunctionKeyword:
      // FunctionDeclaration & ClassDeclaration is forbidden by lookahead
      // restriction in an arbitrary statement position.
      parser.report(
        context & Context.Strict
          ? Errors.StrictFunction
          : !parser.options.webcompat
            ? Errors.WebCompatFunction
            : Errors.SloppyFunction,
      );
    case Token.Decorator:
      if (!(parser.features & Features.Decorators)) {
        parser.report(Errors.UnexpectedToken, "@");
      }
    // fall through, a decorator starts a class declaration
    case Token.ClassKeyword:
      parser.report(Errors.ClassForbiddenAsStatement);

    default:
      return parseExpressionOrLabelledStatement(
        parser,
        context,
        scope,
        privateScope,
        labels,
        allowFuncDecl,
        origin,
      );
  }
}

/**
 * Parses either expression or labeled statement
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope Scope object
 * @param privateScope Private scope object
 * @param labels Labels object
 * @param allowFuncDecl Allow / disallow func statement
 * @param origin Origin of the statement
 */

function parseExpressionOrLabelledStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
  allowFuncDecl: 0 | 1,
  origin: Origin,
): ESTree.ExpressionStatement | ESTree.LabeledStatement {
  // ExpressionStatement | LabelledStatement ::
  //   Expression ';'
  //   Identifier ':' Statement
  //
  // ExpressionStatement[Yield] :
  //   [lookahead not in {{, function, class, let [}] Expression[In, ?Yield] ;

  const { tokenValue, tokenStart, currentLocation } = parser;
  const token = parser.getToken();

  let expr: ESTree.Expression;

  switch (token) {
    case Token.LetKeyword:
      expr = parseIdentifier(parser, context);
      if (context & Context.Strict)
        parser.report(Errors.UnexpectedLetStrictReserved);

      // "let" followed by either "[", "{" or an identifier means a lexical
      // declaration, which should not appear here.
      // However, ASI may insert a line break before an identifier or a brace.
      if (parser.getToken() === Token.LeftBracket)
        parser.report(Errors.RestrictedLetProduction);

      // `if (1) let = 1`: `let` is a plain identifier here
      parser.assignable = AssignmentTargetKind.Simple;

      // `if (1) let => 1`: `let` is the parameter of an arrow function
      if (parser.getToken() === Token.Arrow) {
        // `let => { 'use strict' }`: `let` is reserved in strict mode code
        parser.flags |= Flags.HasStrictReserved;
        parser.strictReservedRange ??= [tokenStart, currentLocation];
        expr = parseArrowFromIdentifier(
          parser,
          context,
          privateScope,
          tokenValue,
          expr,
          0,
          1,
          0,
          tokenStart,
        );
      }

      break;

    default:
      expr = parsePrimaryExpression(
        parser,
        context,
        privateScope,
        BindingKind.Empty,
        0,
        1,
        0,
        1,
        parser.tokenStart,
        Origin.Statement,
        1,
      );
  }

  return finishExpressionOrLabelledStatement(
    parser,
    context,
    scope,
    privateScope,
    labels,
    allowFuncDecl,
    expr,
    token,
    tokenValue,
    tokenStart,
    origin,
  );
}

function finishExpressionOrLabelledStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
  allowFuncDecl: 0 | 1,
  initialExpression: ESTree.Expression,
  token: Token,
  tokenValue: string,
  tokenStart: Location,
  origin: Origin,
): ESTree.ExpressionStatement | ESTree.LabeledStatement {
  if (
    token & Token.IsIdentifier &&
    // only an identifier can be a label: `a => b : c` starts with one, but is an arrow function
    initialExpression.type === "Identifier" &&
    parser.getToken() === Token.Colon
  ) {
    return parseLabelledStatement(
      parser,
      context,
      scope,
      privateScope,
      labels,
      tokenValue,
      initialExpression,
      token,
      allowFuncDecl,
      tokenStart,
      origin,
    );
  }

  let expression = parseMemberOrUpdateExpression(
    parser,
    context,
    privateScope,
    initialExpression,
    0,
    0,
    tokenStart,
  );

  expression = parseAssignmentExpression(
    parser,
    context,
    privateScope,
    0,
    0,
    tokenStart,
    expression as ESTree.Expression,
  );

  if (parser.getToken() === Token.Comma) {
    expression = parseSequenceExpression(
      parser,
      context,
      privateScope,
      0,
      tokenStart,
      expression,
    );
  }

  return parseExpressionStatement(parser, context, expression, tokenStart);
}

/**
 * Parses block statement
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-BlockStatement)
 * @see [Link](https://tc39.github.io/ecma262/#prod-Block)
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope  Scope object
 * @param labels Labels object
 * @param type BlockStatement or StaticBlock
 */
function parseBlock<
  T extends ESTree.BlockStatement | ESTree.StaticBlock = ESTree.BlockStatement,
>(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
  start: Location = parser.tokenStart,
  type: T["type"] = "BlockStatement",
): T {
  // Block ::
  //   '{' StatementList '}'

  const body: ESTree.Statement[] = [];

  consume(parser, context | Context.AllowRegExp, Token.LeftBrace);
  while (parser.getToken() !== Token.RightBrace) {
    body.push(
      parseStatementListItem(parser, context, scope, privateScope, {
        parent: labels,
      }) as any,
    );
  }

  consume(parser, context | Context.AllowRegExp, Token.RightBrace);

  return parser.finishNode(
    {
      type,
      body,
    } as T,
    start,
  );
}

/**
 * Parses return statement
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-ReturnStatement)
 *
 * @param parser Parser object
 * @param context Context masks
 */
function parseReturnStatement(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
): ESTree.ReturnStatement {
  // ReturnStatement ::
  //   'return' [no line terminator] Expression? ';'

  if ((context & Context.InReturnContext) === 0)
    parser.report(Errors.IllegalReturn);

  const start = parser.tokenStart;
  nextToken(parser, context | Context.AllowRegExp);

  const argument =
    parser.flags & Flags.NewLine || parser.getToken() & Token.IsAutoSemicolon
      ? null
      : parseExpressions(
          parser,
          context,
          privateScope,
          0,
          1,
          parser.tokenStart,
        );

  matchOrInsertSemicolon(parser, context | Context.AllowRegExp);

  return parser.finishNode<ESTree.ReturnStatement>(
    {
      type: "ReturnStatement",
      argument,
    },
    start,
  );
}

/**
 * Parses an expression statement
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-ExpressionStatement)
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param expression AST node
 * @param start
 */
function parseExpressionStatement(
  parser: Parser,
  context: Context,
  expression: ESTree.Expression,
  start: Location,
): ESTree.ExpressionStatement {
  matchOrInsertSemicolon(parser, context | Context.AllowRegExp);
  return parser.finishNode<ESTree.ExpressionStatement>(
    {
      type: "ExpressionStatement",
      expression,
    },
    start,
  );
}

/**
 * Parses either expression or labeled statement
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope Scope object
 * @param privateScope Private scope object
 * @param labels Labels object
 * @param value Value
 * @param expr ESTree AST node
 * @param token Token to validate
 * @param allowFuncDecl Allow / disallow func statement
 * @param start
 * @param origin Origin of the statement
 */
function parseLabelledStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
  value: string,
  expr: ESTree.Identifier | ESTree.Expression,
  token: Token,
  allowFuncDecl: 0 | 1,
  start: Location,
  origin: Origin,
): ESTree.LabeledStatement {
  // LabelledStatement ::
  //   Expression ';'
  //   Identifier ':' Statement

  validateBindingIdentifier(parser, context, BindingKind.None, token, 1);
  validateAndDeclareLabel(parser, labels, value);

  nextToken(parser, context | Context.AllowRegExp); // skip: ':'

  const body =
    allowFuncDecl &&
    (context & Context.Strict) === 0 &&
    parser.options.webcompat &&
    // In sloppy mode, Annex B.3.2 allows labelled function declarations.
    // Otherwise it's a parse error.
    parser.getToken() === Token.FunctionKeyword
      ? parseFunctionDeclaration(
          parser,
          context,
          scope,
          privateScope,
          0,
          HoistedFunctionFlags.None,
          0,
          parser.tokenStart,
          origin,
        )
      : parseStatement(
          parser,
          context,
          scope,
          privateScope,
          labels,
          allowFuncDecl,
          origin,
        );

  return parser.finishNode<ESTree.LabeledStatement>(
    {
      type: "LabeledStatement",
      label: expr as ESTree.Identifier,
      body,
    },
    start,
  );
}

/**
 * Parses either async ident, async function or async arrow in
 * statement position
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope Scope object
 * @param privateScope Private scope object
 * @param labels
 * @param allowAsyncFuncDecl Allow / disallow async func statement
 * @param allowFuncDecl Allow / disallow func statement after an `async:` label
 * @param origin Origin of the statement
 */

function parseAsyncArrowOrAsyncFunctionDeclaration(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
  allowAsyncFuncDecl: 0 | 1,
  allowFuncDecl: 0 | 1,
  origin: Origin,
):
  | ESTree.ExpressionStatement
  | ESTree.LabeledStatement
  | ESTree.FunctionDeclaration {
  // AsyncArrowFunction[In, Yield, Await]:
  //    async[no LineTerminator here]AsyncArrowBindingIdentifier[?Yield][no LineTerminator here]=>AsyncConciseBody[?In]
  //    CoverCallExpressionAndAsyncArrowHead[?Yield, ?Await][no LineTerminator here]=>AsyncConciseBody[?In]
  //
  // AsyncArrowBindingIdentifier[Yield]:
  //    BindingIdentifier[?Yield, +Await]
  //
  // CoverCallExpressionAndAsyncArrowHead[Yield, Await]:
  //    MemberExpression[?Yield, ?Await]Arguments[?Yield, ?Await]
  //
  // AsyncFunctionDeclaration[Yield, Await, Default]:
  //    async[no LineTerminator here]functionBindingIdentifier[?Yield, ?Await](FormalParameters[~Yield, +Await]){AsyncFunctionBody}
  //    [+Default]async[no LineTerminator here]function(FormalParameters[~Yield, +Await]){AsyncFunctionBody}
  //
  // AsyncFunctionBody:
  //    FunctionBody[~Yield, +Await]

  const { tokenValue, tokenStart: start } = parser;
  const token = parser.getToken();

  let expr: ESTree.Expression = parseIdentifier(parser, context);

  if (parser.getToken() === Token.Colon) {
    return parseLabelledStatement(
      parser,
      context,
      scope,
      privateScope,
      labels,
      tokenValue,
      expr,
      token,
      allowFuncDecl,
      start,
      origin,
    );
  }

  const asyncNewLine = parser.flags & Flags.NewLine;

  if (!asyncNewLine) {
    // async function ...
    if (parser.getToken() === Token.FunctionKeyword) {
      if (!allowAsyncFuncDecl)
        parser.report(Errors.AsyncFunctionInSingleStatementContext);

      return parseFunctionDeclaration(
        parser,
        context,
        scope,
        privateScope,
        1,
        HoistedFunctionFlags.None,
        1,
        start,
        origin,
      );
    }

    // async Identifier => ...
    if (isValidIdentifier(context, parser.getToken())) {
      /** ArrowFunction[In, Yield, Await]:
       *    ArrowParameters[?Yield, ?Await][no LineTerminator here]=>ConciseBody[?In]
       */
      expr = parseAsyncArrowAfterIdent(
        parser,
        context,
        privateScope,
        /* assignable */ 1,
        start,
      );
      if (parser.getToken() === Token.Comma)
        expr = parseSequenceExpression(
          parser,
          context,
          privateScope,
          0,
          start,
          expr,
        );

      /**
       * ExpressionStatement[Yield, Await]:
       *   [lookahead ∉ { {, function, async [no LineTerminator here] function, class, let [ }]Expression[+In, ?Yield, ?Await]
       */
      return parseExpressionStatement(parser, context, expr, start);
    }
  }

  /** ArrowFunction[In, Yield, Await]:
   *    ArrowParameters[?Yield, ?Await][no LineTerminator here]=>ConciseBody[?In]
   */
  if (parser.getToken() === Token.LeftParen) {
    expr = parseAsyncArrowOrCallExpression(
      parser,
      context,
      privateScope,
      expr,
      1,
      BindingKind.ArgumentList,
      asyncNewLine,
      start,
    );
  } else {
    if (parser.getToken() === Token.Arrow) {
      classifyIdentifier(parser, context, token);
      expr = parseArrowFromIdentifier(
        parser,
        context,
        privateScope,
        parser.tokenValue,
        expr,
        0,
        1,
        0,
        start,
      );
    } else {
      parser.assignable = AssignmentTargetKind.Simple;
    }
  }

  /** MemberExpression :
   *   1. PrimaryExpression
   *   2. MemberExpression [ AssignmentExpression ]
   *   3. MemberExpression . IdentifierName
   *   4. MemberExpression TemplateLiteral
   *
   * CallExpression :
   *   1. MemberExpression Arguments
   *   2. CallExpression ImportCall
   *   3. CallExpression Arguments
   *   4. CallExpression [ AssignmentExpression ]
   *   5. CallExpression . IdentifierName
   *   6. CallExpression TemplateLiteral
   *
   *  UpdateExpression ::
   *   ('++' | '--')? LeftHandSideExpression
   */

  expr = parseMemberOrUpdateExpression(
    parser,
    context,
    privateScope,
    expr,
    0,
    0,
    start,
  );

  /** AssignmentExpression :
   *
   *   1. ConditionalExpression
   *   2. LeftHandSideExpression = AssignmentExpression
   *
   */
  expr = parseAssignmentExpression(
    parser,
    context,
    privateScope,
    0,
    0,
    start,
    expr as ESTree.Expression,
  );

  parser.assignable = AssignmentTargetKind.Simple;

  /** Sequence expression
   *
   * Note: The comma operator leads to a sequence expression which is not equivalent
   * to the ES Expression, but it's part of the ESTree specs:
   *
   * https://github.com/estree/estree/blob/master/es5.md#sequenceexpression
   *
   */
  if (parser.getToken() === Token.Comma) {
    expr = parseSequenceExpression(
      parser,
      context,
      privateScope,
      0,
      start,
      expr,
    );
  }

  /**
   * ExpressionStatement[Yield, Await]:
   *   [lookahead ∉ { {, function, async [no LineTerminator here] function, class, let [ }]Expression[+In, ?Yield, ?Await]
   */
  return parseExpressionStatement(parser, context, expr, start);
}

/**
 * Parse directive node
 *
 * @see [Link](https://tc39.github.io/ecma262/#sec-directive-prologues-and-the-use-strict-directive)
 *
 * @param parser Parser object
 * @param context Context masks
 * @param privateScope Private scope object
 * @param expression AST expression node
 * @param token
 * @param start Start pos of node
 */

function parseDirective(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  expression: ESTree.SequenceExpression | ESTree.Expression,
  token: Token,
  start: Location,
): ESTree.ExpressionStatement {
  const endIndex = parser.startIndex;

  if (token !== Token.Semicolon) {
    parser.assignable = AssignmentTargetKind.Invalid;

    expression = parseMemberOrUpdateExpression(
      parser,
      context,
      privateScope,
      expression,
      0,
      0,
      start,
    );

    if (parser.getToken() !== Token.Semicolon) {
      expression = parseAssignmentExpression(
        parser,
        context,
        privateScope,
        0,
        0,
        start,
        expression,
      );

      if (parser.getToken() === Token.Comma) {
        expression = parseSequenceExpression(
          parser,
          context,
          privateScope,
          0,
          start,
          expression,
        );
      }
    }

    matchOrInsertSemicolon(parser, context | Context.AllowRegExp);
  }

  const node: ESTree.ExpressionStatement = {
    type: "ExpressionStatement",
    expression,
  };

  if (expression.type === "Literal" && typeof expression.value === "string") {
    node.directive = parser.source.slice(start.index + 1, endIndex - 1);
  }

  return parser.finishNode(node, start);
}

/**
 * Parses empty statement
 *
 * @param parser  Parser object
 * @param context Context masks
 */

function parseEmptyStatement(
  parser: Parser,
  context: Context,
): ESTree.EmptyStatement {
  const start = parser.tokenStart;
  nextToken(parser, context | Context.AllowRegExp);
  return parser.finishNode<ESTree.EmptyStatement>(
    {
      type: "EmptyStatement",
    },
    start,
  );
}

/**
 * Parses throw statement
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-ThrowStatement)
 *
 * @param parser  Parser object
 * @param context Context masks

 */
function parseThrowStatement(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
): ESTree.ThrowStatement {
  const start = parser.tokenStart;

  // ThrowStatement ::
  //   'throw' Expression ';'
  nextToken(parser, context | Context.AllowRegExp);
  if (parser.flags & Flags.NewLine) parser.report(Errors.NewlineAfterThrow);
  const argument: ESTree.Expression = parseExpressions(
    parser,
    context,
    privateScope,
    0,
    1,
    parser.tokenStart,
  );
  matchOrInsertSemicolon(parser, context | Context.AllowRegExp);
  return parser.finishNode<ESTree.ThrowStatement>(
    {
      type: "ThrowStatement",
      argument,
    },
    start,
  );
}

/**
 * Parses an if statement with an optional else block
 *
 * @see [Link](https://tc39.github.io/ecma262/#sec-if-statement)
 *
 * @param parser Parser object
 * @param context Context masks
 * @param scope Scope instance
 */
function parseIfStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
): ESTree.IfStatement {
  const start = parser.tokenStart;

  // IfStatement ::
  //   'if' '(' Expression ')' Statement ('else' Statement)?
  nextToken(parser, context);
  consume(parser, context | Context.AllowRegExp, Token.LeftParen);
  parser.assignable = AssignmentTargetKind.Simple;
  const test = parseExpressions(
    parser,
    context,
    privateScope,
    0,
    1,
    parser.tokenStart,
  );
  consume(parser, context | Context.AllowRegExp, Token.RightParen);
  const consequent = parseConsequentOrAlternative(
    parser,
    context,
    scope,
    privateScope,
    labels,
  );
  let alternate: ESTree.Statement | null = null;
  if (parser.getToken() === Token.ElseKeyword) {
    nextToken(parser, context | Context.AllowRegExp);
    alternate = parseConsequentOrAlternative(
      parser,
      context,
      scope,
      privateScope,
      labels,
    );
  }

  return parser.finishNode<ESTree.IfStatement>(
    {
      type: "IfStatement",
      test,
      consequent,
      alternate,
    },
    start,
  );
}

/**
 * Parse either consequent or alternate.
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseConsequentOrAlternative(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
): ESTree.Statement | ESTree.FunctionDeclaration {
  const { tokenStart } = parser;

  return context & Context.Strict ||
    // Disallow if web compatibility is off
    !parser.options.webcompat ||
    parser.getToken() !== Token.FunctionKeyword
    ? parseStatement(
        parser,
        context,
        scope,
        privateScope,
        { parent: labels },
        0,
      )
    : parseFunctionDeclaration(
        parser,
        context,
        scope?.createChildScope(),
        privateScope,
        0,
        HoistedFunctionFlags.None,
        0,
        tokenStart,
      );
}

/**
 * Parses switch statement
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-SwitchStatement)
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseSwitchStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
): ESTree.SwitchStatement {
  // SwitchStatement ::
  //   'switch' '(' Expression ')' '{' CaseClause* '}'
  // CaseClause ::
  //   'case' Expression ':' StatementList
  //   'default' ':' StatementList

  const start = parser.tokenStart;

  nextToken(parser, context);
  consume(parser, context | Context.AllowRegExp, Token.LeftParen);
  const discriminant = parseExpressions(
    parser,
    context,
    privateScope,
    0,
    1,
    parser.tokenStart,
  );
  consume(parser, context, Token.RightParen);
  consume(parser, context, Token.LeftBrace);
  const cases: ESTree.SwitchCase[] = [];
  let seenDefault: 0 | 1 = 0;
  scope = scope?.createChildScope(ScopeKind.SwitchStatement);
  while (parser.getToken() !== Token.RightBrace) {
    const { tokenStart } = parser;
    let test: ESTree.Expression | null = null;
    const consequent: ESTree.Statement[] = [];
    if (consumeOpt(parser, context | Context.AllowRegExp, Token.CaseKeyword)) {
      test = parseExpressions(
        parser,
        context,
        privateScope,
        0,
        1,
        parser.tokenStart,
      );
    } else {
      if (seenDefault) parser.report(Errors.MultipleDefaultsInSwitch);
      consume(parser, context | Context.AllowRegExp, Token.DefaultKeyword);
      seenDefault = 1;
    }
    consume(parser, context | Context.AllowRegExp, Token.Colon);
    while (
      parser.getToken() !== Token.CaseKeyword &&
      parser.getToken() !== Token.RightBrace &&
      parser.getToken() !== Token.DefaultKeyword
    ) {
      const statementStart = parser.tokenStart;
      const statement = parseStatementListItem(
        parser,
        context | Context.InSwitch,
        scope,
        privateScope,
        {
          parent: labels,
        },
      );

      // A `using` declaration can't be directly in the statements of a case or default clause
      if (
        statement.type === "VariableDeclaration" &&
        (statement.kind === "using" || statement.kind === "await using")
      ) {
        throw new ParseError(
          statementStart,
          parser.startPosition,
          Errors.UnexpectedToken,
          statement.kind,
        );
      }

      consequent.push(statement as ESTree.Statement);
    }

    cases.push(
      parser.finishNode<ESTree.SwitchCase>(
        {
          type: "SwitchCase",
          test,
          consequent,
        },
        tokenStart,
      ),
    );
  }

  consume(parser, context | Context.AllowRegExp, Token.RightBrace);
  return parser.finishNode<ESTree.SwitchStatement>(
    {
      type: "SwitchStatement",
      discriminant,
      cases,
    },
    start,
  );
}

/**
 * Parses while statement
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-grammar-notation-WhileStatement)
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseWhileStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
): ESTree.WhileStatement {
  // WhileStatement ::
  //   'while' '(' Expression ')' Statement

  const start = parser.tokenStart;

  nextToken(parser, context);
  consume(parser, context | Context.AllowRegExp, Token.LeftParen);
  const test = parseExpressions(
    parser,
    context,
    privateScope,
    0,
    1,
    parser.tokenStart,
  );
  consume(parser, context | Context.AllowRegExp, Token.RightParen);
  const body = parseIterationStatementBody(
    parser,
    context,
    scope,
    privateScope,
    labels,
  );
  return parser.finishNode<ESTree.WhileStatement>(
    {
      type: "WhileStatement",
      test,
      body,
    },
    start,
  );
}

/**
 * Parses iteration statement body
 *
 * @see [Link](https://tc39.es/ecma262/#sec-iteration-statements)
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseIterationStatementBody(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
): ESTree.Statement {
  return parseStatement(
    parser,
    ((context | Context.DisallowIn) ^ Context.DisallowIn) | Context.InIteration,
    scope,
    privateScope,
    { loop: 1, parent: labels },
    0,
  );
}

/**
 * Parses the continue statement production
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-ContinueStatement)
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseContinueStatement(
  parser: Parser,
  context: Context,
  labels: ESTree.Labels,
): ESTree.ContinueStatement {
  // ContinueStatement ::
  //   'continue' Identifier? ';'

  if ((context & Context.InIteration) === 0)
    parser.report(Errors.IllegalContinue);

  const start = parser.tokenStart;

  nextToken(parser, context | Context.AllowRegExp);
  let label: ESTree.Identifier | undefined | null = null;
  if (
    (parser.flags & Flags.NewLine) === 0 &&
    parser.getToken() & Token.IsIdentifier
  ) {
    const { tokenValue } = parser;
    // Validate before consuming the label so a reported error points at the label.
    if (
      !isValidLabel(
        parser,
        labels,
        tokenValue,
        /* requireIterationStatement */ 1,
      )
    )
      parser.report(Errors.UnknownLabel, tokenValue);
    label = parseIdentifier(parser, context | Context.AllowRegExp);
  }
  matchOrInsertSemicolon(parser, context | Context.AllowRegExp);
  return parser.finishNode<ESTree.ContinueStatement>(
    {
      type: "ContinueStatement",
      label,
    },
    start,
  );
}

/**
 * Parses the break statement production
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-BreakStatement)
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseBreakStatement(
  parser: Parser,
  context: Context,
  labels: ESTree.Labels,
): ESTree.BreakStatement {
  // BreakStatement ::
  //   'break' Identifier? ';'

  const start = parser.tokenStart;

  nextToken(parser, context | Context.AllowRegExp);
  let label: ESTree.Identifier | undefined | null = null;
  if (
    (parser.flags & Flags.NewLine) === 0 &&
    parser.getToken() & Token.IsIdentifier
  ) {
    const { tokenValue } = parser;
    // Validate before consuming the label so a reported error points at the label.
    if (
      !isValidLabel(
        parser,
        labels,
        tokenValue,
        /* requireIterationStatement */ 0,
      )
    )
      parser.report(Errors.UnknownLabel, tokenValue);
    label = parseIdentifier(parser, context | Context.AllowRegExp);
  } else if ((context & (Context.InSwitch | Context.InIteration)) === 0) {
    throw new ParseError(start, parser.startPosition, Errors.IllegalBreak);
  }

  matchOrInsertSemicolon(parser, context | Context.AllowRegExp);
  return parser.finishNode<ESTree.BreakStatement>(
    {
      type: "BreakStatement",
      label,
    },
    start,
  );
}

/**
 * Parses with statement
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-WithStatement)
 *
 * @param parser Parser object
 * @param context Context masks
 * @param scope Scope instance
 */
function parseWithStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
): ESTree.WithStatement {
  // WithStatement ::
  //   'with' '(' Expression ')' Statement

  const start = parser.tokenStart;

  nextToken(parser, context);

  if (context & Context.Strict) parser.report(Errors.StrictWith);

  consume(parser, context | Context.AllowRegExp, Token.LeftParen);
  const object = parseExpressions(
    parser,
    context,
    privateScope,
    0,
    1,
    parser.tokenStart,
  );
  consume(parser, context | Context.AllowRegExp, Token.RightParen);
  const body = parseStatement(
    parser,
    context,
    scope,
    privateScope,
    { parent: labels },
    0,
    Origin.BlockStatement,
  );
  return parser.finishNode<ESTree.WithStatement>(
    {
      type: "WithStatement",
      object,
      body,
    },
    start,
  );
}

/**
 * Parses the debugger statement production
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-DebuggerStatement)
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseDebuggerStatement(
  parser: Parser,
  context: Context,
): ESTree.DebuggerStatement {
  // DebuggerStatement ::
  //   'debugger' ';'
  const start = parser.tokenStart;

  nextToken(parser, context | Context.AllowRegExp);
  matchOrInsertSemicolon(parser, context | Context.AllowRegExp);
  return parser.finishNode<ESTree.DebuggerStatement>(
    {
      type: "DebuggerStatement",
    },
    start,
  );
}

/**
 * Parses try statement
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-TryStatement)
 *
 * @param parser Parser object
 * @param context Context masks
 * @param scope Scope instance
 */
function parseTryStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
): ESTree.TryStatement {
  // TryStatement ::
  //   'try' Block Catch
  //   'try' Block Finally
  //   'try' Block Catch Finally
  //
  // Catch ::
  //   'catch' '(' CatchParameter ')' Block
  //   'catch' Block
  //
  // Finally ::
  //   'finally' Block
  //
  // CatchParameter ::
  //   BindingIdentifier
  //   BindingPattern

  const start = parser.tokenStart;

  nextToken(parser, context | Context.AllowRegExp);

  const firstScope = scope?.createChildScope(ScopeKind.TryStatement);

  const block = parseBlock(parser, context, firstScope, privateScope, {
    parent: labels,
  });
  const { tokenStart } = parser;
  const handler = consumeOpt(
    parser,
    context | Context.AllowRegExp,
    Token.CatchKeyword,
  )
    ? parseCatchBlock(parser, context, scope, privateScope, labels, tokenStart)
    : null;

  let finalizer: ESTree.BlockStatement | null = null;

  if (parser.getToken() === Token.FinallyKeyword) {
    nextToken(parser, context | Context.AllowRegExp);
    const finalizerScope = scope?.createChildScope(ScopeKind.CatchStatement);
    const block = parseBlock(parser, context, finalizerScope, privateScope, {
      parent: labels,
    });
    finalizer = block;
  }

  if (!handler && !finalizer) {
    parser.report(Errors.NoCatchOrFinally);
  }

  return parser.finishNode<ESTree.TryStatement>(
    {
      type: "TryStatement",
      block,
      handler,
      finalizer,
    },
    start,
  );
}

/**
 * Parses catch block
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-Catch)
 *
 * @param parser Parser object
 * @param context Context masks
 * @param scope Scope instance
 * @param start Start pos of node
 */
function parseCatchBlock(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
  start: Location,
): ESTree.CatchClause {
  let param: ESTree.BindingPattern | ESTree.Identifier | null = null;

  if (consumeOpt(parser, context, Token.LeftParen)) {
    /*
     * Create a lexical scope around the whole catch clause,
     * including the head.
     */
    scope = scope?.createChildScope(ScopeKind.CatchStatement);

    param = parseBindingPattern(
      parser,
      context,
      scope,
      privateScope,
      (parser.getToken() & Token.IsPatternStart) === Token.IsPatternStart
        ? BindingKind.CatchPattern
        : BindingKind.CatchIdentifier,
    );

    if (parser.getToken() === Token.Comma) {
      parser.report(Errors.InvalidCatchParams);
    } else if (parser.getToken() === Token.Assign) {
      parser.report(Errors.InvalidCatchParamDefault);
    }

    consume(parser, context | Context.AllowRegExp, Token.RightParen);
  }

  const additionalScope = scope?.createChildScope(ScopeKind.CatchBlock);

  const body = parseBlock(parser, context, additionalScope, privateScope, {
    parent: labels,
  });

  return parser.finishNode<ESTree.CatchClause>(
    {
      type: "CatchClause",
      param,
      body,
    },
    start,
  );
}

/**
 * Parses class static initialization block
 *
 * @see [Link](https://github.com/tc39/proposal-class-static-block)
 *
 * @param parser Parser object
 * @param context Context masks
 * @param scope Scope instance
 */
function parseStaticBlock(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  start: Location,
): ESTree.StaticBlock {
  // ClassStaticBlock :
  //   static { ClassStaticBlockBody }
  //
  // ClassStaticBlockBody :
  //   ClassStaticBlockStatementList
  //
  // ClassStaticBlockStatementList :
  //   StatementList[~Yield, +Await, ~Return]opt

  // A static block is a var scope of its own, like a function body: `var` and
  // top-level function declarations stay inside it. Key off the lexical
  // option, not the incoming scope: class expressions reach here without a
  // scope, and their static blocks still need duplicate-binding checks
  scope = parser
    .createScopeIfLexical(ScopeKind.FunctionRoot)
    ?.createChildScope(ScopeKind.FunctionBody);

  const ctorContext =
    Context.SuperCall |
    Context.InReturnContext |
    Context.InYieldContext |
    Context.InSwitch |
    Context.InIteration |
    Context.InMethodOrFunction |
    Context.InGlobal;

  context =
    ((context | ctorContext) ^ ctorContext) |
    Context.SuperProperty |
    Context.InAwaitContext |
    Context.InStaticBlock |
    Context.AllowNewTarget;

  const body: ESTree.Statement[] = [];

  consume(parser, context | Context.AllowRegExp, Token.LeftBrace);
  while (parser.getToken() !== Token.RightBrace) {
    body.push(
      parseStatementListItem(
        parser,
        context,
        scope,
        privateScope,
        {},
        Origin.TopLevel,
      ) as ESTree.Statement,
    );
  }
  consume(parser, context | Context.AllowRegExp, Token.RightBrace);

  return parser.finishNode<ESTree.StaticBlock>(
    { type: "StaticBlock", body },
    start,
  );
}

/**
 * Parses do while statement
 *
 * @param parser Parser object
 * @param context Context masks
 * @param scope Scope instance
 */
function parseDoWhileStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
): ESTree.DoWhileStatement {
  // DoStatement ::
  //   'do Statement while ( Expression ) ;'

  const start = parser.tokenStart;

  nextToken(parser, context | Context.AllowRegExp);
  const body = parseIterationStatementBody(
    parser,
    context,
    scope,
    privateScope,
    labels,
  );
  consume(parser, context, Token.WhileKeyword);
  consume(parser, context | Context.AllowRegExp, Token.LeftParen);
  const test = parseExpressions(
    parser,
    context,
    privateScope,
    0,
    1,
    parser.tokenStart,
  );
  consume(parser, context | Context.AllowRegExp, Token.RightParen);
  // ECMA-262, section 11.9
  // The previous token is ) and the inserted semicolon would then be parsed as the terminating semicolon of a do-while statement (13.7.2).
  // This cannot be implemented in matchOrInsertSemicolon() because it doesn't know
  // this RightParen is the end of a do-while statement.
  if (!consumeOpt(parser, context | Context.AllowRegExp, Token.Semicolon)) {
    parser.options.onInsertedSemicolon?.(parser.startIndex);
  }
  return parser.finishNode<ESTree.DoWhileStatement>(
    {
      type: "DoWhileStatement",
      body,
      test,
    },
    start,
  );
}

/**
 * Because we are not doing any backtracking - this parses `let` as an identifier
 * or a variable declaration statement.
 *
 * @see [Link](https://tc39.github.io/ecma262/#sec-declarations-and-the-variable-statement)
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope Scope object
 * @param labels Labels of the enclosing statements
 * @param origin Binding origin
 */
function parseLetIdentOrVarDeclarationStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
  origin: Origin,
):
  | ESTree.VariableDeclaration
  | ESTree.LabeledStatement
  | ESTree.ExpressionStatement {
  const { tokenValue, tokenStart, currentLocation } = parser;
  const token = parser.getToken();
  let expr: ESTree.Identifier | ESTree.Expression = parseIdentifier(
    parser,
    context,
  );

  if (
    parser.getToken() & (Token.IsIdentifier | Token.IsPatternStart) &&
    (parser.getToken() & Token.Reserved) !== Token.Reserved
  ) {
    /* VariableDeclarations ::
     *  ('let') (Identifier ('=' AssignmentExpression)?)+[',']
     */

    const declarations = parseVariableDeclarationList(
      parser,
      context,
      scope,
      privateScope,
      BindingKind.Let,
    );

    matchOrInsertSemicolon(parser, context | Context.AllowRegExp);

    return parser.finishNode<ESTree.VariableDeclaration>(
      {
        type: "VariableDeclaration",
        kind: "let",
        declarations,
      },
      tokenStart,
    );
  }
  // 'Let' as identifier
  parser.assignable = AssignmentTargetKind.Simple;

  if (context & Context.Strict)
    parser.report(Errors.UnexpectedLetStrictReserved);

  /** LabelledStatement[Yield, Await, Return]:
   *
   * ExpressionStatement | LabelledStatement ::
   * Expression ';'
   *   Identifier ':' Statement
   *
   * ExpressionStatement[Yield] :
   *   [lookahead not in {{, function, class, let [}] Expression[In, ?Yield] ;
   */

  if (parser.getToken() === Token.Colon) {
    return parseLabelledStatement(
      parser,
      context,
      scope,
      privateScope,
      labels,
      tokenValue,
      expr,
      token,
      1,
      tokenStart,
      origin,
    );
  }

  /**
   * ArrowFunction :
   *   ArrowParameters => ConciseBody
   *
   * ConciseBody :
   *   [lookahead not {] AssignmentExpression
   *   { FunctionBody }
   *
   */
  if (parser.getToken() === Token.Arrow) {
    let scope: Scope | undefined = void 0;

    if (parser.options.lexical)
      scope = createArrowHeadParsingScope(
        parser,
        context,
        tokenValue,
        tokenStart,
        currentLocation,
      );

    parser.flags =
      (parser.flags | Flags.NonSimpleParameterList) ^
      Flags.NonSimpleParameterList;
    // `let => { 'use strict' }`: `let` is reserved in strict mode code
    parser.flags |= Flags.HasStrictReserved;
    parser.strictReservedRange ??= [tokenStart, currentLocation];

    expr = parseArrowFunctionExpression(
      parser,
      context,
      scope,
      privateScope,
      [expr],
      /* isAsync */ 0,
      tokenStart,
    );
  } else {
    /**
     * UpdateExpression ::
     *   ('++' | '--')? LeftHandSideExpression
     *
     * MemberExpression ::
     *   (PrimaryExpression | FunctionLiteral | ClassLiteral)
     *     ('[' Expression ']' | '.' Identifier | Arguments | TemplateLiteral)*
     *
     * CallExpression ::
     *   (SuperCall | ImportCall)
     *     ('[' Expression ']' | '.' Identifier | Arguments | TemplateLiteral)*
     *
     * LeftHandSideExpression ::
     *   (NewExpression | MemberExpression) ...
     */

    expr = parseMemberOrUpdateExpression(
      parser,
      context,
      privateScope,
      expr,
      0,
      0,
      tokenStart,
    );

    /**
     * AssignmentExpression :
     *   1. ConditionalExpression
     *   2. LeftHandSideExpression = AssignmentExpression
     *
     */
    expr = parseAssignmentExpression(
      parser,
      context,
      privateScope,
      0,
      0,
      tokenStart,
      expr as ESTree.Expression,
    );
  }

  /** Sequence expression
   */
  if (parser.getToken() === Token.Comma) {
    expr = parseSequenceExpression(
      parser,
      context,
      privateScope,
      0,
      tokenStart,
      expr,
    );
  }

  /**
   * ExpressionStatement[Yield, Await]:
   *  [lookahead ∉ { {, function, async [no LineTerminator here] function, class, let [ }]Expression[+In, ?Yield, ?Await]
   */
  return parseExpressionStatement(parser, context, expr, tokenStart);
}

type ResourceDeclarationKind = "using" | "await using";

function nextTokenIsUsingOnSameLine(parser: Parser): boolean {
  const { index: parserIndex, source } = parser;
  let index = parserIndex;

  while (index < parser.end) {
    const char = source.charCodeAt(index);

    if (char === 0x0a || char === 0x0d || char === 0x2028 || char === 0x2029)
      return false;

    if (/\s/u.test(source[index])) {
      index++;
      continue;
    }

    if (char === 0x2f && source.charCodeAt(index + 1) === 0x2a) {
      index += 2;
      while (index < parser.end) {
        const commentChar = source.charCodeAt(index);
        if (
          commentChar === 0x0a ||
          commentChar === 0x0d ||
          commentChar === 0x2028 ||
          commentChar === 0x2029
        ) {
          return false;
        }
        if (commentChar === 0x2a && source.charCodeAt(index + 1) === 0x2f) {
          index += 2;
          break;
        }
        index++;
      }
      continue;
    }

    break;
  }

  if (source.slice(index, index + 5) !== "using") return false;

  const following = source.codePointAt(index + 5);
  return (
    following === undefined ||
    (following !== 0x5c && !isIdentifierPart(following))
  );
}

function isResourceBindingStart(token: Token): boolean {
  return (
    // `static`, `implements`, ... are identifiers in sloppy mode; in strict mode the binding is rejected later
    ((token & Token.IsIdentifier) === Token.IsIdentifier ||
      (token & Token.FutureReserved) === Token.FutureReserved) &&
    (token & Token.Reserved) !== Token.Reserved
  );
}

function parseUsingDeclarationOrExpressionStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
  origin: Origin,
):
  | ESTree.VariableDeclaration
  | ESTree.LabeledStatement
  | ESTree.ExpressionStatement {
  const { tokenStart, tokenValue, currentLocation } = parser;
  const token = parser.getToken();
  const expression = parseIdentifier(parser, context);

  if (
    (parser.flags & Flags.NewLine) === 0 &&
    isResourceBindingStart(parser.getToken())
  ) {
    if (
      origin & Origin.TopLevel &&
      context & Context.InGlobal &&
      (context & Context.Module) === 0 &&
      (context & Context.InReturnContext) === 0
    ) {
      parser.reportUnexpectedToken();
    }

    return parseLexicalDeclaration(
      parser,
      context,
      scope,
      privateScope,
      BindingKind.Const,
      origin,
      "using",
      tokenStart,
      1,
    );
  }

  parser.assignable = AssignmentTargetKind.Simple;

  if (parser.getToken() === Token.Arrow) {
    let arrowScope: Scope | undefined = void 0;

    if (parser.options.lexical)
      arrowScope = createArrowHeadParsingScope(
        parser,
        context,
        tokenValue,
        tokenStart,
        currentLocation,
      );

    parser.flags =
      (parser.flags | Flags.NonSimpleParameterList) ^
      Flags.NonSimpleParameterList;

    let expr: ESTree.Expression = parseArrowFunctionExpression(
      parser,
      context,
      arrowScope,
      privateScope,
      [expression],
      /* isAsync */ 0,
      tokenStart,
    );

    // `using => a, b`
    if (parser.getToken() === Token.Comma) {
      expr = parseSequenceExpression(
        parser,
        context,
        privateScope,
        0,
        tokenStart,
        expr,
      );
    }

    return parseExpressionStatement(parser, context, expr, tokenStart);
  }

  return finishExpressionOrLabelledStatement(
    parser,
    context,
    scope,
    privateScope,
    labels,
    1,
    expression,
    token,
    tokenValue,
    tokenStart,
    origin,
  );
}

function parseAwaitUsingDeclarationOrExpressionStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
  origin: Origin,
):
  | ESTree.VariableDeclaration
  | ESTree.ExpressionStatement
  | ESTree.LabeledStatement {
  const start = parser.tokenStart;

  if (context & Context.InStaticBlock)
    parser.report(Errors.InvalidAwaitInStaticBlock);

  // The caller already checked that `using` follows `await` on the same line.
  nextToken(parser, context | Context.AllowRegExp);
  const usingStart = parser.tokenStart;
  const usingIdentifier = parseIdentifier(parser, context);

  if (
    (parser.flags & Flags.NewLine) === 0 &&
    isResourceBindingStart(parser.getToken())
  ) {
    return parseLexicalDeclaration(
      parser,
      context,
      scope,
      privateScope,
      BindingKind.Const,
      origin,
      "await using",
      start,
      1,
    );
  }

  const argument = parseMemberOrUpdateExpression(
    parser,
    context,
    privateScope,
    usingIdentifier,
    0,
    0,
    usingStart,
  );

  if (parser.getToken() === Token.Exponentiation)
    parser.report(Errors.InvalidExponentiationLHS);

  parser.assignable = AssignmentTargetKind.Invalid;
  const expression = parser.finishNode<ESTree.AwaitExpression>(
    {
      type: "AwaitExpression",
      argument,
    },
    start,
  );

  return finishExpressionOrLabelledStatement(
    parser,
    context,
    scope,
    privateScope,
    labels,
    0,
    expression,
    Token.EOF,
    "",
    start,
    origin,
  );
}

/**
 * Parses a `const` or `let` lexical declaration statement
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param type Binding kind
 * @param origin Binding origin
 * @param type Binding kind
 */
function parseLexicalDeclaration(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  kind: BindingKind,
  origin: Origin = Origin.None,
  declarationKind?: ResourceDeclarationKind,
  declarationStart: Location = parser.tokenStart,
  keywordConsumed: 0 | 1 = 0,
): ESTree.VariableDeclaration {
  // BindingList ::
  //  LexicalBinding
  //    BindingIdentifier
  //    BindingPattern

  const start = declarationStart;

  if (!keywordConsumed) nextToken(parser, context);

  const declarations = parseVariableDeclarationList(
    parser,
    context,
    scope,
    privateScope,
    kind,
    origin,
    declarationKind,
  );

  matchOrInsertSemicolon(parser, context | Context.AllowRegExp);

  return parser.finishNode<ESTree.VariableDeclaration>(
    {
      type: "VariableDeclaration",
      kind: declarationKind ?? (kind & BindingKind.Let ? "let" : "const"),
      declarations,
    },
    start,
  );
}

/**
 * Parses a variable declaration statement
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-VariableStatement)
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope Scope object
 * @param origin Binding origin
 */
function parseVariableStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  origin: Origin = Origin.None,
): ESTree.VariableDeclaration {
  // VariableDeclarations ::
  //  ('var') (Identifier ('=' AssignmentExpression)?)+[',']
  //

  const start = parser.tokenStart;

  nextToken(parser, context);
  const declarations = parseVariableDeclarationList(
    parser,
    context,
    scope,
    privateScope,
    BindingKind.Variable,
    origin,
  );

  matchOrInsertSemicolon(parser, context | Context.AllowRegExp);
  return parser.finishNode<ESTree.VariableDeclaration>(
    {
      type: "VariableDeclaration",
      kind: "var",
      declarations,
    },
    start,
  );
}

/**
 * Parses variable declaration list
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-VariableDeclarationList)
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param type Binding kind
 * @param origin Binding origin
 */
function parseVariableDeclarationList(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  kind: BindingKind,
  origin: Origin = Origin.None,
  declarationKind?: ResourceDeclarationKind,
): ESTree.VariableDeclarator[] {
  let bindingCount = 1;
  const firstDeclaration = parseVariableDeclaration(
    parser,
    context,
    scope,
    privateScope,
    kind,
    origin,
    declarationKind,
  );
  const list: ESTree.VariableDeclarator[] = [firstDeclaration];
  while (consumeOpt(parser, context, Token.Comma)) {
    bindingCount++;
    const declaration = parseVariableDeclaration(
      parser,
      context,
      scope,
      privateScope,
      kind,
      origin,
      declarationKind,
    );
    list.push(declaration);
  }

  if (
    bindingCount > 1 &&
    origin & Origin.ForStatement &&
    parser.getToken() & Token.IsInOrOf
  ) {
    parser.report(
      Errors.ForInOfLoopMultiBindings,
      KeywordDescTable[parser.getToken() & Token.Type],
    );
  }
  return list;
}

/**
 * Parses variable declaration
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-VariableDeclaration)
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope Scope object
 * @param privateScope Private scope object
 * @param kind Binding kind
 * @param origin Binding origin
 * @param declarationKind Resource declaration kind
 */
function parseVariableDeclaration(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  kind: BindingKind,
  origin: Origin,
  declarationKind?: ResourceDeclarationKind,
): ESTree.VariableDeclarator {
  // VariableDeclaration :
  //   BindingIdentifier Initializer opt
  //   BindingPattern Initializer
  //
  // VariableDeclarationNoIn :
  //   BindingIdentifier InitializerNoIn opt
  //   BindingPattern InitializerNoIn

  const { tokenStart } = parser;
  const token = parser.getToken();

  let init:
    ESTree.Expression | ESTree.BindingPattern | ESTree.Identifier | null = null;

  if (
    declarationKind &&
    (token & Token.IsPatternStart) === Token.IsPatternStart
  ) {
    parser.report(Errors.InvalidBindingDestruct);
  }

  const id = parseBindingPattern(
    parser,
    context,
    scope,
    privateScope,
    kind,
    origin,
  );

  if (parser.getToken() === Token.Assign) {
    nextToken(parser, context | Context.AllowRegExp);
    init = parseExpression(
      parser,
      context,
      privateScope,
      1,
      0,
      parser.tokenStart,
      origin,
    );
    if (origin & Origin.ForStatement) {
      // Lexical declarations in for-in / for-of loops can't be initialized

      if (
        parser.getToken() === Token.OfKeyword ||
        (parser.getToken() === Token.InKeyword &&
          (token & Token.IsPatternStart ||
            (kind & BindingKind.Variable) === 0 ||
            context & Context.Strict ||
            !parser.options.webcompat))
      ) {
        throw new ParseError(
          tokenStart,
          parser.currentLocation,
          Errors.ForInOfLoopInitializer,
          parser.getToken() === Token.OfKeyword ? "of" : "in",
        );
      }
    }
    // Normal const declarations, and const declarations in for(;;) heads, must be initialized.
    // Only a for-in/of head can leave them out; elsewhere ASI reads `const x\nof` as `const x; of;`, an error.
  } else if (
    (kind & BindingKind.Const || (token & Token.IsPatternStart) > 0) &&
    ((origin & Origin.ForStatement) === 0 ||
      (parser.getToken() & Token.IsInOrOf) !== Token.IsInOrOf)
  ) {
    // Point at the binding, not at the next token, which can be on another line
    throw new ParseError(
      tokenStart,
      parser.startPosition,
      Errors.DeclarationMissingInitializer,
      declarationKind ?? (kind & BindingKind.Const ? "const" : "destructuring"),
    );
  }

  return parser.finishNode<ESTree.VariableDeclarator>(
    {
      type: "VariableDeclarator",
      id,
      init,
    },
    tokenStart,
  );
}

/**
 * Parses either For, ForIn or ForOf statement
 *
 * @see [Link](https://tc39.github.io/ecma262/#sec-for-statement)
 * @see [Link](https://tc39.github.io/ecma262/#sec-for-in-and-for-of-statements)
 *
 * @param parser Parser object
 * @param context Context masks

 */
function parseForStatement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  labels: ESTree.Labels,
): ESTree.ForStatement | ESTree.ForInStatement | ESTree.ForOfStatement {
  const start = parser.tokenStart;

  nextToken(parser, context);

  // Class static blocks reserve `await` (Context.InAwaitContext) without allowing await expressions.
  if (
    context & Context.InStaticBlock &&
    parser.getToken() === Token.AwaitKeyword
  ) {
    parser.report(Errors.InvalidAwaitInStaticBlock);
  }

  const forAwait =
    ((context & Context.InAwaitContext) > 0 ||
      ((context & Context.Module) > 0 && (context & Context.InGlobal) > 0)) &&
    consumeOpt(parser, context, Token.AwaitKeyword);

  consume(parser, context | Context.AllowRegExp, Token.LeftParen);

  scope = scope?.createChildScope(ScopeKind.ForStatement);

  let test: ESTree.Expression | null = null;
  let update: ESTree.Expression | null = null;
  let destructible = DestructuringKind.None;
  let init = null;
  // The array or object literal at the start of `init`, if any
  let pattern = null;
  let isVarDecl =
    parser.getToken() === Token.VarKeyword ||
    parser.getToken() === Token.LetKeyword ||
    parser.getToken() === Token.ConstKeyword ||
    parser.getToken() === Token.UsingKeyword;
  let resourceDeclarationKind: ResourceDeclarationKind | undefined;
  let consumedForOfDelimiter = false;
  let right;

  const { tokenStart } = parser;
  const token = parser.getToken();

  if (isVarDecl) {
    if (token === Token.LetKeyword) {
      const { tokenValue, currentLocation } = parser;
      init = parseIdentifier(parser, context);
      if (
        parser.getToken() & (Token.IsIdentifier | Token.IsPatternStart) &&
        (parser.getToken() & Token.Reserved) !== Token.Reserved
      ) {
        init = parser.finishNode<ESTree.VariableDeclaration>(
          {
            type: "VariableDeclaration",
            kind: "let",
            declarations: parseVariableDeclarationList(
              parser,
              context | Context.DisallowIn,
              scope,
              privateScope,
              BindingKind.Let,
              Origin.ForStatement,
            ),
          },
          tokenStart,
        );

        parser.assignable = AssignmentTargetKind.Simple;
      } else if (context & Context.Strict) {
        parser.report(Errors.DisallowedLetInStrict);
      } else {
        isVarDecl = false;
        parser.assignable = AssignmentTargetKind.Simple;

        if (parser.getToken() === Token.Arrow) {
          // `for (let => 1;;)`: `let` is the parameter of an arrow function, like in `let => 1;`
          parser.flags |= Flags.HasStrictReserved;
          parser.strictReservedRange ??= [tokenStart, currentLocation];
          init = parseArrowFromIdentifier(
            parser,
            context | Context.DisallowIn,
            privateScope,
            tokenValue,
            init,
            0,
            1,
            0,
            tokenStart,
          );
        } else {
          init = parseMemberOrUpdateExpression(
            parser,
            context,
            privateScope,
            init,
            0,
            0,
            tokenStart,
          );
        }

        // `for of` only allows LeftHandSideExpressions which do not start with `let`, and no other production matches
        if (parser.getToken() === Token.OfKeyword)
          parser.report(Errors.ForOfLet);
      }
    } else if (token === Token.UsingKeyword) {
      const usingIdentifier = parseIdentifier(parser, context);

      if (
        (parser.flags & Flags.NewLine) !== 0 ||
        !isResourceBindingStart(parser.getToken())
      ) {
        isVarDecl = false;
        parser.assignable = AssignmentTargetKind.Simple;
        init = parseMemberOrUpdateExpression(
          parser,
          context,
          privateScope,
          usingIdentifier,
          0,
          0,
          tokenStart,
        );
      } else if (parser.getToken() === Token.OfKeyword) {
        const ofStart = parser.tokenStart;
        const ofEnd = parser.currentLocation;
        const ofToken = parser.getToken();
        const ofValue = parser.tokenValue;
        // `for (using of /a/);`: `of` can be the for-of keyword, so a regular expression can follow it
        const ofIdentifier = parseIdentifier(
          parser,
          context,
          /* allowRegExp */ 1,
        );

        if (
          parser.getToken() !== Token.Assign &&
          parser.getToken() !== Token.InKeyword &&
          parser.getToken() !== Token.Semicolon &&
          parser.getToken() !== Token.Comma
        ) {
          isVarDecl = false;
          consumedForOfDelimiter = true;
          parser.assignable = AssignmentTargetKind.Simple;
          init = usingIdentifier;
        } else {
          resourceDeclarationKind = "using";
          validateBindingIdentifier(
            parser,
            context,
            BindingKind.Const,
            ofToken,
            0,
          );
          scope?.addBlockName(
            context,
            ofValue,
            BindingKind.Const,
            ofStart,
            ofEnd,
            Origin.ForStatement,
          );

          let declarationInitializer: ESTree.Expression | null = null;
          if (parser.getToken() === Token.Assign) {
            nextToken(parser, context | Context.AllowRegExp);
            declarationInitializer = parseExpression(
              parser,
              context | Context.DisallowIn,
              privateScope,
              1,
              0,
              parser.tokenStart,
            );

            if ((parser.getToken() & Token.IsInOrOf) === Token.IsInOrOf) {
              throw new ParseError(
                ofStart,
                parser.currentLocation,
                Errors.ForInOfLoopInitializer,
                parser.getToken() === Token.OfKeyword ? "of" : "in",
              );
            }
          } else if (parser.getToken() !== Token.InKeyword) {
            throw new ParseError(
              ofStart,
              ofEnd,
              Errors.DeclarationMissingInitializer,
              resourceDeclarationKind,
            );
          }

          const declarations: ESTree.VariableDeclarator[] = [
            parser.finishNode<ESTree.VariableDeclarator>(
              {
                type: "VariableDeclarator",
                id: ofIdentifier,
                init: declarationInitializer,
              },
              ofStart,
            ),
          ];

          while (
            consumeOpt(parser, context | Context.DisallowIn, Token.Comma)
          ) {
            const declaration = parseVariableDeclaration(
              parser,
              context | Context.DisallowIn,
              scope,
              privateScope,
              BindingKind.Const,
              Origin.ForStatement,
              resourceDeclarationKind,
            );
            declarations.push(declaration);
          }

          if (declarations.length > 1 && parser.getToken() & Token.IsInOrOf) {
            parser.report(
              Errors.ForInOfLoopMultiBindings,
              KeywordDescTable[parser.getToken() & Token.Type],
            );
          }

          init = parser.finishNode<ESTree.VariableDeclaration>(
            {
              type: "VariableDeclaration",
              kind: resourceDeclarationKind,
              declarations,
            },
            tokenStart,
          );
          parser.assignable = AssignmentTargetKind.Simple;
        }
      } else {
        resourceDeclarationKind = "using";
        init = parser.finishNode<ESTree.VariableDeclaration>(
          {
            type: "VariableDeclaration",
            kind: resourceDeclarationKind,
            declarations: parseVariableDeclarationList(
              parser,
              context | Context.DisallowIn,
              scope,
              privateScope,
              BindingKind.Const,
              Origin.ForStatement,
              resourceDeclarationKind,
            ),
          },
          tokenStart,
        );
        parser.assignable = AssignmentTargetKind.Simple;
      }
    } else {
      nextToken(parser, context);

      init = parser.finishNode(
        token === Token.VarKeyword
          ? {
              type: "VariableDeclaration",
              kind: "var",
              declarations: parseVariableDeclarationList(
                parser,
                context | Context.DisallowIn,
                scope,
                privateScope,
                BindingKind.Variable,
                Origin.ForStatement,
              ),
            }
          : {
              type: "VariableDeclaration",
              kind: "const",
              declarations: parseVariableDeclarationList(
                parser,
                context | Context.DisallowIn,
                scope,
                privateScope,
                BindingKind.Const,
                Origin.ForStatement,
              ),
            },
        tokenStart,
      );

      parser.assignable = AssignmentTargetKind.Simple;
    }
  } else if (
    token === Token.AwaitKeyword &&
    (context & Context.InAwaitContext ||
      (context & Context.Module && context & Context.InGlobal))
  ) {
    if (context & Context.InStaticBlock)
      parser.report(Errors.InvalidAwaitInStaticBlock);

    nextToken(parser, context | Context.AllowRegExp);
    let awaitArgument: ESTree.Expression | undefined;

    if (
      (parser.flags & Flags.NewLine) === 0 &&
      parser.getToken() === Token.UsingKeyword
    ) {
      const usingStart = parser.tokenStart;
      const usingIdentifier = parseIdentifier(parser, context);

      if (
        (parser.flags & Flags.NewLine) === 0 &&
        isResourceBindingStart(parser.getToken())
      ) {
        resourceDeclarationKind = "await using";
        isVarDecl = true;
        init = parser.finishNode<ESTree.VariableDeclaration>(
          {
            type: "VariableDeclaration",
            kind: resourceDeclarationKind,
            declarations: parseVariableDeclarationList(
              parser,
              context | Context.DisallowIn,
              scope,
              privateScope,
              BindingKind.Const,
              Origin.ForStatement,
              resourceDeclarationKind,
            ),
          },
          tokenStart,
        );
        parser.assignable = AssignmentTargetKind.Simple;
      } else {
        awaitArgument = parseMemberOrUpdateExpression(
          parser,
          context,
          privateScope,
          usingIdentifier,
          0,
          0,
          usingStart,
        );
      }
    } else {
      awaitArgument = parseLeftHandSideExpression(
        parser,
        context,
        privateScope,
        0,
        0,
        1,
      );
    }

    if (!isVarDecl) {
      if (parser.getToken() === Token.Exponentiation)
        parser.report(Errors.InvalidExponentiationLHS);
      parser.assignable = AssignmentTargetKind.Invalid;
      init = parser.finishNode<ESTree.AwaitExpression>(
        {
          type: "AwaitExpression",
          argument: awaitArgument!,
        },
        tokenStart,
      );
    }
  } else if (forAwait && token === Token.AsyncKeyword) {
    // ForInOfStatement[+Await]:
    //   for await ( [lookahead != let] LeftHandSideExpression of AssignmentExpression ) Statement
    //
    // Only `let` is excluded by lookahead, so `async` can be a plain identifier here:
    //   for await (async of x);
    //
    // Parsing this through parseLeftHandSideExpression would let parseAsyncExpression
    // treat `async of` as the start of an async arrow function.
    let expression: ESTree.Identifier | ESTree.FunctionExpression =
      parseIdentifier(parser, context);

    if (
      (parser.flags & Flags.NewLine) === 0 &&
      parser.getToken() === Token.FunctionKeyword
    ) {
      // `for await (async function() {}.x of y);`
      expression = parseFunctionExpression(
        parser,
        context,
        privateScope,
        /* isAsync */ 1,
        0,
        tokenStart,
      );
    } else {
      parser.assignable = AssignmentTargetKind.Simple;
    }

    init = parseMemberOrUpdateExpression(
      parser,
      context | Context.DisallowIn,
      privateScope,
      expression,
      0,
      0,
      tokenStart,
    );
  } else if (token === Token.Semicolon) {
    if (forAwait) parser.report(Errors.InvalidForAwait);
  } else if ((token & Token.IsPatternStart) === Token.IsPatternStart) {
    const patternStart = parser.tokenStart;
    pattern = init =
      token === Token.LeftBrace
        ? parseObjectLiteralOrPattern(
            parser,
            context,
            void 0,
            privateScope,
            1,
            0,
            0,
            BindingKind.Empty,
            Origin.ForStatement,
          )
        : parseArrayExpressionOrPattern(
            parser,
            context,
            void 0,
            privateScope,
            1,
            0,
            0,
            BindingKind.Empty,
            Origin.ForStatement,
          );

    destructible = parser.destructible;

    // A pattern can repeat `__proto__`, and the literal is one before `=`, `of` or `in`
    if (
      destructible & DestructuringKind.SeenProto &&
      parser.getToken() !== Token.Assign &&
      (parser.getToken() & Token.IsInOrOf) !== Token.IsInOrOf
    ) {
      parser.report(Errors.DuplicateProto);
    }

    parser.assignable =
      destructible & DestructuringKind.CannotDestruct
        ? AssignmentTargetKind.Invalid
        : AssignmentTargetKind.Simple;

    // Read before the suffix, which can parse another literal, `for ({a = 1}[[{b = 2}] = c] of y)`
    const { shorthandInitRange } = parser;

    init = parseMemberOrUpdateExpression(
      parser,
      context | Context.DisallowIn,
      privateScope,
      init as ESTree.Expression,
      0,
      0,
      patternStart,
    );

    // With a member, call, template or update suffix the literal can't be a pattern, so a shorthand initializer in it
    // is an error, reported at the initializer, `for ({a = 1}.x of y)`
    if (init !== pattern && destructible & DestructuringKind.HasToDestruct) {
      const [rangeStart, rangeEnd] = shorthandInitRange ?? [
        patternStart,
        parser.startPosition,
      ];
      throw new ParseError(
        rangeStart,
        rangeEnd,
        Errors.InvalidShorthandPropInit,
      );
    }
  } else {
    init = parseLeftHandSideExpression(
      parser,
      context | Context.DisallowIn,
      privateScope,
      1,
      0,
      1,
    );

    // `for ( [lookahead ≠ async of] LeftHandSideExpression of`: on one line, `async of` was parsed as the start of an
    // arrow function above, but with a line break before `of`, `async` is an identifier
    if (
      token === Token.AsyncKeyword &&
      init.type === "Identifier" &&
      parser.getToken() === Token.OfKeyword
    ) {
      throw new ParseError(tokenStart, parser.startPosition, Errors.ForOfAsync);
    }
  }

  if (
    consumedForOfDelimiter ||
    (parser.getToken() & Token.IsInOrOf) === Token.IsInOrOf
  ) {
    // `for (a + b of c)`: point at the target, or at the invalid element of a pattern,
    // `for ([a + b] of c)`
    const invalidTargetRange: [Location, Location] =
      init === pattern && parser.invalidTargetRange
        ? parser.invalidTargetRange
        : [tokenStart, parser.startPosition];

    if (consumedForOfDelimiter || parser.getToken() === Token.OfKeyword) {
      if (parser.assignable & AssignmentTargetKind.Invalid) {
        throw new ParseError(
          invalidTargetRange[0],
          invalidTargetRange[1],
          Errors.CantAssignToInOfForLoop,
          forAwait ? "await" : "of",
        );
      }

      reinterpretToPattern(parser, init);
      if (!consumedForOfDelimiter)
        nextToken(parser, context | Context.AllowRegExp);

      // IterationStatement:
      //  for(LeftHandSideExpression of AssignmentExpression) Statement
      //  for await(LeftHandSideExpression of AssignmentExpression) Statement
      right = parseExpression(
        parser,
        context,
        privateScope,
        1,
        0,
        parser.tokenStart,
      );

      consume(parser, context | Context.AllowRegExp, Token.RightParen);

      const body = parseIterationStatementBody(
        parser,
        context,
        scope,
        privateScope,
        labels,
      );

      return parser.finishNode<ESTree.ForOfStatement>(
        {
          type: "ForOfStatement",
          left: init,
          right,
          body,
          await: forAwait,
        },
        start,
      );
    }

    if (resourceDeclarationKind) parser.report(Errors.UnexpectedToken, "in");
    if (parser.assignable & AssignmentTargetKind.Invalid) {
      throw new ParseError(
        invalidTargetRange[0],
        invalidTargetRange[1],
        Errors.CantAssignToInOfForLoop,
        "in",
      );
    }

    reinterpretToPattern(parser, init);
    nextToken(parser, context | Context.AllowRegExp);

    // `for await` only accepts the `for-of` type
    if (forAwait) parser.report(Errors.InvalidForAwait);

    // IterationStatement:
    //  for(LeftHandSideExpression in Expression) Statement
    right = parseExpressions(
      parser,
      context,
      privateScope,
      0,
      1,
      parser.tokenStart,
    );

    consume(parser, context | Context.AllowRegExp, Token.RightParen);
    const body = parseIterationStatementBody(
      parser,
      context,
      scope,
      privateScope,
      labels,
    );

    return parser.finishNode<ESTree.ForInStatement>(
      {
        type: "ForInStatement",
        body,
        left: init,
        right,
      },
      start,
    );
  }

  if (forAwait) parser.report(Errors.InvalidForAwait);

  if (!isVarDecl) {
    if (
      destructible & DestructuringKind.HasToDestruct &&
      parser.getToken() !== Token.Assign
    ) {
      parser.report(Errors.CantAssignToInOfForLoop, "loop");
    }

    // Only `=` can take an array or object literal as its target, so `for ({a} += 1;;)` is an error like `({a} += 1)`
    if (
      init === pattern &&
      parser.getToken() !== Token.Assign &&
      (parser.getToken() & Token.IsAssignOp) === Token.IsAssignOp
    ) {
      parser.report(Errors.CantAssignTo);
    }

    init = parseAssignmentExpression(
      parser,
      context | Context.DisallowIn,
      privateScope,
      0,
      0,
      tokenStart,
      init,
    );
  }

  if (parser.getToken() === Token.Comma)
    init = parseSequenceExpression(
      parser,
      context | Context.DisallowIn,
      privateScope,
      0,
      tokenStart,
      init,
    );

  consume(parser, context | Context.AllowRegExp, Token.Semicolon);

  if (parser.getToken() !== Token.Semicolon)
    test = parseExpressions(
      parser,
      context,
      privateScope,
      0,
      1,
      parser.tokenStart,
    );

  consume(parser, context | Context.AllowRegExp, Token.Semicolon);

  if (parser.getToken() !== Token.RightParen)
    update = parseExpressions(
      parser,
      context,
      privateScope,
      0,
      1,
      parser.tokenStart,
    );

  consume(parser, context | Context.AllowRegExp, Token.RightParen);

  const body = parseIterationStatementBody(
    parser,
    context,
    scope,
    privateScope,
    labels,
  );

  return parser.finishNode<ESTree.ForStatement>(
    {
      type: "ForStatement",
      init,
      test,
      update,
      body,
    },
    start,
  );
}

/**
 * Parses restricted identifier in import & export declaration
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope Scope object
 */
function parseRestrictedIdentifier(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
): ESTree.Identifier {
  if (!isValidIdentifier(context, parser.getToken()))
    parser.report(Errors.UnexpectedStrictReserved);
  if ((parser.getToken() & Token.IsEvalOrArguments) === Token.IsEvalOrArguments)
    parser.report(Errors.StrictEvalArguments);
  // `let` and `yield` are identifiers in sloppy mode only, and an import is always in module code
  validateBindingIdentifier(
    parser,
    context,
    BindingKind.Let,
    parser.getToken(),
    0,
  );
  scope?.addBlockName(
    context,
    parser.tokenValue,
    BindingKind.Let,
    parser.tokenStart,
    parser.currentLocation,
  );
  return parseIdentifier(parser, context);
}

/**
 * Parse import declaration
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-ImportDeclaration)
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope Scope object
 */
function parseImportDeclaration(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
): ESTree.ImportDeclaration | ESTree.ExpressionStatement {
  // ImportDeclaration :
  //   'import' ImportClause 'from' ModuleSpecifier ';'
  //   'import' ModuleSpecifier ';'
  //
  // ImportClause :
  //   ImportedDefaultBinding
  //   NameSpaceImport
  //   NamedImports
  //   ImportedDefaultBinding ',' NameSpaceImport
  //   ImportedDefaultBinding ',' NamedImports
  //
  // NameSpaceImport :
  //   '*' 'as' ImportedBinding

  const start = parser.tokenStart;

  nextToken(parser, context);

  let source!: ESTree.StringLiteral;
  let sourceParsed = false;
  let phase: "defer" | "source" | null = null;

  const { tokenStart } = parser;

  let specifiers: (
    | ESTree.ImportSpecifier
    | ESTree.ImportDefaultSpecifier
    | ESTree.ImportNamespaceSpecifier
  )[] = [];

  // 'import' ModuleSpecifier ';'
  // The semicolon can be omitted before a line break, so a regular expression can follow the module specifier
  if (parser.getToken() === Token.StringLiteral) {
    source = parseLiteral<ESTree.StringLiteral>(
      parser,
      context | Context.AllowRegExp,
    );
  } else {
    if (parser.getToken() & Token.IsIdentifier) {
      const token = parser.getToken();
      const { tokenValue, tokenStart: start, currentLocation } = parser;
      const isPhaseDefer =
        parser.features & Features.ImportDefer &&
        (token & Token.IsEscaped) === 0 &&
        tokenValue == "defer";
      const isPhaseSource =
        parser.features & Features.ImportSource &&
        (token & Token.IsEscaped) === 0 &&
        tokenValue == "source";

      if (isPhaseDefer || isPhaseSource) {
        const phaseOrLocal = parseIdentifier(parser, context);

        if (tokenValue === "defer") {
          if (parser.getToken() === Token.Multiply) {
            phase = "defer";
            specifiers = [
              parseImportNamespaceSpecifier(parser, context, scope),
            ];
          } else if (
            parser.getToken() === Token.FromKeyword ||
            parser.getToken() === Token.Comma
          ) {
            scope?.addBlockName(
              context,
              tokenValue,
              BindingKind.Let,
              start,
              currentLocation,
            );
            specifiers = [
              parser.finishNode<ESTree.ImportDefaultSpecifier>(
                {
                  type: "ImportDefaultSpecifier",
                  local: phaseOrLocal,
                },
                tokenStart,
              ),
            ];
          } else {
            parser.report(Errors.InvalidDeferImport);
          }
        } else if (parser.getToken() === Token.FromKeyword) {
          const fromToken = parser.getToken();
          const fromStart = parser.tokenStart;
          const fromEnd = parser.currentLocation;
          const fromLocal = parseIdentifier(parser, context);

          if (parser.getToken() === Token.FromKeyword) {
            validateBindingIdentifier(
              parser,
              context,
              BindingKind.Const,
              fromToken,
              0,
            );
            scope?.addBlockName(
              context,
              fromLocal.name,
              BindingKind.Let,
              fromStart,
              fromEnd,
            );
            phase = "source";
            specifiers = [
              parser.finishNode<ESTree.ImportDefaultSpecifier>(
                {
                  type: "ImportDefaultSpecifier",
                  local: fromLocal,
                },
                fromStart,
              ),
            ];
          } else {
            scope?.addBlockName(
              context,
              tokenValue,
              BindingKind.Let,
              start,
              currentLocation,
            );
            specifiers = [
              parser.finishNode<ESTree.ImportDefaultSpecifier>(
                {
                  type: "ImportDefaultSpecifier",
                  local: phaseOrLocal,
                },
                tokenStart,
                // `from` has been read already
                currentLocation,
              ),
            ];
            if (parser.getToken() !== Token.StringLiteral)
              parser.report(Errors.InvalidExportImportSource, "Import");
            source = parseLiteral<ESTree.StringLiteral>(
              parser,
              context | Context.AllowRegExp,
            );
            sourceParsed = true;
          }
        } else if (parser.getToken() & Token.IsIdentifier) {
          phase = "source";
          const localStart = parser.tokenStart;
          const local = parseRestrictedIdentifier(parser, context, scope);
          specifiers = [
            parser.finishNode<ESTree.ImportDefaultSpecifier>(
              {
                type: "ImportDefaultSpecifier",
                local,
              },
              localStart,
            ),
          ];
        } else if (parser.getToken() === Token.Comma) {
          scope?.addBlockName(
            context,
            tokenValue,
            BindingKind.Let,
            start,
            currentLocation,
          );
          specifiers = [
            parser.finishNode<ESTree.ImportDefaultSpecifier>(
              {
                type: "ImportDefaultSpecifier",
                local: phaseOrLocal,
              },
              tokenStart,
            ),
          ];
        } else {
          parser.report(Errors.InvalidSourceImport);
        }
      } else {
        const local = parseRestrictedIdentifier(parser, context, scope);
        specifiers = [
          parser.finishNode<ESTree.ImportDefaultSpecifier>(
            {
              type: "ImportDefaultSpecifier",
              local,
            },
            tokenStart,
          ),
        ];
      }

      if (
        phase === null &&
        !sourceParsed &&
        consumeOpt(parser, context, Token.Comma)
      ) {
        switch (parser.getToken()) {
          case Token.Multiply:
            specifiers.push(
              parseImportNamespaceSpecifier(parser, context, scope),
            );
            break;

          case Token.LeftBrace:
            parseImportSpecifierOrNamedImports(
              parser,
              context,
              scope,
              specifiers,
            );
            break;

          default:
            parser.report(Errors.InvalidDefaultImport);
        }
      }
    } else {
      // Parse NameSpaceImport or NamedImports if present
      switch (parser.getToken()) {
        case Token.Multiply:
          specifiers = [parseImportNamespaceSpecifier(parser, context, scope)];
          break;
        case Token.LeftBrace:
          parseImportSpecifierOrNamedImports(
            parser,
            context,
            scope,
            specifiers,
          );
          break;
        case Token.LeftParen:
          return parseImportCallDeclaration(parser, context, undefined, start);
        case Token.Period:
          return parseImportMetaDeclaration(parser, context, undefined, start);
        default:
          parser.reportUnexpectedToken();
      }
    }

    if (!sourceParsed) source = parseModuleSpecifier(parser, context);
  }

  const attributes = parseImportAttributes(parser, context);

  const node: ESTree.ImportDeclaration = {
    type: "ImportDeclaration",
    specifiers,
    source,
    attributes,
    ...(parser.features & Features.ImportDefer ||
    parser.features & Features.ImportSource
      ? { phase }
      : null),
  };

  matchOrInsertSemicolon(parser, context | Context.AllowRegExp);

  return parser.finishNode(node, start);
}

/**
 * Parse binding identifier
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-NameSpaceImport)
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param specifiers Array of import specifiers
 */
function parseImportNamespaceSpecifier(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
): ESTree.ImportNamespaceSpecifier {
  // NameSpaceImport:
  //  * as ImportedBinding

  const { tokenStart } = parser;

  nextToken(parser, context);
  consume(parser, context, Token.AsKeyword);

  // 'import * as class from "foo":'
  if ((parser.getToken() & Token.IsStringOrNumber) === Token.IsStringOrNumber) {
    parser.reportUnexpectedToken();
  }

  return parser.finishNode<ESTree.ImportNamespaceSpecifier>(
    {
      type: "ImportNamespaceSpecifier",
      local: parseRestrictedIdentifier(parser, context, scope),
    },
    tokenStart,
  );
}

/**
 * Parse module specifier
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-ModuleSpecifier)
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseModuleSpecifier(
  parser: Parser,
  context: Context,
): ESTree.StringLiteral {
  // ModuleSpecifier :
  //   StringLiteral
  consume(parser, context, Token.FromKeyword);
  if (parser.getToken() !== Token.StringLiteral)
    parser.report(Errors.InvalidExportImportSource, "Import");

  return parseLiteral<ESTree.StringLiteral>(
    parser,
    context | Context.AllowRegExp,
  );
}

function parseImportSpecifierOrNamedImports(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  specifiers: (
    | ESTree.ImportSpecifier
    | ESTree.ImportDefaultSpecifier
    | ESTree.ImportNamespaceSpecifier
  )[],
): (
  | ESTree.ImportSpecifier
  | ESTree.ImportDefaultSpecifier
  | ESTree.ImportNamespaceSpecifier
)[] {
  // NamedImports :
  //   '{' '}'
  //   '{' ImportsList '}'
  //   '{' ImportsList ',' '}'
  //
  // ImportsList :
  //   ImportSpecifier
  //   ImportsList ',' ImportSpecifier
  //
  // ImportSpecifier :
  //   BindingIdentifier
  //   ModuleExportName 'as' BindingIdentifier
  //
  // ModuleExportName :
  //   IdentifierName
  //   StringLiteral

  nextToken(parser, context);

  while (isModuleExportName(parser.getToken())) {
    let { tokenValue, tokenStart, currentLocation } = parser;
    const start = tokenStart;
    const token = parser.getToken();
    const imported = parseModuleExportName(parser, context);
    let local: ESTree.Identifier;

    if (consumeOpt(parser, context, Token.AsKeyword)) {
      if (
        (parser.getToken() & Token.IsStringOrNumber) ===
          Token.IsStringOrNumber ||
        parser.getToken() === Token.Comma
      ) {
        parser.report(Errors.InvalidKeywordAsAlias);
      } else {
        validateBindingIdentifier(
          parser,
          context,
          BindingKind.Const,
          parser.getToken(),
          0,
        );
        // Only reserved words are reported above, not other tokens
        if (!isValidIdentifier(context, parser.getToken())) {
          parser.reportUnexpectedToken();
        }
      }
      tokenValue = parser.tokenValue;
      tokenStart = parser.tokenStart;
      currentLocation = parser.currentLocation;
      local = parseIdentifier(parser, context);
    } else if (imported.type === "Identifier") {
      // Keywords cannot be bound to themselves, so an import name
      // that is a keyword is a syntax error if it is not followed
      // by the keyword 'as'.
      // See the ImportSpecifier production in ES6 section 15.2.2.
      validateBindingIdentifier(parser, context, BindingKind.Const, token, 0);
      local = parser.cloneIdentifier(imported);
    } else {
      // Expect `import "str" as ...`
      parser.report(
        Errors.ExpectedToken,
        KeywordDescTable[Token.AsKeyword & Token.Type],
      );
    }

    scope?.addBlockName(
      context,
      tokenValue,
      BindingKind.Let,
      tokenStart,
      currentLocation,
    );

    specifiers.push(
      parser.finishNode<ESTree.ImportSpecifier>(
        {
          type: "ImportSpecifier",
          local,
          imported,
        },
        start,
      ),
    );

    if (parser.getToken() !== Token.RightBrace)
      consume(parser, context, Token.Comma);
  }

  consume(parser, context, Token.RightBrace);

  return specifiers;
}

/**
 * Parse import meta declaration
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param meta  ESTree AST node
 */
function parseImportMetaDeclaration(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  start: Location,
): ESTree.ExpressionStatement {
  let expr: ESTree.Expression = parseImportMetaExpression(
    parser,
    context,
    parser.finishNode<ESTree.Identifier>(
      {
        type: "Identifier",
        name: "import",
      },
      start,
    ),
    start,
  );

  /** MemberExpression :
   *   1. PrimaryExpression
   *   2. MemberExpression [ AssignmentExpression ]
   *   3. MemberExpression . IdentifierName
   *   4. MemberExpression TemplateLiteral
   *
   * CallExpression :
   *   1. MemberExpression Arguments
   *   2. CallExpression ImportCall
   *   3. CallExpression Arguments
   *   4. CallExpression [ AssignmentExpression ]
   *   5. CallExpression . IdentifierName
   *   6. CallExpression TemplateLiteral
   *
   *  UpdateExpression ::
   *   ('++' | '--')? LeftHandSideExpression
   *
   */

  expr = parseMemberOrUpdateExpression(
    parser,
    context,
    privateScope,
    expr,
    0,
    0,
    start,
  );

  /** AssignmentExpression :
   *   1. ConditionalExpression
   *   2. LeftHandSideExpression = AssignmentExpression
   */

  expr = parseAssignmentExpression(
    parser,
    context,
    privateScope,
    0,
    0,
    start,
    expr as ESTree.Expression,
  );

  if (parser.getToken() === Token.Comma) {
    expr = parseSequenceExpression(
      parser,
      context,
      privateScope,
      0,
      start,
      expr,
    );
  }

  /**
   * ExpressionStatement[Yield, Await]:
   *  [lookahead ∉ { {, function, async [no LineTerminator here] function, class, let [ }]Expression[+In, ?Yield, ?Await]
   */
  return parseExpressionStatement(parser, context, expr, start);
}

/**
 * Parse dynamic import declaration
 *
 * @see [Link](https://github.com/tc39/proposal-dynamic-import)
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param number
 */
function parseImportCallDeclaration(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  start: Location,
): ESTree.ExpressionStatement {
  let expr: ESTree.Expression = parseImportExpression(
    parser,
    context,
    privateScope,
    /* inGroup */ 0,
    start,
  );

  parser.assignable = AssignmentTargetKind.Invalid;

  /** MemberExpression :
   *   1. PrimaryExpression
   *   2. MemberExpression [ AssignmentExpression ]
   *   3. MemberExpression . IdentifierName
   *   4. MemberExpression TemplateLiteral
   *
   * CallExpression :
   *   1. MemberExpression Arguments
   *   2. CallExpression ImportCall
   *   3. CallExpression Arguments
   *   4. CallExpression [ AssignmentExpression ]
   *   5. CallExpression . IdentifierName
   *   6. CallExpression TemplateLiteral
   *
   *  UpdateExpression ::
   *   ('++' | '--')? LeftHandSideExpression
   *
   */

  expr = parseMemberOrUpdateExpression(
    parser,
    context,
    privateScope,
    expr,
    0,
    0,
    start,
  );

  /** AssignmentExpression :
   *   1. ConditionalExpression
   *   2. LeftHandSideExpression = AssignmentExpression
   */

  expr = parseAssignmentExpression(
    parser,
    context,
    privateScope,
    0,
    0,
    start,
    expr,
  );

  if (parser.getToken() === Token.Comma) {
    expr = parseSequenceExpression(
      parser,
      context,
      privateScope,
      0,
      start,
      expr,
    );
  }

  /**
   * ExpressionStatement[Yield, Await]:
   *  [lookahead ∉ { {, function, async [no LineTerminator here] function, class, let [ }]Expression[+In, ?Yield, ?Await]
   */
  return parseExpressionStatement(parser, context, expr, start);
}

/**
 * Parse export declaration
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-ExportDeclaration)
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseExportDeclaration(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
):
  | ESTree.ExportAllDeclaration
  | ESTree.ExportNamedDeclaration
  | ESTree.ExportDefaultDeclaration {
  // ExportDeclaration:
  //    'export' '*' 'from' ModuleSpecifier ';'
  //    'export' '*' 'as' IdentifierName 'from' ModuleSpecifier ';'
  //    'export' ExportClause ('from' ModuleSpecifier)? ';'
  //    'export' VariableStatement
  //    'export' Declaration
  //    'export' 'default'
  const start = parser.leadingDecorators.decorators.length
    ? parser.leadingDecorators.start!
    : parser.tokenStart;

  // https://tc39.github.io/ecma262/#sec-exports
  nextToken(parser, context | Context.AllowRegExp);

  const { tokenStart: defaultStart, currentLocation: defaultEnd } = parser;
  const isDefaultExport = consumeOpt(
    parser,
    context | Context.AllowRegExp,
    Token.DefaultKeyword,
  );

  if (
    parser.leadingDecorators.decorators.length &&
    parser.getToken() !== Token.ClassKeyword
  ) {
    parser.report(Errors.InvalidLeadingDecorator);
  }

  const specifiers: ESTree.ExportSpecifier[] = [];

  let declaration: ESTree.ExportDeclaration | ESTree.Expression | null = null;
  let source: ESTree.StringLiteral | null = null;
  let attributes: ESTree.ImportAttribute[] = [];

  if (isDefaultExport) {
    // export default HoistableDeclaration[Default]
    // export default ClassDeclaration[Default]
    // export default [lookahead not-in {function, class}] AssignmentExpression[In] ;

    switch (parser.getToken()) {
      // export default HoistableDeclaration[Default]
      case Token.FunctionKeyword: {
        declaration = parseFunctionDeclaration(
          parser,
          context,
          scope,
          undefined,
          1,
          HoistedFunctionFlags.Hoisted,
          0,
          parser.tokenStart,
          Origin.TopLevel,
        );
        break;
      }
      // export default ClassDeclaration[Default]
      // export default  @decl ClassDeclaration[Default]
      case Token.Decorator:
        if (!(parser.features & Features.Decorators)) {
          parser.reportUnexpectedToken();
        }
      // fall through to parseClassDeclaration which handles decorators
      case Token.ClassKeyword:
        declaration = parseClassDeclaration(
          parser,
          context,
          scope,
          undefined,
          HoistedClassFlags.Hoisted,
        );
        break;

      // export default HoistableDeclaration[Default]
      case Token.AsyncKeyword: {
        const { tokenStart } = parser;

        declaration = parseIdentifier(parser, context);

        const { flags } = parser;

        if (
          (flags & Flags.NewLine) === 0 &&
          parser.getToken() === Token.FunctionKeyword
        ) {
          declaration = parseFunctionDeclaration(
            parser,
            context,
            scope,
            undefined,
            1,
            HoistedFunctionFlags.Hoisted,
            1,
            tokenStart,
            Origin.TopLevel,
          );
          break;
        }

        if (parser.getToken() === Token.Arrow) {
          declaration = parseArrowFromIdentifier(
            parser,
            context & ~Context.InGlobal,
            undefined,
            "async",
            declaration,
            0,
            1,
            0,
            tokenStart,
          );
        } else if (
          (flags & Flags.NewLine) === 0 &&
          parser.getToken() === Token.LeftParen
        ) {
          declaration = parseAsyncArrowOrCallExpression(
            parser,
            context,
            undefined,
            declaration,
            1,
            BindingKind.ArgumentList,
            flags,
            tokenStart,
          );
          declaration = parseMemberOrUpdateExpression(
            parser,
            context,
            undefined,
            declaration,
            0,
            0,
            tokenStart,
          );
          declaration = parseAssignmentExpression(
            parser,
            context,
            undefined,
            0,
            0,
            tokenStart,
            declaration as any,
          );
        } else if (
          (flags & Flags.NewLine) === 0 &&
          isValidIdentifier(context, parser.getToken())
        ) {
          // `export default async x => {}`, checked like any other `async x => {}`
          declaration = parseAsyncArrowAfterIdent(
            parser,
            context,
            undefined,
            /* assignable */ 1,
            tokenStart,
          );
        } else {
          // `async` is an identifier reference here, e.g. `export default async + 1;`
          parser.assignable = AssignmentTargetKind.Simple;
          declaration = parseMemberOrUpdateExpression(
            parser,
            context,
            undefined,
            declaration,
            0,
            0,
            tokenStart,
          );
          declaration = parseAssignmentExpression(
            parser,
            context,
            undefined,
            0,
            0,
            tokenStart,
            declaration as any,
          );
        }

        matchOrInsertSemicolon(parser, context | Context.AllowRegExp);
        break;
      }

      default:
        // export default [lookahead ∉ {function, class}] AssignmentExpression[In] ;
        declaration = parseExpression(
          parser,
          context,
          undefined,
          1,
          0,
          parser.tokenStart,
        );
        matchOrInsertSemicolon(parser, context | Context.AllowRegExp);
    }

    // See: https://www.ecma-international.org/ecma-262/9.0/index.html#sec-exports-static-semantics-exportednames
    if (scope)
      parser.declareUnboundVariable("default", defaultStart, defaultEnd);

    return parser.finishNode<ESTree.ExportDefaultDeclaration>(
      {
        type: "ExportDefaultDeclaration",
        declaration,
      },
      start,
    );
  }

  switch (parser.getToken()) {
    case Token.Multiply: {
      //
      // 'export' '*' 'as' ModuleExportName 'from' ModuleSpecifier ';'
      //
      // See: https://github.com/tc39/ecma262/pull/1174
      nextToken(parser, context); // Skips: '*'

      let exported: ESTree.Identifier | ESTree.StringLiteral | null = null;
      const isNamedDeclaration = consumeOpt(parser, context, Token.AsKeyword);

      if (isNamedDeclaration) {
        if (scope)
          parser.declareUnboundVariable(
            parser.tokenValue,
            parser.tokenStart,
            parser.currentLocation,
          );
        exported = parseModuleExportName(parser, context);
      }

      consume(parser, context, Token.FromKeyword);

      if (parser.getToken() !== Token.StringLiteral)
        parser.report(Errors.InvalidExportImportSource, "Export");

      source = parseLiteral<ESTree.StringLiteral>(
        parser,
        context | Context.AllowRegExp,
      );

      const attributes = parseImportAttributes(parser, context);

      const node: ESTree.ExportAllDeclaration = {
        type: "ExportAllDeclaration",
        source,
        exported,
        attributes,
      };

      matchOrInsertSemicolon(parser, context | Context.AllowRegExp);

      return parser.finishNode(node, start);
    }
    case Token.LeftBrace: {
      // ExportClause :
      //   '{' '}'
      //   '{' ExportsList '}'
      //   '{' ExportsList ',' '}'
      //
      // ExportsList :
      //   ExportSpecifier
      //   ExportsList ',' ExportSpecifier
      //
      // ExportSpecifier :
      //   ModuleExportName
      //   ModuleExportName 'as' ModuleExportName
      //
      // ModuleExportName :
      //   IdentifierName
      //   StringLiteral

      nextToken(parser, context); // Skips: '{'

      type ExportedName = [name: string, start: Location, end: Location];
      const tmpExportedNames: ExportedName[] = [];
      const tmpExportedBindings: ExportedName[] = [];
      let hasLiteralLocal: 0 | 1 = 0;
      let reservedLocal: [Location, Location] | undefined;

      while (isModuleExportName(parser.getToken())) {
        const { tokenStart, tokenValue } = parser;
        const localToken = parser.getToken();
        const localEnd = parser.currentLocation;
        const local = parseModuleExportName(parser, context);
        if (local.type === "Literal") {
          hasLiteralLocal = 1;
        } else if (isReservedInModule(localToken)) {
          // Without `from` the local name refers to a binding, so it can't be a reserved word, `export { if }`
          reservedLocal ??= [tokenStart, localEnd];
        }

        let exported: ESTree.Identifier | ESTree.StringLiteral | null;

        if (parser.getToken() === Token.AsKeyword) {
          nextToken(parser, context);
          if (!isModuleExportName(parser.getToken())) {
            parser.report(Errors.InvalidKeywordAsAlias);
          }
          if (scope) {
            tmpExportedNames.push([
              parser.tokenValue,
              parser.tokenStart,
              parser.currentLocation,
            ]);
            tmpExportedBindings.push([tokenValue, tokenStart, localEnd]);
          }
          exported = parseModuleExportName(parser, context);
        } else {
          if (scope) {
            tmpExportedNames.push([tokenValue, tokenStart, localEnd]);
            tmpExportedBindings.push([tokenValue, tokenStart, localEnd]);
          }
          exported =
            local.type === "Literal"
              ? parser.cloneStringLiteral(local)
              : parser.cloneIdentifier(local);
        }

        specifiers.push(
          parser.finishNode<ESTree.ExportSpecifier>(
            {
              type: "ExportSpecifier",
              local,
              exported,
            },
            tokenStart,
          ),
        );

        if (parser.getToken() !== Token.RightBrace)
          consume(parser, context, Token.Comma);
      }

      // The semicolon can be omitted before a line break, so a regular expression can follow `export {}`
      consume(parser, context | Context.AllowRegExp, Token.RightBrace);

      if (consumeOpt(parser, context, Token.FromKeyword)) {
        //  The left hand side can't be a keyword where there is no
        // 'from' keyword since it references a local binding.
        if (parser.getToken() !== Token.StringLiteral)
          parser.report(Errors.InvalidExportImportSource, "Export");

        source = parseLiteral<ESTree.StringLiteral>(
          parser,
          context | Context.AllowRegExp,
        );

        attributes = parseImportAttributes(parser, context);

        if (scope) {
          tmpExportedNames.forEach((n) => parser.declareUnboundVariable(...n));
        }
      } else {
        if (hasLiteralLocal) {
          parser.report(Errors.InvalidExportReference);
        }

        if (reservedLocal)
          throw new ParseError(
            reservedLocal[0],
            reservedLocal[1],
            Errors.InvalidExportReservedWord,
          );

        if (scope) {
          tmpExportedNames.forEach((n) => parser.declareUnboundVariable(...n));
          tmpExportedBindings.forEach((b) => parser.addBindingToExports(...b));
        }
      }

      matchOrInsertSemicolon(parser, context | Context.AllowRegExp);

      break;
    }

    case Token.Decorator:
      if (!(parser.features & Features.Decorators)) {
        parser.report(Errors.UnexpectedToken, "@");
      }
    // fall through to parseClassDeclaration which handles decorators
    case Token.ClassKeyword:
      declaration = parseClassDeclaration(
        parser,
        context,
        scope,
        undefined,
        HoistedClassFlags.Export,
      );
      break;
    case Token.FunctionKeyword:
      declaration = parseFunctionDeclaration(
        parser,
        context,
        scope,
        undefined,
        1,
        HoistedFunctionFlags.Export,
        0,
        parser.tokenStart,
        Origin.TopLevel,
      );
      break;

    case Token.LetKeyword:
      declaration = parseLexicalDeclaration(
        parser,
        context,
        scope,
        undefined,
        BindingKind.Let,
        Origin.Export,
      );
      break;
    case Token.ConstKeyword:
      declaration = parseLexicalDeclaration(
        parser,
        context,
        scope,
        undefined,
        BindingKind.Const,
        Origin.Export,
      );
      break;
    case Token.VarKeyword:
      declaration = parseVariableStatement(
        parser,
        context,
        scope,
        undefined,
        Origin.Export,
      );
      break;
    case Token.AsyncKeyword: {
      const { tokenStart } = parser;

      nextToken(parser, context);

      if (
        (parser.flags & Flags.NewLine) === 0 &&
        parser.getToken() === Token.FunctionKeyword
      ) {
        declaration = parseFunctionDeclaration(
          parser,
          context,
          scope,
          undefined,
          1,
          HoistedFunctionFlags.Export,
          1,
          tokenStart,
          Origin.TopLevel,
        );
        break;
      }
    }
    // falls through
    default:
      parser.reportUnexpectedToken();
  }

  const node: ESTree.ExportNamedDeclaration = {
    type: "ExportNamedDeclaration",
    declaration,
    specifiers,
    source,
    attributes: attributes,
  };

  return parser.finishNode(node, start);
}

/**
 * Parses an expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param canAssign
 * @param inGroup
 * @param start
 * @param origin
 */
function parseExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  canAssign: 0 | 1,
  inGroup: 0 | 1,
  start: Location,
  origin: Origin = Origin.None,
): ESTree.Expression {
  // Expression ::
  //   AssignmentExpression
  //   Expression ',' AssignmentExpression

  let expr = parsePrimaryExpression(
    parser,
    context,
    privateScope,
    BindingKind.Empty,
    0,
    canAssign,
    inGroup,
    1,
    start,
    origin,
    context & Context.DisallowIn ? 0 : 1,
  );

  expr = parseMemberOrUpdateExpression(
    parser,
    context,
    privateScope,
    expr,
    inGroup,
    0,
    start,
  );

  return parseAssignmentExpression(
    parser,
    context,
    privateScope,
    inGroup,
    0,
    start,
    expr,
  );
}

/**
 * Parse sequence expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param expr ESTree AST node
 */
function parseSequenceExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
  start: Location,
  expr: ESTree.AssignmentExpression | ESTree.Expression,
): ESTree.SequenceExpression {
  // Expression ::
  //   AssignmentExpression
  //   Expression ',' AssignmentExpression
  const expressions: ESTree.Expression[] = [expr];
  while (consumeOpt(parser, context | Context.AllowRegExp, Token.Comma)) {
    expressions.push(
      parseExpression(
        parser,
        context,
        privateScope,
        1,
        inGroup,
        parser.tokenStart,
      ),
    );
  }

  return parser.finishNode<ESTree.SequenceExpression>(
    {
      type: "SequenceExpression",
      expressions,
    },
    start,
  );
}

/**
 * Parse expression or sequence expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param canAssign
 */
function parseExpressions(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
  canAssign: 0 | 1,
  start: Location,
): ESTree.SequenceExpression | ESTree.Expression {
  const expr = parseExpression(
    parser,
    context,
    privateScope,
    canAssign,
    inGroup,
    start,
  );
  return parser.getToken() === Token.Comma
    ? parseSequenceExpression(
        parser,
        context,
        privateScope,
        inGroup,
        start,
        expr,
      )
    : expr;
}

/**
 * Parse assignment expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param inGroup
 * @param isPattern
 * @param start
 * @param left ESTree AST node
 */
function parseAssignmentExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
  isPattern: 0 | 1,
  start: Location,
  left: ESTree.Expression | null,
): ESTree.Expression {
  /**
   * AssignmentExpression ::
   *   ConditionalExpression
   *   ArrowFunction
   *   AsyncArrowFunction
   *   YieldExpression
   *   LeftHandSideExpression AssignmentOperator AssignmentExpression
   */

  const token = parser.getToken();

  if ((token & Token.IsAssignOp) === Token.IsAssignOp) {
    // Point at the target, not at the operator
    if (parser.assignable & AssignmentTargetKind.Invalid) {
      throw new ParseError(start, parser.startPosition, Errors.CantAssignTo);
    }
    // B.3.9
    // ||=, &&=, and ??= ignores WebCompat left side
    if (
      (token & Token.IsLogical) === Token.IsLogical &&
      parser.assignable & AssignmentTargetKind.WebCompat
    ) {
      throw new ParseError(start, parser.startPosition, Errors.CantAssignTo);
    }
    if (
      (!isPattern &&
        token === Token.Assign &&
        ((left as ESTree.Expression).type as string) === "ArrayExpression") ||
      ((left as ESTree.Expression).type as string) === "ObjectExpression"
    ) {
      reinterpretToPattern(parser, left!);
    }

    // An enclosing pattern reports the call, not the whole assignment, `[f() = 1] = c`
    const callRange: [Location, Location] | null =
      parser.assignable & AssignmentTargetKind.WebCompat
        ? [start, parser.startPosition]
        : null;

    nextToken(parser, context | Context.AllowRegExp);

    const right = parseExpression(
      parser,
      context,
      privateScope,
      1,
      inGroup,
      parser.tokenStart,
    );

    parser.assignable = AssignmentTargetKind.Invalid;
    if (callRange) parser.invalidTargetRange = callRange;

    return parser.finishNode(
      isPattern
        ? {
            type: "AssignmentPattern",
            left,
            right,
          }
        : ({
            type: "AssignmentExpression",
            left,
            operator: KeywordDescTable[token & Token.Type],
            right,
          } as any),
      start,
    );
  }

  /** Binary expression
   *
   * https://tc39.github.io/ecma262/#sec-multiplicative-operators
   *
   */
  if ((token & Token.IsBinaryOp) === Token.IsBinaryOp) {
    // We start using the binary expression parser for Precedence >= 4 only!
    left = parseBinaryExpression(
      parser,
      context,
      privateScope,
      inGroup,
      start,
      4,
      token,
      left as ESTree.Expression,
    );
  }

  /**
   * Conditional expression
   * https://tc39.github.io/ecma262/#prod-ConditionalExpression
   *
   */
  if (consumeOpt(parser, context | Context.AllowRegExp, Token.QuestionMark)) {
    left = parseConditionalExpression(
      parser,
      context,
      privateScope,
      left as ESTree.Expression,
      start,
      inGroup,
    );
  }

  return left as ESTree.Expression;
}

/**
 * Parse assignment expression or assignment pattern
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param inGroup
 * @param isPattern
 * @param start
 * @param left
 */
function parseAssignmentExpressionOrPattern(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
  isPattern: 0 | 1,
  start: Location,
  left: any,
): ESTree.AssignmentPattern | ESTree.AssignmentExpression {
  const token = parser.getToken();

  // The value must be a valid target, `({a: {}?.b = 1})` and `({[k]: this = 1})` are not
  if (parser.assignable & AssignmentTargetKind.Invalid) {
    throw new ParseError(start, parser.startPosition, Errors.CantAssignTo);
  }
  // ||=, &&=, and ??= ignores WebCompat left side
  if (
    (token & Token.IsLogical) === Token.IsLogical &&
    parser.assignable & AssignmentTargetKind.WebCompat
  ) {
    throw new ParseError(start, parser.startPosition, Errors.CantAssignTo);
  }

  // An enclosing pattern reports the call, not the whole assignment, `({a: {}() = 1} = c)`
  const callRange: [Location, Location] | null =
    parser.assignable & AssignmentTargetKind.WebCompat
      ? [start, parser.startPosition]
      : null;

  nextToken(parser, context | Context.AllowRegExp);

  const right = parseExpression(
    parser,
    context,
    privateScope,
    1,
    inGroup,
    parser.tokenStart,
  );

  if (callRange) parser.invalidTargetRange = callRange;

  left = parser.finishNode(
    isPattern
      ? ({
          type: "AssignmentPattern",
          left,
          right,
        } as ESTree.AssignmentPattern)
      : ({
          type: "AssignmentExpression",
          left,
          operator: KeywordDescTable[token & Token.Type],
          right,
        } as ESTree.AssignmentExpression),
    start,
  );

  parser.assignable = AssignmentTargetKind.Invalid;

  return left;
}

/**
 * Parse conditional expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param test ESTree AST node
 * @param inGroup
 */
function parseConditionalExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  test: ESTree.Expression,
  start: Location,
  inGroup: 0 | 1,
): ESTree.ConditionalExpression {
  // ConditionalExpression ::
  //   LogicalOrExpression
  //   LogicalOrExpression '?' AssignmentExpression ':' AssignmentExpression
  const consequent = parseExpression(
    parser,
    (context | Context.DisallowIn) ^ Context.DisallowIn,
    privateScope,
    1,
    inGroup,
    parser.tokenStart,
  );
  consume(parser, context | Context.AllowRegExp, Token.Colon);
  parser.assignable = AssignmentTargetKind.Simple;
  // In parsing the first assignment expression in conditional
  // expressions we always accept the 'in' keyword; see ECMA-262,
  // section 11.12, page 58.
  const alternate = parseExpression(
    parser,
    context,
    privateScope,
    1,
    inGroup,
    parser.tokenStart,
  );
  parser.assignable = AssignmentTargetKind.Invalid;
  return parser.finishNode<ESTree.ConditionalExpression>(
    {
      type: "ConditionalExpression",
      test,
      consequent,
      alternate,
    },
    start,
  );
}

/**
 * Parses binary and unary expressions recursively
 * based on the precedence of the operators encountered.
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param minPrecedence The precedence of the last binary expression parsed
 * @param left ESTree AST node
 */
function parseBinaryExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
  start: Location,
  minPrecedence: number,
  operator: Token,
  left: ESTree.Expression,
): ESTree.Expression {
  // A `yield` expression without an operand or an unparenthesized arrow function can not
  // be extended by a binary operator. After a line break the operator can only start a
  // new statement through ASI, so stop before it.
  if (parser.noContinuationAt === parser.tokenIndex) return left;

  const bit = -((context & Context.DisallowIn) > 0) & Token.InKeyword;
  let t: Token;
  let precedence: number;

  parser.assignable = AssignmentTargetKind.Invalid;

  while (parser.getToken() & Token.IsBinaryOp) {
    t = parser.getToken();
    precedence = t & Token.Precedence;

    if (
      (t & Token.IsLogical && operator & Token.IsCoalesce) ||
      (operator & Token.IsLogical && t & Token.IsCoalesce)
    ) {
      parser.report(Errors.InvalidCoalescing);
    }

    // 0 precedence will terminate binary expression parsing

    if (
      precedence +
        (((t === Token.Exponentiation) as any) << 8) -
        (((bit === t) as any) << 12) <=
      minPrecedence
    )
      break;
    nextToken(parser, context | Context.AllowRegExp);

    left = parser.finishNode(
      {
        type:
          t & Token.IsLogical || t & Token.IsCoalesce
            ? "LogicalExpression"
            : "BinaryExpression",
        left,
        right: parseBinaryExpression(
          parser,
          context,
          privateScope,
          inGroup,
          parser.tokenStart,
          precedence,
          t,
          parseLeftHandSideExpression(
            parser,
            context,
            privateScope,
            0,
            inGroup,
            1,
            (context & Context.DisallowIn) === 0 &&
              (Token.InKeyword & Token.Precedence) > precedence
              ? 1
              : 0,
          ),
        ),
        operator: KeywordDescTable[t & Token.Type],
      } as ESTree.BinaryExpression | ESTree.LogicalExpression,
      start,
    );
  }

  // Report from the outermost call (the callers pass 4, the operands a real
  // precedence), so the error covers the whole target of `a + b = 1`
  if (minPrecedence === 4 && parser.getToken() === Token.Assign) {
    throw new ParseError(start, parser.startPosition, Errors.CantAssignTo);
  }

  return left;
}

/**
 * Parses unary expression
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseUnaryExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  isLHS: 0 | 1,
  inGroup: 0 | 1,
): ESTree.UnaryExpression {
  /**
   *  UnaryExpression ::
   *      1) UpdateExpression
   *      2) delete UnaryExpression
   *      3) void UnaryExpression
   *      4) typeof UnaryExpression
   *      5) + UnaryExpression
   *      6) - UnaryExpression
   *      7) ~ UnaryExpression
   *      8) ! UnaryExpression
   *      9) AwaitExpression
   */
  if (!isLHS) parser.report(Errors.Unexpected);
  const { tokenStart } = parser;
  const unaryOperator = parser.getToken();
  nextToken(parser, context | Context.AllowRegExp);
  const arg = parseLeftHandSideExpression(
    parser,
    context,
    privateScope,
    0,
    inGroup,
    1,
  );
  if (parser.getToken() === Token.Exponentiation)
    parser.report(Errors.InvalidExponentiationLHS);
  if (context & Context.Strict && unaryOperator === Token.DeleteKeyword) {
    // The early errors also apply through parentheses (kept with `preserveParens`)
    // and to an optional chain that ends with a private name (`delete a?.#x`)
    let target = arg as ESTree.Expression | ESTree.ParenthesizedExpression;
    while (
      target.type === "ParenthesizedExpression" ||
      target.type === "ChainExpression"
    ) {
      target = target.expression;
    }
    if (target.type === "Identifier") {
      parser.report(Errors.StrictDelete);
      // Prohibit delete of private class elements
    } else if (isPropertyWithPrivateFieldKey(target)) {
      parser.report(Errors.DeletePrivateField);
    }
  }

  parser.assignable = AssignmentTargetKind.Invalid;

  return parser.finishNode<ESTree.UnaryExpression>(
    {
      type: "UnaryExpression",
      operator: KeywordDescTable[
        unaryOperator & Token.Type
      ] as ESTree.UnaryOperator,
      argument: arg,
      prefix: true,
    },
    tokenStart,
  );
}

/**
 * Parse async expression
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseAsyncExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
  isLHS: 0 | 1,
  canAssign: 0 | 1,
  inNew: 0 | 1,
  start: Location,
):
  | ESTree.FunctionExpression
  | ESTree.ArrowFunctionExpression
  | ESTree.CallExpression
  | ESTree.Identifier {
  const token = parser.getToken();
  const expr = parseIdentifier(parser, context);
  const { flags } = parser;

  if ((flags & Flags.NewLine) === 0) {
    // async function ...
    if (parser.getToken() === Token.FunctionKeyword) {
      return parseFunctionExpression(
        parser,
        context,
        privateScope,
        /* isAsync */ 1,
        inGroup,
        start,
      );
    }

    // async Identifier => ...
    if (isValidIdentifier(context, parser.getToken())) {
      if (!isLHS) parser.report(Errors.Unexpected);
      if ((parser.getToken() & Token.FutureReserved) === Token.FutureReserved) {
        parser.flags |= Flags.HasStrictReserved;
      }
      return parseAsyncArrowAfterIdent(
        parser,
        context,
        privateScope,
        canAssign,
        start,
      );
    }
  }

  // async (...) => ...
  if (!inNew && parser.getToken() === Token.LeftParen) {
    return parseAsyncArrowOrCallExpression(
      parser,
      context,
      privateScope,
      expr,
      canAssign,
      BindingKind.ArgumentList,
      flags,
      start,
    );
  }

  if (parser.getToken() === Token.Arrow) {
    classifyIdentifier(parser, context, token);
    if (inNew) parser.report(Errors.InvalidAsyncArrow);
    return parseArrowFromIdentifier(
      parser,
      context,
      privateScope,
      parser.tokenValue,
      expr,
      inNew,
      canAssign,
      0,
      start,
    );
  }

  parser.assignable = AssignmentTargetKind.Simple;
  return expr;
}

/**
 * Parse yield expression
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseYieldExpressionOrIdentifier(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
  canAssign: 0 | 1,
  start: Location,
): ESTree.YieldExpression | ESTree.Identifier | ESTree.ArrowFunctionExpression {
  // YieldExpression[In] :
  //     yield
  //     yield [no LineTerminator here] AssignmentExpression[?In, Yield]
  //     yield [no LineTerminator here] * AssignmentExpression[?In, Yield]

  if (inGroup) {
    if ((parser.destructible & DestructuringKind.Yield) === 0) {
      parser.firstYieldLocation ??= { start, end: parser.currentLocation };
    }
    parser.destructible |= DestructuringKind.Yield;
  }
  if (context & Context.InYieldContext) {
    nextToken(parser, context | Context.AllowRegExp);
    if (context & Context.InArgumentList)
      throw new ParseError(
        start,
        parser.startPosition,
        Errors.YieldInParameter,
      );
    if (!canAssign)
      throw new ParseError(start, parser.startPosition, Errors.CantAssignTo);
    if (parser.getToken() === Token.QuestionMark)
      parser.report(Errors.InvalidTernaryYield);

    let argument: ESTree.Expression | null = null;
    let delegate = false; // yield*
    // In a for head `in` is not an operator, it ends the initializer (`for (var x = yield in y)`)
    const endsBeforeIn =
      (context & Context.DisallowIn) !== 0 &&
      parser.getToken() === Token.InKeyword;

    if ((parser.flags & Flags.NewLine) === 0) {
      delegate = consumeOpt(
        parser,
        context | Context.AllowRegExp,
        Token.Multiply,
      );
      // A private name can start the operand as the left side of a brand check (`yield #x in obj`)
      if (
        (!endsBeforeIn &&
          parser.getToken() & (Token.Contextual | Token.IsExpressionStart)) ||
        parser.getToken() === Token.PrivateField ||
        delegate
      ) {
        argument = parseExpression(
          parser,
          context,
          privateScope,
          1,
          0,
          parser.tokenStart,
        );
      }
    } else if (parser.getToken() === Token.Multiply) {
      parser.reportUnexpectedToken();
    }

    // A YieldExpression is a complete AssignmentExpression, so a member access, call, tagged template or binary
    // operator can't continue it. Without an operand, such a token on the same line is an error (`yield.x`,
    // `yield > 1`). After a line break it can only start a new statement through ASI (`yield\n(x)` is
    // `yield; (x)`), so the caller must stop before it.
    if (
      parser.getToken() &
      (Token.IsMemberOrCallExpression | Token.IsBinaryOp)
    ) {
      if (
        argument === null &&
        (parser.flags & Flags.NewLine) === 0 &&
        !endsBeforeIn
      ) {
        parser.reportUnexpectedToken();
      }
      parser.noContinuationAt = parser.tokenIndex;
    }

    parser.assignable = AssignmentTargetKind.Invalid;

    return parser.finishNode<ESTree.YieldExpression>(
      {
        type: "YieldExpression",
        argument,
        delegate,
      },
      start,
    );
  }

  if (context & Context.Strict)
    parser.report(Errors.DisallowedInContext, "yield");

  return parseIdentifierOrArrow(parser, context, privateScope, 0, canAssign);
}

/**
 * Parse await expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param inNew
 * @param isLHS
 */
function parseAwaitExpressionOrIdentifier(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inNew: 0 | 1,
  isLHS: 0 | 1,
  inGroup: 0 | 1,
  canAssign: 0 | 1,
  start: Location,
): ESTree.IdentifierOrExpression | ESTree.AwaitExpression {
  if (inGroup) {
    if ((parser.destructible & DestructuringKind.Await) === 0) {
      parser.firstAwaitLocation ??= { start, end: parser.currentLocation };
    }
    parser.destructible |= DestructuringKind.Await;
  }
  if (context & Context.InStaticBlock)
    parser.report(Errors.InvalidAwaitInStaticBlock);

  // An escaped "await" can only be an identifier, never an await expression.
  const isEscaped = (parser.getToken() & Token.IsEscaped) !== 0;

  // "await" can only start an await expression where await expressions are allowed. Anywhere else it is a
  // plain identifier, so a "/" after it is a division operator and not the start of a regular expression.
  const allowRegExp: 0 | 1 =
    !isEscaped && context & (Context.InAwaitContext | Context.Module) ? 1 : 0;

  // Peek next Token first;
  const possibleIdentifierOrArrowFunc = parseIdentifierOrArrow(
    parser,
    context,
    privateScope,
    allowRegExp,
    canAssign,
  );

  // If got an arrow function, or token after "await" is not an expression.
  // Strict mode reserved words such as `static` are not flagged as expression starts, but "await" before them is
  // still the await keyword. In strict mode the error is then reported at the reserved word.
  const isIdentifier =
    isEscaped ||
    possibleIdentifierOrArrowFunc.type === "ArrowFunctionExpression" ||
    ((parser.getToken() & Token.IsExpressionStart) === 0 &&
      (parser.getToken() & Token.FutureReserved) !== Token.FutureReserved);

  if (isIdentifier) {
    if (context & Context.InAwaitContext)
      throw new ParseError(
        start,
        parser.startPosition,
        Errors.InvalidAwaitAsIdentifier,
      );
    if (context & Context.Module)
      throw new ParseError(
        start,
        parser.startPosition,
        Errors.AwaitIdentInModuleOrAsyncFunc,
      );

    // "await" can be identifier out of async func.
    return possibleIdentifierOrArrowFunc;
  }

  // "await" is start of await expression.
  if (
    context & Context.InArgumentList &&
    (context & (Context.InAwaitContext | Context.Module) ||
      parser.getToken() & Token.IsIdentifier)
  ) {
    throw new ParseError(start, parser.startPosition, Errors.AwaitInParameter);
  }

  // await expression is only allowed in async func or at module top level.
  if (
    context & Context.InAwaitContext ||
    (context & Context.Module && context & Context.InGlobal)
  ) {
    // An AwaitExpression is neither a MemberExpression (`new await x`) nor a LeftHandSideExpression (`extends await x`)
    if (inNew || !isLHS)
      throw new ParseError(start, parser.startPosition, Errors.Unexpected);

    const argument = parseLeftHandSideExpression(
      parser,
      context,
      privateScope,
      0,
      0,
      1,
    );

    if (parser.getToken() === Token.Exponentiation)
      parser.report(Errors.InvalidExponentiationLHS);

    parser.assignable = AssignmentTargetKind.Invalid;

    return parser.finishNode<ESTree.AwaitExpression>(
      {
        type: "AwaitExpression",
        argument,
      },
      start,
    );
  }

  if (context & Context.Module)
    throw new ParseError(start, parser.startPosition, Errors.AwaitOutsideAsync);
  // Fallback to identifier in script mode
  return possibleIdentifierOrArrowFunc;
}

/**
 * Parses function body
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope Scope object | null
 * @param origin Binding origin
 * @param funcNameToken
 * @param functionScope
 * @param origin
 */
function parseFunctionBody(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  funcNameToken: Token | undefined,
  functionScope: Scope | undefined,
  origin: Origin = Origin.None,
): ESTree.BlockStatement {
  const { tokenStart } = parser;

  // A "use strict" directive only applies to this body. The token after the closing `}`
  // belongs to the enclosing code, so it is scanned with the enclosing strictness.
  const enclosingStrict = context & Context.Strict;

  // Pending legacy-octal errors belong to the enclosing code unit, not to this body.
  parser.flags &= ~(Flags.Octal | Flags.EightAndNine);

  consume(parser, context | Context.AllowRegExp, Token.LeftBrace);

  const body: ESTree.Statement[] = [];

  // A function body is a function boundary. Yield/await recorded while parsing it
  // belong to this body, not to an enclosing parameter list, and yield/await
  // recorded by an enclosing parameter list before this body must survive it.
  const previousAwaitYield =
    parser.destructible & (DestructuringKind.Yield | DestructuringKind.Await);
  const previousFirstAwaitLocation = parser.firstAwaitLocation;
  const previousFirstYieldLocation = parser.firstYieldLocation;
  parser.destructible &= ~(DestructuringKind.Yield | DestructuringKind.Await);
  parser.firstAwaitLocation = null;
  parser.firstYieldLocation = null;

  if (parser.getToken() !== Token.RightBrace) {
    while (parser.getToken() === Token.StringLiteral) {
      const { index, tokenStart, tokenIndex, tokenValue } = parser;
      const token = parser.getToken();
      const expr = parseLiteral<ESTree.StringLiteral>(parser, context);
      if (isValidStrictMode(parser, index, tokenIndex, tokenValue)) {
        context |= Context.Strict;
        rescanEscapedWord(parser, context);
        // TC39 deemed "use strict" directives to be an error when occurring
        // in the body of a function with non-simple parameter list, on
        // 29/7/2015. https://goo.gl/ueA7Ln
        if (parser.flags & Flags.NonSimpleParameterList) {
          throw new ParseError(
            tokenStart,
            parser.currentLocation,
            Errors.IllegalUseStrict,
          );
        }

        if (parser.flags & Flags.Octal) {
          throw new ParseError(
            tokenStart,
            parser.currentLocation,
            Errors.StrictOctalLiteral,
          );
        }

        if (parser.flags & Flags.EightAndNine) {
          throw new ParseError(
            tokenStart,
            parser.currentLocation,
            Errors.StrictEightAndNine,
          );
        }

        functionScope?.reportScopeError();
      }
      const statement = parseDirective(
        parser,
        context,
        privateScope,
        expr,
        token,
        tokenStart,
      );
      body.push(statement);
      // The directive prologue ends at the first statement that isn't just a string literal
      if (statement.expression !== expr) break;
    }
    if (context & Context.Strict) {
      if (funcNameToken) {
        if (
          (funcNameToken & Token.IsEvalOrArguments) ===
          Token.IsEvalOrArguments
        ) {
          parser.report(Errors.StrictEvalArguments);
        }
        if ((funcNameToken & Token.FutureReserved) === Token.FutureReserved) {
          parser.report(Errors.StrictFunctionName);
        }
      }
      if (parser.flags & Flags.StrictEvalArguments)
        parser.report(Errors.StrictEvalArguments);
      if (parser.flags & Flags.HasStrictReserved) {
        if (parser.strictReservedRange) {
          throw new ParseError(
            parser.strictReservedRange[0],
            parser.strictReservedRange[1],
            Errors.UnexpectedStrictReserved,
          );
        }
        parser.report(Errors.UnexpectedStrictReserved);
      }
    }
  }

  parser.flags =
    (parser.flags |
      Flags.StrictEvalArguments |
      Flags.HasStrictReserved |
      Flags.Octal |
      Flags.EightAndNine) ^
    (Flags.StrictEvalArguments |
      Flags.HasStrictReserved |
      Flags.Octal |
      Flags.EightAndNine);
  // Don't let the range of these parameters leak into a later function
  parser.strictReservedRange = null;

  while (parser.getToken() !== Token.RightBrace) {
    body.push(
      parseStatementListItem(
        parser,
        context,
        scope,
        privateScope,
        {},
        Origin.TopLevel,
      ) as ESTree.Statement,
    );
  }

  parser.destructible =
    (parser.destructible &
      ~(DestructuringKind.Yield | DestructuringKind.Await)) |
    previousAwaitYield;
  parser.firstAwaitLocation = previousFirstAwaitLocation;
  parser.firstYieldLocation = previousFirstYieldLocation;

  context = (context & ~Context.Strict) | enclosingStrict;

  consume(
    parser,
    origin & (Origin.Arrow | Origin.Declaration)
      ? context | Context.AllowRegExp
      : context,
    Token.RightBrace,
  );

  parser.flags &= ~(
    Flags.NonSimpleParameterList |
    Flags.Octal |
    Flags.EightAndNine
  );

  return parser.finishNode<ESTree.BlockStatement>(
    {
      type: "BlockStatement",
      body,
    },
    tokenStart,
  );
}

/**
 * Parse super expression
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseSuperExpression(parser: Parser, context: Context): ESTree.Super {
  const { tokenStart } = parser;
  nextToken(parser, context);

  switch (parser.getToken()) {
    case Token.QuestionMarkPeriod:
      parser.report(Errors.OptionalChainingNoSuper);
    case Token.LeftParen: {
      // The super property has to be within a class constructor
      if ((context & Context.SuperCall) === 0)
        parser.report(Errors.SuperNoConstructor);
      parser.assignable = AssignmentTargetKind.Invalid;
      break;
    }
    case Token.LeftBracket:
    case Token.Period: {
      // super() is only allowed in derived constructor
      if ((context & Context.SuperProperty) === 0)
        parser.report(Errors.InvalidSuperProperty);
      parser.assignable = AssignmentTargetKind.Simple;
      break;
    }
    default:
      throw new ParseError(
        tokenStart,
        parser.startPosition,
        Errors.UnexpectedToken,
        "super",
      );
  }

  return parser.finishNode<ESTree.Super>({ type: "Super" }, tokenStart);
}

/**
 * Parses left hand side
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param canAssign
 */
function parseLeftHandSideExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  canAssign: 0 | 1,
  inGroup: 0 | 1,
  isLHS: 0 | 1,
  allowPrivateId: 0 | 1 = 0,
): ESTree.Expression {
  // LeftHandSideExpression ::
  //   (PrimaryExpression | MemberExpression) ...

  const start = parser.tokenStart;
  const expression = parsePrimaryExpression(
    parser,
    context,
    privateScope,
    BindingKind.Empty,
    0,
    canAssign,
    inGroup,
    isLHS,
    start,
    Origin.None,
    allowPrivateId,
  );

  return parseMemberOrUpdateExpression(
    parser,
    context,
    privateScope,
    expression,
    inGroup,
    0,
    start,
    isLHS,
  );
}

/**
 * Parse update expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param inNew
 * @param start
 */
function parseUpdateExpression(
  parser: Parser,
  context: Context,
  expr: ESTree.Expression,
  start: Location,
) {
  // An array or object literal nested in another literal is still marked assignable, because it may become a
  // destructuring pattern, but it can never be the operand of `++` or `--`.
  if (
    parser.assignable & AssignmentTargetKind.Invalid ||
    expr.type === "ArrayExpression" ||
    expr.type === "ObjectExpression"
  ) {
    parser.report(Errors.InvalidIncDecTarget);
  }

  const token = parser.getToken();

  nextToken(parser, context);

  // `a++` can not be extended by a member access, call or tagged template, and neither can
  // an expression that ends with it, such as `-a++` or `await a++`.
  if (
    (parser.getToken() & Token.IsMemberOrCallExpression) ===
    Token.IsMemberOrCallExpression
  ) {
    parser.noContinuationAt = parser.tokenIndex;
  }

  parser.assignable = AssignmentTargetKind.Invalid;

  return parser.finishNode<ESTree.UpdateExpression>(
    {
      type: "UpdateExpression",
      argument: expr,
      operator: KeywordDescTable[token & Token.Type] as ESTree.UpdateOperator,
      prefix: false,
    },
    start,
  );
}
/**
 * Parses member or update expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param expr ESTree AST node
 * @param inGroup
 * @param start
 * @param isLHS
 */
function parseMemberOrUpdateExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  expr: ESTree.Expression,
  inGroup: 0 | 1,
  inChain: 0 | 1,
  start: Location,
  isLHS: 0 | 1 = 1,
): any {
  // A loop and not a recursion, a long chain like `a.b().c()...` would overflow the stack
  while (
    (parser.getToken() & Token.IsMemberOrCallExpression) ===
    Token.IsMemberOrCallExpression
  ) {
    // A `yield` expression without an operand, an unparenthesized arrow function or an
    // expression that ends with a postfix `++` or `--` can not be extended by a member
    // access, call or tagged template. After a line break the token can only start a new
    // statement through ASI, so stop before it.
    if (parser.noContinuationAt === parser.tokenIndex) break;

    context = (context | Context.DisallowIn) ^ Context.DisallowIn;

    switch (parser.getToken()) {
      /* Property */
      case Token.Period: {
        nextToken(
          parser,
          (context | Context.AllowEscapedKeyword | Context.InGlobal) ^
            Context.InGlobal,
        );

        if (
          (expr as ESTree.Node).type === "Super" &&
          parser.getToken() === Token.PrivateField
        ) {
          parser.report(Errors.InvalidSuperPrivate);
        }

        parser.assignable =
          (parser.flags & Flags.HasOptionalChaining) ===
          Flags.HasOptionalChaining
            ? AssignmentTargetKind.Invalid
            : AssignmentTargetKind.Simple;

        const property = parsePropertyOrPrivatePropertyName(
          parser,
          context,
          privateScope,
          1,
        );

        expr = parser.finishNode<ESTree.MemberExpression>(
          {
            type: "MemberExpression",
            object: expr,
            computed: false,
            property,
            optional: false,
          },
          start,
        );
        break;
      }

      /* Property */
      case Token.LeftBracket: {
        let restoreHasOptionalChaining = false;
        if (
          (parser.flags & Flags.HasOptionalChaining) ===
          Flags.HasOptionalChaining
        ) {
          restoreHasOptionalChaining = true;
          parser.flags =
            (parser.flags | Flags.HasOptionalChaining) ^
            Flags.HasOptionalChaining;
        }

        nextToken(parser, context | Context.AllowRegExp);

        const { tokenStart } = parser;
        const property = parseExpressions(
          parser,
          context,
          privateScope,
          inGroup,
          1,
          tokenStart,
        );

        consume(parser, context, Token.RightBracket);

        parser.assignable = restoreHasOptionalChaining
          ? AssignmentTargetKind.Invalid
          : AssignmentTargetKind.Simple;

        expr = parser.finishNode<ESTree.MemberExpression>(
          {
            type: "MemberExpression",
            object: expr,
            computed: true,
            property,
            optional: false,
          },
          start,
        );

        if (restoreHasOptionalChaining) {
          parser.flags |= Flags.HasOptionalChaining;
        }
        break;
      }

      /* Call */
      case Token.LeftParen: {
        let restoreHasOptionalChaining = false;
        if (
          (parser.flags & Flags.HasOptionalChaining) ===
          Flags.HasOptionalChaining
        ) {
          restoreHasOptionalChaining = true;
          parser.flags =
            (parser.flags | Flags.HasOptionalChaining) ^
            Flags.HasOptionalChaining;
        }

        const args = parseArguments(parser, context, privateScope, inGroup);

        if (
          !restoreHasOptionalChaining &&
          !(context & Context.Strict) &&
          parser.options.webcompat
        ) {
          parser.assignable = AssignmentTargetKind.WebCompat;
        } else {
          parser.assignable = AssignmentTargetKind.Invalid;
        }

        expr = parser.finishNode<ESTree.CallExpression>(
          {
            type: "CallExpression",
            callee: expr,
            arguments: args,
            optional: false,
          },
          start,
        );

        if (restoreHasOptionalChaining) {
          parser.flags |= Flags.HasOptionalChaining;
        }
        break;
      }

      /* Optional chaining */
      case Token.QuestionMarkPeriod: {
        nextToken(
          parser,
          (context | Context.AllowEscapedKeyword | Context.InGlobal) ^
            Context.InGlobal,
        ); // skips: '?.'
        parser.flags |= Flags.HasOptionalChaining;
        parser.assignable = AssignmentTargetKind.Invalid;
        expr = parseOptionalChain(
          parser,
          context,
          privateScope,
          expr,
          start,
          inGroup,
        );
        break;
      }

      default:
        if (
          (parser.flags & Flags.HasOptionalChaining) ===
          Flags.HasOptionalChaining
        ) {
          parser.report(Errors.OptionalChainingNoTemplate);
        }
        /* Tagged Template */
        parser.assignable = AssignmentTargetKind.Invalid;

        expr = parser.finishNode<ESTree.TaggedTemplateExpression>(
          {
            type: "TaggedTemplateExpression",
            tag: expr,
            quasi:
              parser.getToken() === Token.TemplateContinuation
                ? parseTemplate(
                    parser,
                    context | Context.TaggedTemplate,
                    privateScope,
                    inGroup,
                  )
                : parseTemplateLiteral(
                    parser,
                    context | Context.TaggedTemplate,
                  ),
          },
          start,
        );
    }
  }

  // A postfix UpdateExpression is not a LeftHandSideExpression, so `extends a++ {}` stops before the `++`
  if (
    isLHS &&
    (parser.getToken() & Token.IsUpdateOp) === Token.IsUpdateOp &&
    (parser.flags & Flags.NewLine) === 0
  ) {
    expr = parseUpdateExpression(parser, context, expr, start);
  }

  // Finalize ChainExpression
  // FIXME: current implementation does not invalidate destructuring like `({ a: x?.obj['a'] } = {})`
  if (
    inChain === 0 &&
    (parser.flags & Flags.HasOptionalChaining) === Flags.HasOptionalChaining
  ) {
    parser.flags =
      (parser.flags | Flags.HasOptionalChaining) ^ Flags.HasOptionalChaining;

    expr = parser.finishNode<ESTree.ChainExpression>(
      {
        type: "ChainExpression",
        expression: expr as ESTree.CallExpression | ESTree.MemberExpression,
      },
      start,
    );
  }

  return expr;
}

/**
 * Parses optional chain
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param expr  ESTree AST node
 * @param inGroup
 */
function parseOptionalChain(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  expr: ESTree.Expression,
  start: Location,
  inGroup: 0 | 1,
): ESTree.MemberExpression | ESTree.CallExpression {
  let restoreHasOptionalChaining = false;
  let node;
  if (
    parser.getToken() === Token.LeftBracket ||
    parser.getToken() === Token.LeftParen
  ) {
    if (
      (parser.flags & Flags.HasOptionalChaining) ===
      Flags.HasOptionalChaining
    ) {
      restoreHasOptionalChaining = true;
      parser.flags =
        (parser.flags | Flags.HasOptionalChaining) ^ Flags.HasOptionalChaining;
    }
  }
  if (parser.getToken() === Token.LeftBracket) {
    nextToken(parser, context | Context.AllowRegExp);
    const { tokenStart } = parser;
    const property = parseExpressions(
      parser,
      context,
      privateScope,
      inGroup,
      1,
      tokenStart,
    );
    consume(parser, context, Token.RightBracket);
    parser.assignable = AssignmentTargetKind.Invalid;
    node = parser.finishNode<ESTree.MemberExpression>(
      {
        type: "MemberExpression",
        object: expr,
        computed: true,
        optional: true,
        property,
      },
      start,
    );
  } else if (parser.getToken() === Token.LeftParen) {
    const args = parseArguments(parser, context, privateScope, inGroup);

    parser.assignable = AssignmentTargetKind.Invalid;

    node = parser.finishNode<ESTree.CallExpression>(
      {
        type: "CallExpression",
        callee: expr,
        arguments: args,
        optional: true,
      },
      start,
    );
  } else {
    const property = parsePropertyOrPrivatePropertyName(
      parser,
      context,
      privateScope,
      1,
    );
    parser.assignable = AssignmentTargetKind.Invalid;
    node = parser.finishNode<ESTree.MemberExpression>(
      {
        type: "MemberExpression",
        object: expr,
        computed: false,
        optional: true,
        property,
      },
      start,
    );
  }

  if (restoreHasOptionalChaining) {
    parser.flags |= Flags.HasOptionalChaining;
  }
  return node;
}

/**
 * Parses property or private property name
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parsePropertyOrPrivatePropertyName(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  allowPrivateId: 0 | 1 = 0,
): any {
  if (
    (parser.getToken() & Token.IsIdentifier) === 0 &&
    parser.getToken() !== Token.EscapedReserved &&
    parser.getToken() !== Token.EscapedFutureReserved &&
    (parser.getToken() !== Token.PrivateField || !allowPrivateId)
  ) {
    parser.report(Errors.InvalidDotProperty);
  }

  return parser.getToken() === Token.PrivateField
    ? parsePrivateIdentifier(parser, context, privateScope, PropertyKind.None)
    : parseIdentifier(parser, context);
}

/**
 * Parse update expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param inNew
 * @param start
 */
function parseUpdateExpressionPrefixed(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inNew: 0 | 1,
  isLHS: 0 | 1,
  inGroup: 0 | 1,
  start: Location,
): ESTree.UpdateExpression {
  //  UpdateExpression ::
  //   LeftHandSideExpression ('++' | '--')?

  if (inNew) parser.report(Errors.InvalidIncDecNew);
  if (!isLHS) parser.report(Errors.Unexpected);

  const token = parser.getToken();

  nextToken(parser, context | Context.AllowRegExp);

  const arg = parseLeftHandSideExpression(
    parser,
    context,
    privateScope,
    0,
    inGroup,
    1,
  );

  if (parser.assignable & AssignmentTargetKind.Invalid) {
    parser.report(Errors.InvalidIncDecTarget);
  }

  parser.assignable = AssignmentTargetKind.Invalid;

  return parser.finishNode<ESTree.UpdateExpression>(
    {
      type: "UpdateExpression",
      argument: arg,
      operator: KeywordDescTable[token & Token.Type] as ESTree.UpdateOperator,
      prefix: true,
    },
    start,
  );
}

/**
 * Parses expressions such as a literal expression
 * and update expression.
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param kind Binding kind
 * @param inNew
 * @param canAssign
 * @param inGroup
 * @param start
 * @param origin
 */
function parsePrimaryExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  kind: BindingKind,
  inNew: 0 | 1,
  canAssign: 0 | 1,
  inGroup: 0 | 1,
  isLHS: 0 | 1,
  start: Location,
  origin: Origin = Origin.None,
  allowPrivateId: 0 | 1 = 0,
): any {
  // PrimaryExpression ::
  //   'this'
  //   'null'
  //   'true'
  //   'false'
  //   Identifier
  //   Number
  //   String
  //   BigIntLiteral
  //   ArrayLiteral
  //   ObjectLiteral
  //   RegExpLiteral
  //   ClassLiteral
  //   ImportCall
  //   ImportMeta
  //   '(' Expression ')'
  //   TemplateLiteral
  //   AsyncFunctionLiteral
  //   YieldExpression
  //   AwaitExpression
  //   PrivateField
  //   Decorator
  //   Intrinsic
  //   JSX

  if ((parser.getToken() & Token.IsIdentifier) === Token.IsIdentifier) {
    switch (parser.getToken()) {
      case Token.AwaitKeyword:
      case Token.AwaitKeyword | Token.IsEscaped:
        return parseAwaitExpressionOrIdentifier(
          parser,
          context,
          privateScope,
          inNew,
          isLHS,
          inGroup,
          canAssign,
          start,
        );
      case Token.YieldKeyword:
        return parseYieldExpressionOrIdentifier(
          parser,
          context,
          privateScope,
          inGroup,
          canAssign,
          start,
        );
      case Token.AsyncKeyword:
        return parseAsyncExpression(
          parser,
          context,
          privateScope,
          inGroup,
          isLHS,
          canAssign,
          inNew,
          start,
        );
      default: // ignore
    }

    const { tokenValue } = parser;
    const token = parser.getToken();

    const expr = parseIdentifier(parser, context);

    if (parser.getToken() === Token.Arrow) {
      if (!isLHS) parser.report(Errors.Unexpected);
      classifyIdentifier(parser, context, token);
      if ((token & Token.FutureReserved) === Token.FutureReserved) {
        parser.flags |= Flags.HasStrictReserved;
      }
      return parseArrowFromIdentifier(
        parser,
        context,
        privateScope,
        tokenValue,
        expr,
        inNew,
        canAssign,
        0,
        start,
        origin,
      );
    }

    if (
      context & Context.InClass &&
      !(context & Context.InMethodOrFunction) &&
      // Use tokenValue instead of token === Token.Arguments
      // because "arguments" maybe escaped like argument\u0073.
      // It is the value saved before `parseIdentifier`, `parser.tokenValue` is the next token's.
      tokenValue === "arguments" &&
      // `arguments:` at the start of a statement is a label, not a reference
      !(origin & Origin.Statement && parser.getToken() === Token.Colon)
    )
      // Report the `arguments` token itself, which has already been consumed
      throw new ParseError(
        start,
        parser.startPosition,
        Errors.InvalidClassFieldArgEval,
      );

    // Only a "simple validation" is done here to handle 'let' edge cases

    if ((token & Token.Type) === (Token.LetKeyword & Token.Type)) {
      if (context & Context.Strict)
        parser.report(Errors.StrictInvalidLetInExprPos);
      if (kind & (BindingKind.Let | BindingKind.Const))
        parser.report(Errors.InvalidLetConstBinding);
    }

    parser.assignable =
      context & Context.Strict &&
      (token & Token.IsEvalOrArguments) === Token.IsEvalOrArguments
        ? AssignmentTargetKind.Invalid
        : AssignmentTargetKind.Simple;

    return expr;
  }

  if ((parser.getToken() & Token.IsStringOrNumber) === Token.IsStringOrNumber) {
    return parseLiteral(parser, context);
  }

  // Update + Unary + Primary expression
  switch (parser.getToken()) {
    case Token.Increment:
    case Token.Decrement:
      return parseUpdateExpressionPrefixed(
        parser,
        context,
        privateScope,
        inNew,
        isLHS,
        inGroup,
        start,
      );
    case Token.DeleteKeyword:
    case Token.Negate:
    case Token.Complement:
    case Token.Add:
    case Token.Subtract:
    case Token.TypeofKeyword:
    case Token.VoidKeyword:
      return parseUnaryExpression(
        parser,
        context,
        privateScope,
        isLHS,
        inGroup,
      );
    case Token.FunctionKeyword:
      return parseFunctionExpression(
        parser,
        context,
        privateScope,
        /* isAsync */ 0,
        inGroup,
        start,
      );
    case Token.LeftBrace:
      return parseObjectLiteral(
        parser,
        context,
        privateScope,
        canAssign ? 0 : 1,
        inGroup,
      );
    case Token.LeftBracket:
      return parseArrayLiteral(
        parser,
        context,
        privateScope,
        canAssign ? 0 : 1,
        inGroup,
      );
    case Token.LeftParen:
      return parseParenthesizedExpression(
        parser,
        context,
        privateScope,
        canAssign,
        BindingKind.ArgumentList,
        start,
        origin,
      );
    case Token.FalseKeyword:
    case Token.TrueKeyword:
    case Token.NullKeyword:
      return parseNullOrTrueOrFalseLiteral(parser, context);
    case Token.ThisKeyword:
      return parseThisExpression(parser, context);
    case Token.RegularExpression:
      return parseRegExpLiteral(parser, context);
    case Token.Decorator:
      if (!(parser.features & Features.Decorators)) {
        parser.report(Errors.UnexpectedToken, "@");
      }
    // fall through to parseClassExpression which handles decorators
    case Token.ClassKeyword:
      return parseClassExpression(
        parser,
        context,
        privateScope,
        inGroup,
        start,
      );
    case Token.SuperKeyword:
      return parseSuperExpression(parser, context);
    case Token.TemplateSpan:
      return parseTemplateLiteral(parser, context);
    case Token.TemplateContinuation:
      return parseTemplate(parser, context, privateScope, inGroup);
    case Token.NewKeyword:
      return parseNewExpression(parser, context, privateScope, inGroup);
    case Token.PrivateField: {
      if (!allowPrivateId) parser.reportUnexpectedToken();
      const { tokenStart } = parser;
      const expression = parsePrivateIdentifier(
        parser,
        context,
        privateScope,
        PropertyKind.None,
      );
      if (parser.getToken() !== Token.InKeyword) {
        throw new ParseError(
          tokenStart,
          parser.startPosition,
          Errors.UnexpectedPrivateField,
        );
      }
      return expression;
    }
    case Token.ImportKeyword:
      return parseImportCallOrMetaExpression(
        parser,
        context,
        privateScope,
        inNew,
        inGroup,
        start,
      );
    case Token.LessThan:
      if (parser.options.jsx) {
        // `in` is allowed in the `{}` expressions of a JSX element
        const element = parseJSXRootElementOrFragment(
          parser,
          (context | Context.DisallowIn) ^ Context.DisallowIn,
          privateScope,
          /*inJSXChild*/ 0,
          parser.tokenStart,
        );
        parser.assignable = AssignmentTargetKind.Invalid;
        return element;
      }
    // falls through
    default:
      if (isValidIdentifier(context, parser.getToken())) {
        return parseIdentifierOrArrow(
          parser,
          context,
          privateScope,
          0,
          canAssign,
        );
      }

      parser.reportUnexpectedToken();
  }
}

/**
 * Parses Import call expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param inGroup
 * @param start
 */
function parseImportCallOrMetaExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inNew: 0 | 1,
  inGroup: 0 | 1,
  start: Location,
): ESTree.ImportExpression | ESTree.MetaProperty {
  // ImportCall[Yield, Await]:
  //  import(AssignmentExpression[+In, ?Yield, ?Await])

  let expr: ESTree.Identifier | ESTree.ImportExpression = parseIdentifier(
    parser,
    context,
  );

  if (parser.getToken() === Token.Period) {
    return parseImportMetaExpression(
      parser,
      context,
      expr,
      start,
      privateScope,
      inGroup,
      inNew,
    );
  }

  if (inNew) parser.report(Errors.InvalidImportNew);

  expr = parseImportExpression(parser, context, privateScope, inGroup, start);

  // The caller parses what follows, so that it can tell `import(a)` from `import(a).b`
  parser.assignable = AssignmentTargetKind.Invalid;

  return expr;
}

/**
 * Parses import meta expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param meta ESTree AST node
 */
function parseImportMetaExpression(
  parser: Parser,
  context: Context,
  meta: ESTree.Identifier,
  start: Location,
  privateScope?: PrivateScope,
  inGroup: 0 | 1 = 0,
  inNew: 0 | 1 = 0,
): ESTree.MetaProperty | ESTree.ImportExpression {
  const propertyStart = parser.tokenStart;
  const propertyEnd = parser.currentLocation;

  nextToken(parser, context); // skips: '.'
  const token = parser.getToken();
  // A string or a template can have the same value, `import."meta"`
  const name = token & Token.IsIdentifier ? parser.tokenValue : null;
  const isPhaseDefer =
    parser.features & Features.ImportDefer &&
    (token & Token.IsEscaped) === 0 &&
    name === "defer";
  const isPhaseSource =
    parser.features & Features.ImportSource &&
    (token & Token.IsEscaped) === 0 &&
    name === "source";

  if (isPhaseDefer || isPhaseSource) {
    if (inNew) parser.report(Errors.InvalidImportNew);
    nextToken(parser, context);
    const expression = parseImportExpression(
      parser,
      context,
      privateScope,
      inGroup,
      start,
      parser.tokenValue,
    );
    parser.assignable = AssignmentTargetKind.Invalid;
    return expression;
  }

  if ((context & Context.Module) === 0) {
    throw new ParseError(
      propertyStart,
      propertyEnd,
      Errors.ImportMetaOutsideModule,
    );
  }

  if (token !== Token.Meta && name !== "meta") {
    parser.report(Errors.InvalidImportMeta);
  } else if (token & Token.IsEscaped) {
    parser.report(Errors.InvalidEscapedImportMeta);
  }

  parser.assignable = AssignmentTargetKind.Invalid;

  return parser.finishNode<ESTree.MetaProperty>(
    {
      type: "MetaProperty",
      meta,
      property: parseIdentifier(parser, context),
    },
    start,
  );
}

/**
 * Parses import expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param inGroup
 * @param start
 */
function parseImportExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
  start: Location,
  phase: "defer" | "source" | null = null,
): ESTree.ImportExpression {
  consume(parser, context | Context.AllowRegExp, Token.LeftParen);

  if (parser.getToken() === Token.Ellipsis)
    parser.report(Errors.InvalidSpreadInImport);

  // Both arguments of an `ImportCall` are `AssignmentExpression[+In]`
  const expContext = (context | Context.DisallowIn) ^ Context.DisallowIn;
  const source = parseExpression(
    parser,
    expContext,
    privateScope,
    1,
    inGroup,
    parser.tokenStart,
  );

  let options: ESTree.Expression | null = null;

  if (parser.getToken() === Token.Comma) {
    consume(parser, context | Context.AllowRegExp, Token.Comma);

    if (parser.getToken() !== Token.RightParen) {
      options = parseExpression(
        parser,
        expContext,
        privateScope,
        1,
        inGroup,
        parser.tokenStart,
      );
    }

    consumeOpt(parser, context, Token.Comma);
  }

  const node: ESTree.ImportExpression = {
    type: "ImportExpression",
    source,
    options,
    ...(parser.features & Features.ImportDefer ||
    parser.features & Features.ImportSource
      ? { phase }
      : null),
  };

  consume(parser, context, Token.RightParen);

  return parser.finishNode(node, start);
}

/**
 * Parses import attributes
 *
 * @param parser Parser object
 * @param context Context masks
 * @returns
 */

function parseImportAttributes(
  parser: Parser,
  context: Context,
): ESTree.ImportAttribute[] {
  if (!consumeOpt(parser, context, Token.WithKeyword)) return [];
  consume(parser, context, Token.LeftBrace);

  const attributes: ESTree.ImportAttribute[] = [];
  const keysContent = new Set<
    ESTree.StringLiteral["value"] | ESTree.Identifier["name"]
  >();

  while (parser.getToken() !== Token.RightBrace) {
    const start = parser.tokenStart;

    const key = parseIdentifierOrStringLiteral(parser, context);
    consume(parser, context, Token.Colon);
    const value = parseStringLiteral(parser, context);
    const keyContent = key.type === "Literal" ? key.value : key.name;

    if (keysContent.has(keyContent)) {
      parser.report(Errors.DuplicateBinding, keyContent);
    }

    keysContent.add(keyContent);
    attributes.push(
      parser.finishNode<ESTree.ImportAttribute>(
        {
          type: "ImportAttribute",
          key,
          value,
        },
        start,
      ),
    );

    if (parser.getToken() !== Token.RightBrace) {
      consume(parser, context, Token.Comma);
    }
  }

  consume(parser, context | Context.AllowRegExp, Token.RightBrace);
  return attributes;
}

function parseStringLiteral(
  parser: Parser,
  context: Context,
): ESTree.StringLiteral {
  if (parser.getToken() === Token.StringLiteral) {
    return parseLiteral<ESTree.StringLiteral>(parser, context);
  } else {
    parser.reportUnexpectedToken();
  }
}

function parseIdentifierOrStringLiteral(
  parser: Parser,
  context: Context,
): ESTree.Identifier | ESTree.StringLiteral {
  if (parser.getToken() === Token.StringLiteral) {
    return parseLiteral<ESTree.StringLiteral>(parser, context);
  } else if (isModuleExportName(parser.getToken())) {
    return parseIdentifier(parser, context);
  } else {
    parser.reportUnexpectedToken();
  }
}

function parseModuleExportName(
  parser: Parser,
  context: Context,
): ESTree.Identifier | ESTree.StringLiteral {
  // ModuleExportName :
  //   IdentifierName
  //   StringLiteral
  //
  // ModuleExportName : StringLiteral
  //   It is a Syntax Error if IsStringWellFormedUnicode(the SV of
  //   StringLiteral) is false.

  if (parser.getToken() === Token.StringLiteral) {
    const value = parser.tokenValue as string;
    if (!value.isWellFormed()) {
      parser.report(Errors.InvalidExportName);
    }
    return parseLiteral<ESTree.StringLiteral>(parser, context);
  } else if (isModuleExportName(parser.getToken())) {
    return parseIdentifier(parser, context);
  } else {
    parser.reportUnexpectedToken();
  }
}

// ModuleExportName and the key of an import attribute are an IdentifierName or a string literal,
// so they can be any keyword, also with an escape, `export { \u0069f } from 'm'`
function isModuleExportName(token: Token): boolean {
  return (
    (token & Token.IsIdentifier) !== 0 ||
    token === Token.StringLiteral ||
    token === Token.EscapedReserved ||
    token === Token.EscapedFutureReserved
  );
}

// Module code is strict, so the future reserved words in strict mode and `await` are reserved as well
function isReservedInModule(token: Token): boolean {
  return (
    (token & Token.Reserved) === Token.Reserved ||
    (token & Token.FutureReserved) === Token.FutureReserved ||
    token === Token.AwaitKeyword ||
    token === Token.EscapedReserved ||
    token === Token.EscapedFutureReserved
  );
}

/**
 * Parses BigInt literal
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseBigIntLiteral(
  parser: Parser,
  context: Context,
): ESTree.BigIntLiteral {
  const { tokenRaw, tokenValue, tokenStart } = parser;
  nextToken(parser, context);
  parser.assignable = AssignmentTargetKind.Invalid;

  const node: ESTree.BigIntLiteral = {
    type: "Literal",
    value: tokenValue,
    bigint: String(tokenValue),
  };

  if (parser.options.raw) {
    node.raw = tokenRaw;
  }

  return parser.finishNode(node, tokenStart);
}

/**
 * Parses template literal
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseTemplateLiteral(
  parser: Parser,
  context: Context,
): ESTree.TemplateLiteral {
  /**
   * Template Literals
   *
   * Template ::
   *   FullTemplate
   *   TemplateHead
   *
   * FullTemplate ::
   *   `Template Characters opt`
   *
   * TemplateHead ::
   *   ` Template Characters opt ${
   *
   * TemplateSubstitutionTail ::
   *   TemplateMiddle
   *   TemplateTail
   *
   * TemplateMiddle ::
   *   } Template Characters opt ${
   *
   * TemplateTail ::
   *   } Template Characters opt `
   *
   * TemplateCharacters ::
   *   TemplateCharacter Template Characters opt
   *
   * TemplateCharacter ::
   *   SourceCharacter but not one of ` or \ or $
   *   $ [lookahead not { ]
   *   \ TemplateEscapeSequence
   *   \ NotEscapeSequence
   *   LineContinuation
   *   LineTerminatorSequence
   *   SourceCharacter but not one of ` or \ or $ or LineTerminator
   *
   * TemplateEscapeSequence ::
   *   CharacterEscapeSequence
   *   0 [lookahead ∉ DecimalDigit]
   *   HexEscapeSequence
   *   UnicodeEscapeSequence
   *
   * Note: TemplateEscapeSequence removed
   *   LegacyOctalEscapeSequence
   *   NonOctalDecimalEscapeSequence
   * from EscapeSequence.
   *
   * NotEscapeSequence :: 0 DecimalDigit
   *   DecimalDigit but not 0
   *   x [lookahead ∉ HexDigit]
   *   x HexDigit [lookahead ∉ HexDigit]
   *   u [lookahead ∉ HexDigit] [lookahead ≠ {]
   *   u HexDigit [lookahead ∉ HexDigit]
   *   u HexDigit HexDigit [lookahead ∉ HexDigit]
   *   u HexDigit HexDigit HexDigit [lookahead ∉ HexDigit] u { [lookahead ∉ HexDigit]
   *   u { NotCodePoint [lookahead ∉ HexDigit]
   *   u { CodePoint [lookahead ∉ HexDigit] [lookahead ≠ }]
   *
   * NotCodePoint ::
   *   HexDigits[~Sep] but only if MV of HexDigits > 0x10FFFF
   *
   * CodePoint ::
   *   HexDigits[~Sep] but only if MV of HexDigits ≤ 0x10FFFF
   */

  parser.assignable = AssignmentTargetKind.Invalid;
  reportTemplateEscapeError(parser, context);
  const { tokenValue, tokenRaw, tokenStart } = parser;
  consume(parser, context, Token.TemplateSpan);
  const quasis = [
    parseTemplateElement(parser, tokenValue, tokenRaw, tokenStart, true),
  ];

  return parser.finishNode<ESTree.TemplateLiteral>(
    {
      type: "TemplateLiteral",
      expressions: [],
      quasis,
    },
    tokenStart,
  );
}

/**
 * Parses template
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param inGroup
 */
function parseTemplate(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
): ESTree.TemplateLiteral {
  context = (context | Context.DisallowIn) ^ Context.DisallowIn;
  // A template in a substitution is not tagged by the template around it
  const substitutionContext = context & ~Context.TaggedTemplate;

  reportTemplateEscapeError(parser, context);
  const { tokenValue, tokenRaw, tokenStart } = parser;
  consume(
    parser,
    substitutionContext | Context.AllowRegExp,
    Token.TemplateContinuation,
  );

  const quasis = [
    parseTemplateElement(
      parser,
      tokenValue,
      tokenRaw,
      tokenStart,
      /* tail */ false,
    ),
  ];

  const expressions = [
    parseExpressions(
      parser,
      substitutionContext,
      privateScope,
      inGroup,
      1,
      parser.tokenStart,
    ),
  ];

  if (parser.getToken() !== Token.RightBrace)
    parser.report(Errors.InvalidTemplateContinuation);

  while (
    parser.setToken(scanTemplateTail(parser, context), true) !==
    Token.TemplateSpan
  ) {
    reportTemplateEscapeError(parser, context);
    const { tokenValue, tokenRaw, tokenStart } = parser;
    consume(
      parser,
      substitutionContext | Context.AllowRegExp,
      Token.TemplateContinuation,
    );
    quasis.push(
      parseTemplateElement(
        parser,
        tokenValue,
        tokenRaw,
        tokenStart,
        /* tail */ false,
      ),
    );

    expressions.push(
      parseExpressions(
        parser,
        substitutionContext,
        privateScope,
        inGroup,
        1,
        parser.tokenStart,
      ),
    );
    if (parser.getToken() !== Token.RightBrace)
      parser.report(Errors.InvalidTemplateContinuation);
  }

  {
    reportTemplateEscapeError(parser, context);
    const { tokenValue, tokenRaw, tokenStart } = parser;
    consume(parser, context, Token.TemplateSpan);
    quasis.push(
      parseTemplateElement(
        parser,
        tokenValue,
        tokenRaw,
        tokenStart,
        /* tail */ true,
      ),
    );
  }

  parser.assignable = AssignmentTargetKind.Invalid;

  return parser.finishNode<ESTree.TemplateLiteral>(
    {
      type: "TemplateLiteral",
      expressions,
      quasis,
    },
    tokenStart,
  );
}

/**
 * Reports an invalid escape sequence in the current template token, unless the template is tagged
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function reportTemplateEscapeError(parser: Parser, context: Context): void {
  if ((context & Context.TaggedTemplate) === 0 && parser.templateEscapeError)
    throw parser.templateEscapeError;
}

/**
 * Parses template spans
 *
 * @param parser  Parser object
 * @param tail
 */
function parseTemplateElement(
  parser: Parser,
  cooked: string | null,
  raw: string,
  start: Location,
  tail: boolean,
): ESTree.TemplateElement {
  const node = parser.finishNode<ESTree.TemplateElement>(
    {
      type: "TemplateElement",
      value: {
        cooked,
        raw,
      },
      tail,
    },
    start,
  ) as ESTree.TemplateElement;

  const tailSize = tail ? 1 : 2;

  // Patch range
  const { ranges } = parser.options;
  if (ranges) {
    // skip the front "`" or "}"
    if (ranges.start) (node.start as number) += 1;
    if (ranges.end) (node.end as number) -= tailSize;
    if (ranges.range) {
      (node.range as [number, number])[0] += 1;
      (node.range as [number, number])[1] -= tailSize;
    }
  }

  // Patch loc
  if (parser.options.loc) {
    // skip the front "`" or "}"
    (node.loc as ESTree.SourceLocation).start.column += 1;
    // skip the tail "`" or "${"
    (node.loc as ESTree.SourceLocation).end.column -= tailSize;
  }

  return node;
}

/**
 * Parses spread element
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param inGroup
 */
function parseSpreadElement(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
): ESTree.SpreadElement {
  const start = parser.tokenStart;
  context = (context | Context.DisallowIn) ^ Context.DisallowIn;
  consume(parser, context | Context.AllowRegExp, Token.Ellipsis);
  const argument = parseExpression(
    parser,
    context,
    privateScope,
    1,
    inGroup,
    parser.tokenStart,
  );
  parser.assignable = AssignmentTargetKind.Simple;
  return parser.finishNode<ESTree.SpreadElement>(
    {
      type: "SpreadElement",
      argument,
    },
    start,
  );
}

/**
 * Parses arguments
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseArguments(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
): (ESTree.SpreadElement | ESTree.Expression)[] {
  // Arguments ::
  //   '(' (AssignmentExpression)*[','] ')'
  nextToken(parser, context | Context.AllowRegExp);

  const args: (ESTree.Expression | ESTree.SpreadElement)[] = [];

  if (parser.getToken() === Token.RightParen) {
    nextToken(parser, context);
    return args;
  }

  while (parser.getToken() !== Token.RightParen) {
    if (parser.getToken() === Token.Ellipsis) {
      args.push(parseSpreadElement(parser, context, privateScope, inGroup));
    } else {
      args.push(
        parseExpression(
          parser,
          context,
          privateScope,
          1,
          inGroup,
          parser.tokenStart,
        ),
      );
    }

    if (parser.getToken() !== Token.Comma) break;

    nextToken(parser, context | Context.AllowRegExp);

    if (parser.getToken() === Token.RightParen) break;
  }

  consume(parser, context, Token.RightParen);

  return args;
}

/**
 * Parses an identifier expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param allowRegExp Whether the token after the identifier may start a regular expression
 */
function parseIdentifier(
  parser: Parser,
  context: Context,
  allowRegExp: 0 | 1 = 0,
): ESTree.Identifier {
  const { tokenValue, tokenStart } = parser;

  nextToken(parser, context | (allowRegExp ? Context.AllowRegExp : 0));

  return parser.finishNode<ESTree.Identifier>(
    {
      type: "Identifier",
      name: tokenValue,
    },
    tokenStart,
  );
}

type StringOrNumberLiteral =
  ESTree.StringLiteral | ESTree.BigIntLiteral | ESTree.NumericLiteral;

/**
 * Parses an literal expression such as string literal
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseLiteral<T extends StringOrNumberLiteral = StringOrNumberLiteral>(
  parser: Parser,
  context: Context,
): T {
  const { tokenValue, tokenRaw, tokenStart } = parser;
  if (parser.getToken() === Token.BigIntLiteral) {
    return parseBigIntLiteral(parser, context) as T;
  }

  const node: ESTree.StringLiteral | ESTree.NumericLiteral = {
    type: "Literal",
    value: tokenValue,
  };
  if (parser.options.raw) {
    node.raw = tokenRaw;
  }

  nextToken(parser, context);
  parser.assignable = AssignmentTargetKind.Invalid;

  return parser.finishNode(node, tokenStart) as T;
}

/**
 * Parses null and boolean expressions
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseNullOrTrueOrFalseLiteral(
  parser: Parser,
  context: Context,
): ESTree.NullLiteral | ESTree.BooleanLiteral {
  const start = parser.tokenStart;
  const raw = KeywordDescTable[parser.getToken() & Token.Type];
  const value = parser.getToken() === Token.NullKeyword ? null : raw === "true";
  const node: ESTree.NullLiteral | ESTree.BooleanLiteral = {
    type: "Literal",
    value,
  };

  if (parser.options.raw) {
    node.raw = raw;
  }

  nextToken(parser, context);
  parser.assignable = AssignmentTargetKind.Invalid;
  return parser.finishNode(node, start);
}

/**
 * Parses this expression
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseThisExpression(
  parser: Parser,
  context: Context,
): ESTree.ThisExpression {
  const { tokenStart } = parser;
  nextToken(parser, context);
  parser.assignable = AssignmentTargetKind.Invalid;
  return parser.finishNode<ESTree.ThisExpression>(
    {
      type: "ThisExpression",
    },
    tokenStart,
  );
}

/**
 * Parse function declaration
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope
 * @param privateScope
 * @param allowGen
 * @param flags
 * @param isAsync
 * @param start
 * @param origin
 */
function parseFunctionDeclaration(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  allowGen: 0 | 1,
  flags: HoistedFunctionFlags,
  isAsync: 0 | 1,
  start: Location,
  origin: Origin = Origin.None,
): ESTree.FunctionDeclaration {
  // FunctionDeclaration ::
  //   function BindingIdentifier ( FormalParameters ) { FunctionBody }
  //   function ( FormalParameters ) { FunctionBody }
  //
  // GeneratorDeclaration ::
  //   function * BindingIdentifier ( FormalParameters ) { FunctionBody }
  //   function * ( FormalParameters ) { FunctionBody }
  //
  // AsyncFunctionDeclaration ::
  //   async function BindingIdentifier ( FormalParameters ) { FunctionBody }
  //   async function ( FormalParameters ) { FunctionBody }
  //
  // AsyncGeneratorDeclaration ::
  //   async function * BindingIdentifier ( FormalParameters ) { FunctionBody }
  //   async function * ( FormalParameters ) { FunctionBody }

  const enclosingContext = context;

  nextToken(parser, context | Context.AllowRegExp);

  const isGenerator = allowGen
    ? optionalBit(parser, context, Token.Multiply)
    : 0;

  let id: ESTree.Identifier | null = null;
  let funcNameToken: Token | undefined;

  // Create a new function scope
  let functionScope = scope ? parser.createScope() : void 0;

  if (parser.getToken() === Token.LeftParen) {
    if ((flags & HoistedClassFlags.Hoisted) === 0)
      parser.report(Errors.DeclNoName, "Function");
  } else {
    // In ES6, a function behaves as a lexical binding, except in
    // a script scope, or the initial scope of eval or another function.
    const kind =
      origin & Origin.TopLevel &&
      ((context & Context.InGlobal) === 0 || (context & Context.Module) === 0)
        ? BindingKind.Variable
        : BindingKind.FunctionLexical |
          (isAsync ? BindingKind.Async : 0) |
          (isGenerator ? BindingKind.Generator : 0);

    validateFunctionName(parser, context, parser.getToken());

    if (scope) {
      scope.addVarOrBlock(
        context,
        parser.tokenValue,
        kind,
        parser.tokenStart,
        parser.currentLocation,
        origin,
      );

      functionScope = functionScope?.createChildScope(ScopeKind.FunctionRoot);

      if (flags) {
        if (flags & HoistedClassFlags.Export) {
          parser.declareUnboundVariable(
            parser.tokenValue,
            parser.tokenStart,
            parser.currentLocation,
          );
        }
      }
    }

    funcNameToken = parser.getToken();

    if (parser.getToken() & Token.IsIdentifier) {
      id = parseIdentifier(parser, context);
    } else {
      parser.reportUnexpectedToken();
    }
  }

  {
    const modifierFlags =
      Context.SuperProperty |
      Context.SuperCall |
      Context.InYieldContext |
      Context.InAwaitContext |
      Context.InArgumentList |
      Context.InConstructor;

    context =
      ((context | modifierFlags) ^ modifierFlags) |
      Context.AllowNewTarget |
      (isAsync ? Context.InAwaitContext : 0) |
      (isGenerator ? Context.InYieldContext : 0);
  }

  functionScope = functionScope?.createChildScope(ScopeKind.FunctionParams);

  const params = parseFormalParametersOrFormalList(
    parser,
    (context | Context.InArgumentList) & ~Context.InStaticBlock,
    functionScope,
    privateScope,
    0,
    BindingKind.ArgumentList,
  );

  const modifierFlags =
    Context.InGlobal |
    Context.InSwitch |
    Context.InIteration |
    Context.InStaticBlock;

  const body = parseFunctionBody(
    parser,
    ((context | modifierFlags) ^ modifierFlags) |
      Context.InMethodOrFunction |
      Context.InReturnContext,
    functionScope?.createChildScope(ScopeKind.FunctionBody),
    privateScope,
    funcNameToken,
    functionScope,
    Origin.Declaration,
  );

  rescanEscapedWord(parser, enclosingContext);

  return parser.finishNode<ESTree.FunctionDeclaration>(
    {
      type: "FunctionDeclaration",
      id,
      params,
      body,
      async: isAsync === 1,
      generator: isGenerator === 1,
    },
    start,
  );
}

/**
 * Parse function expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param isAsync
 */
function parseFunctionExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  isAsync: 0 | 1,
  inGroup: 0 | 1,
  start: Location,
): ESTree.FunctionExpression {
  // GeneratorExpression:
  //      function* BindingIdentifier [Yield][opt](FormalParameters[Yield]){ GeneratorBody }
  //
  // FunctionExpression:
  //      function BindingIdentifier[opt](FormalParameters){ FunctionBody }

  const enclosingContext = context;

  // The name doesn't inherit `yield` and `await` from the enclosing function, `function* f() { (function yi\u0065ld() {}) }`
  const nameContext =
    context & ~(Context.InYieldContext | Context.InAwaitContext);

  nextToken(parser, nameContext | Context.AllowRegExp);

  const isGenerator = optionalBit(parser, nameContext, Token.Multiply);
  const generatorAndAsyncFlags =
    (isAsync ? Context.InAwaitContext : 0) |
    (isGenerator ? Context.InYieldContext : 0);

  let id: ESTree.Identifier | null = null;
  let funcNameToken: Token | undefined;

  // Create a new function scope
  let scope = parser.createScopeIfLexical();

  const modifierFlags =
    Context.SuperProperty |
    Context.SuperCall |
    Context.InYieldContext |
    Context.InAwaitContext |
    Context.InArgumentList |
    Context.InConstructor |
    Context.InStaticBlock;

  if (parser.getToken() & Token.IsIdentifier) {
    validateFunctionName(
      parser,
      ((context | modifierFlags) ^ modifierFlags) | generatorAndAsyncFlags,
      parser.getToken(),
    );

    scope = scope?.createChildScope(ScopeKind.FunctionRoot);

    funcNameToken = parser.getToken();
    id = parseIdentifier(parser, context);
  }

  context =
    ((context | modifierFlags) ^ modifierFlags) |
    Context.AllowNewTarget |
    generatorAndAsyncFlags;

  scope = scope?.createChildScope(ScopeKind.FunctionParams);

  const params = parseFormalParametersOrFormalList(
    parser,
    (context | Context.InArgumentList) & ~Context.InStaticBlock,
    scope,
    privateScope,
    inGroup,
    BindingKind.ArgumentList,
  );

  const body = parseFunctionBody(
    parser,
    (context &
      ~(
        Context.DisallowIn |
        Context.InSwitch |
        Context.InGlobal |
        Context.InIteration |
        Context.InClass
      )) |
      Context.InMethodOrFunction |
      Context.InReturnContext,
    scope?.createChildScope(ScopeKind.FunctionBody),
    privateScope,
    funcNameToken,
    scope,
  );

  rescanEscapedWord(parser, enclosingContext);

  parser.assignable = AssignmentTargetKind.Invalid;
  return parser.finishNode<ESTree.FunctionExpression>(
    {
      type: "FunctionExpression",
      id,
      params,
      body,
      async: isAsync === 1,
      generator: isGenerator === 1,
    },
    start,
  );
}

/**
 * Parses array literal expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param skipInitializer
 */
function parseArrayLiteral(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  skipInitializer: 0 | 1,
  inGroup: 0 | 1,
): ESTree.ArrayExpression {
  /* ArrayLiteral :
   *   [ Elision opt ]
   *   [ ElementList ]
   *   [ ElementList , Elision opt ]
   *
   * ElementList :
   *   Elision opt AssignmentExpression
   *   Elision opt ... AssignmentExpression
   *   ElementList , Elision opt AssignmentExpression
   *   ElementList , Elision opt SpreadElement
   *
   * Elision :
   *   ,
   *   Elision ,
   *
   * SpreadElement :
   *   ... AssignmentExpression
   *
   */
  const expr = parseArrayExpressionOrPattern(
    parser,
    context,
    void 0,
    privateScope,
    skipInitializer,
    inGroup,
    0,
    BindingKind.Empty,
  );

  if (parser.destructible & DestructuringKind.SeenProto) {
    parser.report(Errors.DuplicateProto);
  }

  if (parser.destructible & DestructuringKind.HasToDestruct) {
    parser.report(Errors.InvalidShorthandPropInit);
  }

  // An array or object literal is only an assignment target as a destructuring pattern before `=`, which is
  // handled above, so it can't be the operand of `++` or `--`.
  if (expr.type === "ArrayExpression")
    parser.assignable = AssignmentTargetKind.Invalid;

  return expr as ESTree.ArrayExpression;
}

/**
 * Parse array expression or pattern
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope
 * @param privateScope
 * @param skipInitializer
 * @param inGroup
 * @param isPattern
 * @param kind
 * @param origin
 */

function parseArrayExpressionOrPattern(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  skipInitializer: 0 | 1,
  inGroup: 0 | 1,
  isPattern: 0 | 1,
  kind: BindingKind,
  origin: Origin = Origin.None,
): ESTree.ArrayExpression | ESTree.ArrayPattern | ESTree.AssignmentExpression {
  const { tokenStart: start } = parser;
  // Keep an outer `yield` or `await` for the enclosing arrow parameters, `(a = yield []) => {}`
  const outerAwaitYield =
    parser.destructible & (DestructuringKind.Await | DestructuringKind.Yield);

  /* ArrayLiteral :
   *   [ Elision opt ]
   *   [ ElementList ]
   *   [ ElementList , Elision opt ]
   *
   * ElementList :
   *   Elision opt AssignmentExpression
   *   Elision opt ... AssignmentExpression
   *   ElementList , Elision opt AssignmentExpression
   *   ElementList , Elision opt SpreadElement
   *
   * Elision :
   *   ,
   *   Elision ,
   *
   * SpreadElement :
   *   ... AssignmentExpression
   *
   * ArrayAssignmentPattern[Yield] :
   *   [ Elision opt AssignmentRestElement[?Yield]opt ]
   *   [ AssignmentElementList[?Yield] ]
   *   [ AssignmentElementList[?Yield] , Elision opt AssignmentRestElement[?Yield]opt ]
   *
   * AssignmentRestElement[Yield] :
   *   ... DestructuringAssignmentTarget[?Yield]
   *
   * AssignmentElementList[Yield] :
   *   AssignmentElisionElement[?Yield]
   *   AssignmentElementList[?Yield] , AssignmentElisionElement[?Yield]
   *
   * AssignmentElisionElement[Yield] :
   *   Elision opt AssignmentElement[?Yield]
   *
   * AssignmentElement[Yield] :
   *   DestructuringAssignmentTarget[?Yield] Initializer[In,?Yield]opt
   *
   * DestructuringAssignmentTarget[Yield] :
   *   LeftHandSideExpression[?Yield]
   */

  nextToken(parser, context | Context.AllowRegExp);

  const elements: (ESTree.Identifier | ESTree.AssignmentExpression | null)[] =
    [];
  let destructible = DestructuringKind.None;
  let invalidTargetRange: [Location, Location] | null = null;
  let shorthandInitRange: [Location, Location] | null = null;

  // `in` is allowed inside the brackets, but the right-hand side of `[a] = b` keeps the outer `[~In]`
  const outerContext = context;
  context = (context | Context.DisallowIn) ^ Context.DisallowIn;

  while (parser.getToken() !== Token.RightBracket) {
    if (consumeOpt(parser, context | Context.AllowRegExp, Token.Comma)) {
      elements.push(null);
    } else {
      let left: any;

      const { tokenStart, tokenValue, currentLocation } = parser;
      const token = parser.getToken();
      const previousDestructible = destructible;
      parser.invalidTargetRange = null;
      parser.shorthandInitRange = null;

      if (token & Token.IsIdentifier) {
        left = parsePrimaryExpression(
          parser,
          context,
          privateScope,
          kind,
          0,
          1,
          inGroup,
          1,
          tokenStart,
        );

        if (parser.getToken() === Token.Assign) {
          if (parser.assignable & AssignmentTargetKind.Invalid)
            parser.report(Errors.CantAssignTo);
          // A call is only assignable for web compatibility, it can't be destructured into, `[async() = 1] = c`
          const callRange: [Location, Location] | null =
            parser.assignable & AssignmentTargetKind.WebCompat
              ? [tokenStart, parser.startPosition]
              : null;
          if (callRange) destructible |= DestructuringKind.CannotDestruct;

          nextToken(parser, context | Context.AllowRegExp);

          scope?.addVarOrBlock(
            context,
            tokenValue,
            kind,
            tokenStart,
            currentLocation,
            origin,
          );

          const right = parseExpression(
            parser,
            context,
            privateScope,
            1,
            inGroup,
            parser.tokenStart,
          );

          if (callRange) parser.invalidTargetRange = callRange;

          left = parser.finishNode(
            isPattern
              ? {
                  type: "AssignmentPattern",
                  left,
                  right,
                }
              : ({
                  type: "AssignmentExpression",
                  operator: "=",
                  left,
                  right,
                } as any),
            tokenStart,
          );
        } else if (
          parser.getToken() === Token.Comma ||
          parser.getToken() === Token.RightBracket
        ) {
          if (
            parser.assignable &
            (AssignmentTargetKind.Invalid | AssignmentTargetKind.WebCompat)
          ) {
            destructible |= DestructuringKind.CannotDestruct;
          } else {
            scope?.addVarOrBlock(
              context,
              tokenValue,
              kind,
              tokenStart,
              currentLocation,
              origin,
            );
          }
        } else {
          destructible |=
            kind & BindingKind.ArgumentList
              ? DestructuringKind.Assignable
              : (kind & BindingKind.Empty) === 0
                ? DestructuringKind.CannotDestruct
                : 0;

          left = parseMemberOrUpdateExpression(
            parser,
            context,
            privateScope,
            left,
            inGroup,
            0,
            tokenStart,
          );

          if (
            parser.getToken() !== Token.Comma &&
            parser.getToken() !== Token.RightBracket
          ) {
            if (
              parser.getToken() !== Token.Assign ||
              parser.assignable & AssignmentTargetKind.WebCompat
            )
              destructible |= DestructuringKind.CannotDestruct;
            left = parseAssignmentExpression(
              parser,
              context,
              privateScope,
              inGroup,
              isPattern,
              tokenStart,
              left,
            );
          } else if (parser.getToken() !== Token.Assign) {
            destructible |=
              parser.assignable & AssignmentTargetKind.Simple
                ? DestructuringKind.Assignable
                : DestructuringKind.CannotDestruct;
          }
        }
      } else if (token & Token.IsPatternStart) {
        left =
          parser.getToken() === Token.LeftBrace
            ? parseObjectLiteralOrPattern(
                parser,
                context,
                scope,
                privateScope,
                0,
                inGroup,
                isPattern,
                kind,
                origin,
              )
            : parseArrayExpressionOrPattern(
                parser,
                context,
                scope,
                privateScope,
                0,
                inGroup,
                isPattern,
                kind,
                origin,
              );

        destructible |= parser.destructible;

        parser.assignable =
          parser.destructible & DestructuringKind.CannotDestruct
            ? AssignmentTargetKind.Invalid
            : AssignmentTargetKind.Simple;

        if (
          parser.getToken() === Token.Comma ||
          parser.getToken() === Token.RightBracket
        ) {
          if (parser.assignable & AssignmentTargetKind.Invalid) {
            destructible |= DestructuringKind.CannotDestruct;
          }
        } else if (parser.destructible & DestructuringKind.HasToDestruct) {
          parser.report(Errors.InvalidDestructuringTarget);
        } else if (parser.destructible & DestructuringKind.SeenProto) {
          // A tail makes it an object literal that can't be a pattern any more, `[{__proto__: a, __proto__: b}.x]`
          parser.report(Errors.DuplicateProto);
        } else {
          left = parseMemberOrUpdateExpression(
            parser,
            context,
            privateScope,
            left,
            inGroup,
            0,
            tokenStart,
          );
          destructible =
            parser.assignable &
            (AssignmentTargetKind.Invalid | AssignmentTargetKind.WebCompat)
              ? DestructuringKind.CannotDestruct
              : DestructuringKind.Assignable;

          if (
            parser.getToken() !== Token.Comma &&
            parser.getToken() !== Token.RightBracket
          ) {
            // `[[a] + b] = c`, `[{} ? a : b] = c`: only `=` keeps the element an assignment target
            if (parser.getToken() !== Token.Assign)
              destructible |= DestructuringKind.CannotDestruct;
            left = parseAssignmentExpression(
              parser,
              context,
              privateScope,
              inGroup,
              isPattern,
              tokenStart,
              left,
            );
          } else if (parser.getToken() !== Token.Assign) {
            destructible |=
              parser.assignable & AssignmentTargetKind.Simple
                ? DestructuringKind.Assignable
                : DestructuringKind.CannotDestruct;
          }
        }
      } else if (token === Token.Ellipsis) {
        left = parseSpreadOrRestElement(
          parser,
          context,
          scope,
          privateScope,
          Token.RightBracket,
          kind,
          inGroup,
          isPattern,
          origin,
        );
        destructible |= parser.destructible;
        if (
          parser.getToken() !== Token.Comma &&
          parser.getToken() !== Token.RightBracket
        )
          parser.reportUnexpectedToken();
      } else {
        left = parseLeftHandSideExpression(
          parser,
          context,
          privateScope,
          1,
          inGroup,
          1,
          context & Context.DisallowIn ? 0 : 1,
        );

        if (
          parser.getToken() !== Token.Comma &&
          parser.getToken() !== Token.RightBracket
        ) {
          // `[a + b] = c`, `[#x in o] = c`: only `=` keeps the element an assignment target
          if (
            parser.getToken() !== Token.Assign ||
            parser.assignable & AssignmentTargetKind.WebCompat
          )
            destructible |= DestructuringKind.CannotDestruct;
          left = parseAssignmentExpression(
            parser,
            context,
            privateScope,
            inGroup,
            isPattern,
            tokenStart,
            left,
          );
          // `[(a) = 1]` is only valid as an assignment pattern
          if (token === Token.LeftParen) {
            destructible |=
              kind & (BindingKind.Empty | BindingKind.ArgumentList)
                ? DestructuringKind.Assignable
                : DestructuringKind.CannotDestruct;
          } else {
            // `["s".x = 1] = c`: a member expression is only valid as an assignment target
            destructible |= DestructuringKind.Assignable;
          }
        } else if (
          parser.assignable &
          (AssignmentTargetKind.Invalid | AssignmentTargetKind.WebCompat)
        ) {
          destructible |= DestructuringKind.CannotDestruct;
        } else if (token === Token.LeftParen) {
          destructible |=
            parser.assignable & AssignmentTargetKind.Simple &&
            kind & (BindingKind.Empty | BindingKind.ArgumentList)
              ? DestructuringKind.Assignable
              : DestructuringKind.CannotDestruct;
        } else {
          // `["s".x] = c`, `[1..x] = c`: only valid as an assignment target
          destructible |= DestructuringKind.Assignable;
        }
      }

      // An element can replace the flags of its own nested pattern, `[[a()].b] = c`,
      // but not those of the elements before it, `[a(), [b].c] = d`.
      // A `yield` or `await` anywhere in an element counts for the enclosing arrow
      // parameters, `(a = [x + (yield)]) => {}`
      destructible |=
        previousDestructible |
        (parser.destructible &
          (DestructuringKind.Await | DestructuringKind.Yield));

      if (
        destructible & DestructuringKind.CannotDestruct &&
        !(previousDestructible & DestructuringKind.CannotDestruct)
      ) {
        invalidTargetRange = invalidTargetRangeOf(parser, left, tokenStart);
      }

      if (
        destructible & DestructuringKind.HasToDestruct &&
        !(previousDestructible & DestructuringKind.HasToDestruct)
      ) {
        shorthandInitRange = parser.shorthandInitRange;
      }

      elements.push(left);

      if (consumeOpt(parser, context | Context.AllowRegExp, Token.Comma)) {
        if (parser.getToken() === Token.RightBracket) break;
      } else break;
    }
  }

  consume(parser, context, Token.RightBracket);

  const node = parser.finishNode(
    {
      type: isPattern ? "ArrayPattern" : "ArrayExpression",
      elements,
    } as any,
    start,
  );

  parser.invalidTargetRange = invalidTargetRange;
  parser.shorthandInitRange = shorthandInitRange;

  if (!skipInitializer && parser.getToken() & Token.IsAssignOp) {
    return parseArrayOrObjectAssignmentPattern(
      parser,
      outerContext,
      privateScope,
      destructible,
      inGroup,
      isPattern,
      start,
      node,
    );
  }

  parser.destructible = destructible | outerAwaitYield;

  return node;
}

/**
 * Range to report for an element of an array or object literal that can't be an
 * assignment target. A nested array or object reports its own element instead,
 * `[[a + b]] = c` and `[...[a + b]] = c` point at `a + b`, and an assignment to a
 * call reports the call, `[f() = 1] = c` points at `f()`.
 *
 * @param parser Parser object
 * @param node The element, or the value of a property
 * @param start Start of the element or value
 */
function invalidTargetRangeOf(
  parser: Parser,
  node: any,
  start: Location,
): [Location, Location] {
  const target =
    node.type === "SpreadElement" || node.type === "RestElement"
      ? node.argument
      : node;
  if (
    parser.invalidTargetRange &&
    (target.type === "ArrayExpression" ||
      target.type === "ArrayPattern" ||
      target.type === "ObjectExpression" ||
      target.type === "ObjectPattern" ||
      // Only `[f() = 1] = c`, not `[(f() = 1)] = c`, `[...f() = 1] = c` or `[f() += 1] = c`
      (target === node &&
        target.type === "AssignmentExpression" &&
        target.operator === "=" &&
        target.left.type === "CallExpression" &&
        parser.invalidTargetRange[0].index === start.index))
  ) {
    return parser.invalidTargetRange;
  }
  return [start, parser.startPosition];
}

/**
 * Parses array or object assignment pattern
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param destructible
 * @param inGroup
 * @param start Start index
 * @param node ESTree AST node
 */
function parseArrayOrObjectAssignmentPattern(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  destructible: DestructuringKind,
  inGroup: 0 | 1,
  isPattern: 0 | 1,
  start: Location,
  node: ESTree.ArrayExpression | ESTree.ObjectExpression | ESTree.ObjectPattern,
): ESTree.AssignmentExpression {
  // 12.15.5 Destructuring Assignment
  //
  // AssignmentElement[Yield, Await]:
  //   DestructuringAssignmentTarget[?Yield, ?Await]
  //   DestructuringAssignmentTarget[?Yield, ?Await] Initializer[+In, ?Yield, ?Await]
  //

  if (parser.getToken() !== Token.Assign) parser.report(Errors.CantAssignTo);

  nextToken(parser, context | Context.AllowRegExp);

  if (destructible & DestructuringKind.CannotDestruct) {
    // `[a, b + c] = d`: point at `b + c`
    if (parser.invalidTargetRange) {
      throw new ParseError(
        parser.invalidTargetRange[0],
        parser.invalidTargetRange[1],
        Errors.CantAssignTo,
      );
    }
    parser.report(Errors.CantAssignTo);
  }

  if (!isPattern) reinterpretToPattern(parser, node);

  const { tokenStart } = parser;

  const right = parseExpression(
    parser,
    context,
    privateScope,
    1,
    inGroup,
    tokenStart,
  );

  // Another assignment operator can only follow an operator, `[[a] = b + c += d]`.
  // The assignment before it is not a valid target
  if ((parser.getToken() & Token.IsAssignOp) === Token.IsAssignOp) {
    throw new ParseError(start, parser.startPosition, Errors.CantAssignTo);
  }

  parser.destructible =
    ((destructible |
      DestructuringKind.SeenProto |
      DestructuringKind.HasToDestruct) ^
      (DestructuringKind.HasToDestruct | DestructuringKind.SeenProto)) |
    (parser.destructible & DestructuringKind.Await
      ? DestructuringKind.Await
      : 0) |
    (parser.destructible & DestructuringKind.Yield
      ? DestructuringKind.Yield
      : 0);

  return parser.finishNode(
    isPattern
      ? {
          type: "AssignmentPattern",
          left: node,
          right,
        }
      : ({
          type: "AssignmentExpression",
          left: node,
          operator: "=",
          right,
        } as any),
    start,
  );
}

/**
 * Parses rest or spread element
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope
 * @param privateScope
 * @param closingToken
 * @param kind Binding kind
 * @param isGroup
 * @param isPattern
 * @param origin Binding origin
 */
function parseSpreadOrRestElement(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  closingToken: Token,
  kind: BindingKind,
  inGroup: 0 | 1,
  isPattern: 0 | 1,
  origin: Origin = Origin.None,
): ESTree.SpreadElement | ESTree.RestElement {
  const { tokenStart: start } = parser;

  nextToken(parser, context | Context.AllowRegExp); // skip '...'

  let argument: ESTree.Expression | null = null;
  let destructible = DestructuringKind.None;

  const { tokenValue, tokenStart, currentLocation } = parser;
  let token = parser.getToken();

  if (token & Token.IsIdentifier) {
    parser.assignable = AssignmentTargetKind.Simple;

    argument = parsePrimaryExpression(
      parser,
      context,
      privateScope,
      kind,
      0,
      1,
      inGroup,
      1,
      tokenStart,
    );

    token = parser.getToken();

    argument = parseMemberOrUpdateExpression(
      parser,
      context,
      privateScope,
      argument as ESTree.Expression,
      inGroup,
      0,
      tokenStart,
    );

    if (
      parser.getToken() !== Token.Comma &&
      parser.getToken() !== closingToken
    ) {
      if (
        parser.assignable & AssignmentTargetKind.Invalid &&
        parser.getToken() === Token.Assign
      )
        parser.report(Errors.InvalidDestructuringTarget);

      destructible |= DestructuringKind.CannotDestruct;

      argument = parseAssignmentExpression(
        parser,
        context,
        privateScope,
        inGroup,
        isPattern,
        tokenStart,
        argument,
      );
    }

    if (
      parser.assignable &
      (AssignmentTargetKind.Invalid | AssignmentTargetKind.WebCompat)
    ) {
      destructible |= DestructuringKind.CannotDestruct;
    } else if (token === closingToken || token === Token.Comma) {
      scope?.addVarOrBlock(
        context,
        tokenValue,
        kind,
        tokenStart,
        currentLocation,
        origin,
      );
    } else {
      destructible |= DestructuringKind.Assignable;
    }
  } else if (token === closingToken) {
    parser.report(Errors.RestMissingArg);
  } else if (token & Token.IsPatternStart) {
    argument = (
      parser.getToken() === Token.LeftBrace
        ? parseObjectLiteralOrPattern(
            parser,
            context,
            scope,
            privateScope,
            1,
            inGroup,
            isPattern,
            kind,
            origin,
          )
        : parseArrayExpressionOrPattern(
            parser,
            context,
            scope,
            privateScope,
            1,
            inGroup,
            isPattern,
            kind,
            origin,
          )
    ) as ESTree.Expression;

    token = parser.getToken();

    if (
      token !== Token.Assign &&
      token !== closingToken &&
      token !== Token.Comma
    ) {
      if (parser.destructible & DestructuringKind.HasToDestruct)
        parser.report(Errors.InvalidDestructuringTarget);
      if (parser.destructible & DestructuringKind.SeenProto)
        parser.report(Errors.DuplicateProto);

      // Without `=` the literal isn't a pattern, so it can't be the target of `+=`, `[...[b] += c]`
      parser.assignable = AssignmentTargetKind.Invalid;

      argument = parseMemberOrUpdateExpression(
        parser,
        context,
        privateScope,
        argument,
        inGroup,
        0,
        tokenStart,
      );

      destructible |=
        parser.assignable & AssignmentTargetKind.Simple
          ? 0
          : DestructuringKind.CannotDestruct;

      if ((parser.getToken() & Token.IsAssignOp) === Token.IsAssignOp) {
        // A rest element can't have an initializer, so `[...{}.x = 1] = c` isn't a valid pattern
        destructible |= DestructuringKind.CannotDestruct;
        argument = parseAssignmentExpression(
          parser,
          context,
          privateScope,
          inGroup,
          isPattern,
          tokenStart,
          argument,
        );
      } else {
        if ((parser.getToken() & Token.IsBinaryOp) === Token.IsBinaryOp) {
          argument = parseBinaryExpression(
            parser,
            context,
            privateScope,
            1,
            tokenStart,
            4,
            token,
            argument as any,
          );
        }
        if (
          consumeOpt(parser, context | Context.AllowRegExp, Token.QuestionMark)
        ) {
          argument = parseConditionalExpression(
            parser,
            context,
            privateScope,
            argument as any,
            tokenStart,
            inGroup,
          );
        }
        destructible |=
          parser.assignable & AssignmentTargetKind.Simple
            ? DestructuringKind.Assignable
            : DestructuringKind.CannotDestruct;
      }
    } else {
      // An object rest argument can't be a pattern, but keep a shorthand initializer or a duplicate `__proto__` in it
      // for the enclosing literal to report, `({...{a = 1}})`
      destructible |=
        closingToken === Token.RightBrace && token !== Token.Assign
          ? DestructuringKind.CannotDestruct |
            (parser.destructible &
              (DestructuringKind.HasToDestruct | DestructuringKind.SeenProto))
          : parser.destructible;
    }
  } else {
    destructible |= DestructuringKind.Assignable;

    argument = parseLeftHandSideExpression(
      parser,
      context,
      privateScope,
      1,
      inGroup,
      1,
      context & Context.DisallowIn ? 0 : 1,
    );

    const token = parser.getToken();

    if (token === Token.Assign) {
      if (parser.assignable & AssignmentTargetKind.Invalid)
        parser.report(Errors.CantAssignTo);

      argument = parseAssignmentExpression(
        parser,
        context,
        privateScope,
        inGroup,
        isPattern,
        tokenStart,
        argument,
      );

      destructible |= DestructuringKind.CannotDestruct;
    } else {
      if (token === Token.Comma) {
        destructible |= DestructuringKind.CannotDestruct;
      } else if (token !== closingToken) {
        argument = parseAssignmentExpression(
          parser,
          context,
          privateScope,
          inGroup,
          isPattern,
          tokenStart,
          argument,
        );
      }

      destructible |=
        parser.assignable & AssignmentTargetKind.Simple
          ? DestructuringKind.Assignable
          : DestructuringKind.CannotDestruct;
    }

    parser.destructible =
      destructible |
      (parser.destructible &
        (DestructuringKind.Await | DestructuringKind.Yield));

    if (parser.getToken() !== closingToken && parser.getToken() !== Token.Comma)
      parser.report(Errors.UnclosedSpreadElement);

    return parser.finishNode(
      {
        type: isPattern ? "RestElement" : "SpreadElement",
        argument: argument as ESTree.Expression,
      } as any,
      start,
    );
  }

  if (parser.getToken() !== closingToken) {
    if (consumeOpt(parser, context | Context.AllowRegExp, Token.Assign)) {
      if (destructible & DestructuringKind.CannotDestruct)
        parser.report(Errors.CantAssignTo);

      reinterpretToPattern(parser, argument!);

      const right = parseExpression(
        parser,
        context,
        privateScope,
        1,
        inGroup,
        parser.tokenStart,
      );

      argument = parser.finishNode(
        isPattern
          ? {
              type: "AssignmentPattern",
              left: argument as ESTree.Expression,
              right,
            }
          : ({
              type: "AssignmentExpression",
              left: argument as ESTree.Expression,
              operator: "=",
              right,
            } as any),
        tokenStart,
      );

      destructible = DestructuringKind.CannotDestruct;
    } else {
      // Note the difference between '|=' and '=' above
      destructible |= DestructuringKind.CannotDestruct;
    }
  }

  // Keep a `yield` or `await` in the argument for the enclosing arrow parameters, `(a = [...yield]) => {}`
  parser.destructible =
    destructible |
    (parser.destructible & (DestructuringKind.Await | DestructuringKind.Yield));

  return parser.finishNode(
    {
      type: isPattern ? "RestElement" : "SpreadElement",
      argument: argument as ESTree.Expression,
    } as any,
    start,
  );
}

/**
 * Parses method definition
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param kind
 * @param inGroup
 * @param start Start index
 */
function parseMethodDefinition(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  kind: PropertyKind,
  inGroup: 0 | 1,
  start: Location,
): ESTree.FunctionExpression {
  const modifierFlags =
    Context.InYieldContext |
    Context.InAwaitContext |
    Context.InArgumentList |
    ((kind & PropertyKind.Constructor) === 0
      ? Context.SuperCall | Context.InConstructor
      : 0);

  context =
    ((context | modifierFlags) ^ modifierFlags) |
    (kind & PropertyKind.Generator ? Context.InYieldContext : 0) |
    (kind & PropertyKind.Async ? Context.InAwaitContext : 0) |
    (kind & PropertyKind.Constructor ? Context.InConstructor : 0) |
    Context.SuperProperty |
    Context.InMethodOrFunction |
    Context.AllowNewTarget;

  let scope = parser.createScopeIfLexical(ScopeKind.FunctionParams);

  const params = parseMethodFormals(
    parser,
    (context | Context.InArgumentList) & ~Context.InStaticBlock,
    scope,
    privateScope,
    kind,
    BindingKind.ArgumentList,
    inGroup,
  );

  scope = scope?.createChildScope(ScopeKind.FunctionBody);

  const body = parseFunctionBody(
    parser,
    (context &
      ~(
        Context.DisallowIn |
        Context.InSwitch |
        Context.InGlobal |
        Context.InIteration |
        Context.InStaticBlock
      )) |
      Context.InMethodOrFunction |
      Context.InReturnContext,
    scope,
    privateScope,
    void 0,
    scope?.parent,
  );

  return parser.finishNode<ESTree.FunctionExpression>(
    {
      type: "FunctionExpression",
      params,
      body,
      async: (kind & PropertyKind.Async) > 0,
      generator: (kind & PropertyKind.Generator) > 0,
      id: null,
    },
    start,
  );
}

/**
 * Parse object literal or object pattern
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param skipInitializer
 * @param inGroup

 */
function parseObjectLiteral(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  skipInitializer: 0 | 1,
  inGroup: 0 | 1,
): ESTree.ObjectExpression {
  /**
   * ObjectLiteral
   *   {}
   * {PropertyDefinitionList }
   *
   * {PropertyDefinitionList }
   *
   * PropertyDefinitionList:
   *   PropertyDefinition
   *   PropertyDefinitionList, PropertyDefinition
   *
   * PropertyDefinition:
   *   { IdentifierReference }
   *   { CoverInitializedName }
   *   { PropertyName:AssignmentExpression }
   *
   * MethodDefinition:
   * ...AssignmentExpression
   *
   * PropertyName:
   *   LiteralPropertyName
   *   ComputedPropertyName
   *   LiteralPropertyName:
   *   IdentifierName
   *   StringLiteral
   *   NumericLiteral
   *
   * ComputedPropertyName: AssignmentExpression
   *
   * CoverInitializedName:
   *   IdentifierReference , Initializer
   *
   * Initializer:
   * =AssignmentExpression
   */
  const expr = parseObjectLiteralOrPattern(
    parser,
    context,
    void 0,
    privateScope,
    skipInitializer,
    inGroup,
    0,
    BindingKind.Empty,
  );

  if (parser.destructible & DestructuringKind.SeenProto) {
    parser.report(Errors.DuplicateProto);
  }

  if (parser.destructible & DestructuringKind.HasToDestruct) {
    parser.report(Errors.InvalidShorthandPropInit);
  }

  // An array or object literal is only an assignment target as a destructuring pattern before `=`, which is
  // handled above, so it can't be the operand of `++` or `--`.
  if (expr.type === "ObjectExpression")
    parser.assignable = AssignmentTargetKind.Invalid;

  return expr as ESTree.ObjectExpression;
}

/**
 * Returns the kind of a method in an object literal that has a modifier in front of its name,
 * and reports an error if the modifier isn't `async`, `get` or `set`.
 *
 * @param parser  Parser object
 * @param modifier The token before the current one
 */
function getModifiedMethodKind(parser: Parser, modifier: Token): PropertyKind {
  switch (modifier) {
    case Token.AsyncKeyword:
      if (parser.flags & Flags.NewLine)
        parser.report(Errors.AsyncRestrictedProd);
      return PropertyKind.Async | PropertyKind.Method;
    case Token.GetKeyword:
      return PropertyKind.Getter;
    case Token.SetKeyword:
      return PropertyKind.Setter;
    case Token.EscapedReserved:
      return parser.report(Errors.InvalidEscapedKeyword);
    default:
      return parser.report(Errors.Unexpected);
  }
}

/**
 * Parse object literal or object pattern
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param skipInitializer Context masks
 * @param inGroup
 * @param kind Binding kind
 * @param origin Binding origin
 */
function parseObjectLiteralOrPattern(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  skipInitializer: 0 | 1,
  inGroup: 0 | 1,
  isPattern: 0 | 1,
  kind: BindingKind,
  origin: Origin = Origin.None,
):
  ESTree.ObjectExpression | ESTree.ObjectPattern | ESTree.AssignmentExpression {
  /**
   *
   * ObjectLiteral :
   *   { }
   *   { PropertyDefinitionList }
   *
   * PropertyDefinitionList :
   *   PropertyDefinition
   *   PropertyDefinitionList, PropertyDefinition
   *
   * PropertyDefinition :
   *   IdentifierName
   *   PropertyName : AssignmentExpression
   *
   * PropertyName :
   *   IdentifierName
   *   StringLiteral
   *   NumericLiteral
   *
   *
   * ObjectBindingPattern :
   *   {}
   *   { BindingPropertyList }
   *   { BindingPropertyList , }
   *
   * BindingPropertyList :
   *   BindingProperty
   *   BindingPropertyList , BindingProperty
   *
   * BindingProperty :
   *   SingleNameBinding
   *   PropertyName : BindingElement
   *
   * SingleNameBinding :
   *   BindingIdentifier Initializer opt
   *
   * PropertyDefinition :
   *   IdentifierName
   *   CoverInitializedName
   *   PropertyName : AssignmentExpression
   *   MethodDefinition
   */

  const { tokenStart: start } = parser;
  // Keep an outer `yield` or `await` for the enclosing arrow parameters, `(a = yield {}) => {}`
  const outerAwaitYield =
    parser.destructible & (DestructuringKind.Await | DestructuringKind.Yield);

  nextToken(parser, context);

  const properties: (
    ESTree.Property | ESTree.SpreadElement | ESTree.RestElement
  )[] = [];
  let destructible = DestructuringKind.None;
  let prototypeCount = 0;
  let invalidTargetRange: [Location, Location] | null = null;
  let shorthandInitRange: [Location, Location] | null = null;

  // `in` is allowed inside the braces, but the right-hand side of `{a} = b` keeps the outer `[~In]`
  const outerContext = context;
  context = (context | Context.DisallowIn) ^ Context.DisallowIn;

  while (parser.getToken() !== Token.RightBrace) {
    const { tokenValue, tokenStart, currentLocation } = parser;
    const token = parser.getToken();
    const previousDestructible = destructible;
    // Start of the value in `key: value`, an error in the value is reported there
    let valueStart = tokenStart;
    parser.invalidTargetRange = null;
    parser.shorthandInitRange = null;

    if (token === Token.Ellipsis) {
      properties.push(
        parseSpreadOrRestElement(
          parser,
          context,
          scope,
          privateScope,
          Token.RightBrace,
          kind,
          inGroup,
          isPattern,
          origin,
        ),
      );
    } else {
      let state = PropertyKind.None;
      let key: ESTree.Expression | null = null;
      let value;
      if (
        parser.getToken() & Token.IsIdentifier ||
        parser.getToken() === Token.EscapedReserved ||
        parser.getToken() === Token.EscapedFutureReserved
      ) {
        key = parseIdentifier(parser, context);

        if (
          parser.getToken() === Token.Comma ||
          parser.getToken() === Token.RightBrace ||
          parser.getToken() === Token.Assign
        ) {
          state |= PropertyKind.Shorthand;

          // An escaped reserved word is not an identifier reference, so it can't
          // be a shorthand property either, e.g. `"use strict"; ({ l\u0065t })`.
          // Property names are scanned with escaped keywords allowed, so an escaped
          // `yield` in a generator arrives as a plain identifier.
          if (
            token === Token.EscapedFutureReserved ||
            (token & Token.IsEscaped &&
              context & Context.InYieldContext &&
              tokenValue === "yield")
          ) {
            parser.report(Errors.InvalidEscapedKeyword);
          }

          // `{ arguments }` is a reference to `arguments`, so it has the same restriction
          // in class field initializers and static blocks as a plain identifier
          if (
            context & Context.InClass &&
            !(context & Context.InMethodOrFunction) &&
            tokenValue === "arguments"
          )
            throw new ParseError(
              tokenStart,
              currentLocation,
              Errors.InvalidClassFieldArgEval,
            );

          if (
            context & Context.Strict &&
            (token & Token.IsEvalOrArguments) === Token.IsEvalOrArguments
          ) {
            destructible |= DestructuringKind.CannotDestruct;
          } else {
            validateBindingIdentifier(parser, context, kind, token, 0);
          }

          scope?.addVarOrBlock(
            context,
            tokenValue,
            kind,
            tokenStart,
            currentLocation,
            origin,
          );

          // `{ await }` and `{ await = 1 }` can't be parameters of an async arrow function
          if ((token & Token.Type) === (Token.AwaitKeyword & Token.Type))
            destructible |= DestructuringKind.Await;

          if (consumeOpt(parser, context | Context.AllowRegExp, Token.Assign)) {
            destructible |= DestructuringKind.HasToDestruct;

            const right = parseExpression(
              parser,
              context,
              privateScope,
              1,
              inGroup,
              parser.tokenStart,
            );

            // `a = 1` in `{a = 1}`, a for head reports it there, `for ({a = 1}.x of y)`
            parser.shorthandInitRange = [tokenStart, parser.startPosition];

            destructible |=
              (parser.destructible & DestructuringKind.Yield
                ? DestructuringKind.Yield
                : 0) |
              (parser.destructible & DestructuringKind.Await
                ? DestructuringKind.Await
                : 0);

            value = parser.finishNode<ESTree.AssignmentPattern>(
              {
                type: "AssignmentPattern",
                left: parser.cloneIdentifier(key),
                right,
              },
              tokenStart,
            );
          } else {
            if (token === Token.EscapedReserved)
              destructible |= DestructuringKind.CannotDestruct;
            value = parser.cloneIdentifier(key);
          }
        } else if (
          consumeOpt(parser, context | Context.AllowRegExp, Token.Colon)
        ) {
          const { tokenStart, currentLocation } = parser;
          valueStart = tokenStart;

          if (tokenValue === "__proto__") prototypeCount++;

          if (parser.getToken() & Token.IsIdentifier) {
            const valueAfterColon = parser.tokenValue;

            value = parsePrimaryExpression(
              parser,
              context,
              privateScope,
              kind,
              0,
              1,
              inGroup,
              1,
              tokenStart,
            );

            const token = parser.getToken();

            value = parseMemberOrUpdateExpression(
              parser,
              context,
              privateScope,
              value,
              inGroup,
              0,
              tokenStart,
            );

            if (
              parser.getToken() === Token.Comma ||
              parser.getToken() === Token.RightBrace
            ) {
              if (
                token === Token.Assign ||
                token === Token.RightBrace ||
                token === Token.Comma
              ) {
                destructible |=
                  parser.destructible & DestructuringKind.Await
                    ? DestructuringKind.Await
                    : 0;
                if (
                  parser.assignable &
                  (AssignmentTargetKind.Invalid |
                    AssignmentTargetKind.WebCompat)
                ) {
                  destructible |= DestructuringKind.CannotDestruct;
                } else {
                  scope?.addVarOrBlock(
                    context,
                    valueAfterColon,
                    kind,
                    tokenStart,
                    currentLocation,
                    origin,
                  );
                }
              } else {
                destructible |=
                  parser.assignable & AssignmentTargetKind.Simple
                    ? DestructuringKind.Assignable
                    : DestructuringKind.CannotDestruct;
              }
            } else if (
              (parser.getToken() & Token.IsAssignOp) ===
              Token.IsAssignOp
            ) {
              if (
                parser.assignable &
                (AssignmentTargetKind.Invalid | AssignmentTargetKind.WebCompat)
              ) {
                destructible |= DestructuringKind.CannotDestruct;
              } else if (token !== Token.Assign) {
                destructible |= DestructuringKind.Assignable;
              } else {
                scope?.addVarOrBlock(
                  context,
                  valueAfterColon,
                  kind,
                  tokenStart,
                  currentLocation,
                  origin,
                );
              }
              value = parseAssignmentExpression(
                parser,
                context,
                privateScope,
                inGroup,
                isPattern,
                tokenStart,
                value,
              );
            } else {
              destructible |= DestructuringKind.CannotDestruct;
              if ((parser.getToken() & Token.IsBinaryOp) === Token.IsBinaryOp) {
                value = parseBinaryExpression(
                  parser,
                  context,
                  privateScope,
                  1,
                  tokenStart,
                  4,
                  token,
                  value,
                );
              }
              if (
                consumeOpt(
                  parser,
                  context | Context.AllowRegExp,
                  Token.QuestionMark,
                )
              ) {
                value = parseConditionalExpression(
                  parser,
                  context,
                  privateScope,
                  value,
                  tokenStart,
                  inGroup,
                );
              }
            }
          } else if (
            (parser.getToken() & Token.IsPatternStart) ===
            Token.IsPatternStart
          ) {
            value =
              parser.getToken() === Token.LeftBracket
                ? parseArrayExpressionOrPattern(
                    parser,
                    context,
                    scope,
                    privateScope,
                    0,
                    inGroup,
                    isPattern,
                    kind,
                    origin,
                  )
                : parseObjectLiteralOrPattern(
                    parser,
                    context,
                    scope,
                    privateScope,
                    0,
                    inGroup,
                    isPattern,
                    kind,
                    origin,
                  );

            destructible = parser.destructible;

            parser.assignable =
              destructible & DestructuringKind.CannotDestruct
                ? AssignmentTargetKind.Invalid
                : AssignmentTargetKind.Simple;

            if (
              parser.getToken() === Token.Comma ||
              parser.getToken() === Token.RightBrace
            ) {
              if (parser.assignable & AssignmentTargetKind.Invalid)
                destructible |= DestructuringKind.CannotDestruct;
            } else if (parser.destructible & DestructuringKind.HasToDestruct) {
              parser.report(Errors.InvalidDestructuringTarget);
            } else if (parser.destructible & DestructuringKind.SeenProto) {
              parser.report(Errors.DuplicateProto);
            } else {
              value = parseMemberOrUpdateExpression(
                parser,
                context,
                privateScope,
                value as ESTree.Expression,
                inGroup,
                0,
                tokenStart,
              );

              destructible =
                parser.assignable &
                (AssignmentTargetKind.Invalid | AssignmentTargetKind.WebCompat)
                  ? DestructuringKind.CannotDestruct
                  : DestructuringKind.Assignable;

              if ((parser.getToken() & Token.IsAssignOp) === Token.IsAssignOp) {
                value = parseAssignmentExpressionOrPattern(
                  parser,
                  context,
                  privateScope,
                  inGroup,
                  isPattern,
                  tokenStart,
                  value,
                );
              } else {
                if (
                  (parser.getToken() & Token.IsBinaryOp) ===
                  Token.IsBinaryOp
                ) {
                  value = parseBinaryExpression(
                    parser,
                    context,
                    privateScope,
                    1,
                    tokenStart,
                    4,
                    token,
                    value,
                  );
                }
                if (
                  consumeOpt(
                    parser,
                    context | Context.AllowRegExp,
                    Token.QuestionMark,
                  )
                ) {
                  value = parseConditionalExpression(
                    parser,
                    context,
                    privateScope,
                    value,
                    tokenStart,
                    inGroup,
                  );
                }
                destructible |=
                  parser.assignable & AssignmentTargetKind.Simple
                    ? DestructuringKind.Assignable
                    : DestructuringKind.CannotDestruct;
              }
            }
          } else {
            value = parseLeftHandSideExpression(
              parser,
              context,
              privateScope,
              1,
              inGroup,
              1,
              context & Context.DisallowIn ? 0 : 1,
            );

            destructible |=
              parser.assignable & AssignmentTargetKind.Simple
                ? DestructuringKind.Assignable
                : DestructuringKind.CannotDestruct;

            if (
              parser.getToken() === Token.Comma ||
              parser.getToken() === Token.RightBrace
            ) {
              if (parser.assignable & AssignmentTargetKind.Invalid)
                destructible |= DestructuringKind.CannotDestruct;
            } else {
              value = parseMemberOrUpdateExpression(
                parser,
                context,
                privateScope,
                value,
                inGroup,
                0,
                tokenStart,
              );

              destructible =
                parser.assignable &
                (AssignmentTargetKind.Invalid | AssignmentTargetKind.WebCompat)
                  ? DestructuringKind.CannotDestruct
                  : DestructuringKind.Assignable;

              if (
                parser.getToken() !== Token.Comma &&
                token !== Token.RightBrace
              ) {
                if (parser.getToken() !== Token.Assign)
                  destructible |= DestructuringKind.CannotDestruct;
                value = parseAssignmentExpression(
                  parser,
                  context,
                  privateScope,
                  inGroup,
                  isPattern,
                  tokenStart,
                  value,
                );
              }
            }
          }
        } else if (parser.getToken() === Token.LeftBracket) {
          destructible |= DestructuringKind.CannotDestruct;
          state |= getModifiedMethodKind(parser, token) | PropertyKind.Computed;

          key = parseComputedPropertyName(
            parser,
            context,
            privateScope,
            inGroup,
          );
          destructible |= parser.assignable;

          value = parseMethodDefinition(
            parser,
            context,
            privateScope,
            state,
            inGroup,
            parser.tokenStart,
          );
        } else if (
          parser.getToken() & Token.IsIdentifier ||
          // Escaped reserved keyword can be used as PropertyName which is NOT a Identifier
          parser.getToken() === Token.EscapedReserved ||
          parser.getToken() === Token.EscapedFutureReserved
        ) {
          destructible |= DestructuringKind.CannotDestruct;
          state |= getModifiedMethodKind(parser, token);
          key = parseIdentifier(parser, context);

          value = parseMethodDefinition(
            parser,
            context,
            privateScope,
            state,
            inGroup,
            parser.tokenStart,
          );
        } else if (parser.getToken() === Token.LeftParen) {
          destructible |= DestructuringKind.CannotDestruct;
          state |= PropertyKind.Method;
          value = parseMethodDefinition(
            parser,
            context,
            privateScope,
            state,
            inGroup,
            parser.tokenStart,
          );
        } else if (parser.getToken() === Token.Multiply) {
          destructible |= DestructuringKind.CannotDestruct;

          if (token === Token.GetKeyword) {
            parser.report(Errors.InvalidGeneratorGetter);
          } else if (token === Token.SetKeyword) {
            parser.report(Errors.InvalidGeneratorSetter);
          } else if (token !== Token.AsyncKeyword) {
            parser.reportUnexpectedToken();
          } else if (parser.flags & Flags.NewLine) {
            parser.report(Errors.AsyncRestrictedProd);
          }

          nextToken(parser, context);

          state |=
            PropertyKind.Generator |
            PropertyKind.Method |
            (token === Token.AsyncKeyword ? PropertyKind.Async : 0);

          if (
            parser.getToken() & Token.IsIdentifier ||
            parser.getToken() === Token.EscapedReserved ||
            parser.getToken() === Token.EscapedFutureReserved
          ) {
            key = parseIdentifier(parser, context);
          } else if (
            (parser.getToken() & Token.IsStringOrNumber) ===
            Token.IsStringOrNumber
          ) {
            key = parseLiteral(parser, context);
          } else if (parser.getToken() === Token.LeftBracket) {
            state |= PropertyKind.Computed;
            key = parseComputedPropertyName(
              parser,
              context,
              privateScope,
              inGroup,
            );
            destructible |= parser.assignable;
          } else {
            parser.reportUnexpectedToken();
          }
          value = parseMethodDefinition(
            parser,
            context,
            privateScope,
            state,
            inGroup,
            parser.tokenStart,
          );
        } else if (
          (parser.getToken() & Token.IsStringOrNumber) ===
          Token.IsStringOrNumber
        ) {
          destructible |= DestructuringKind.CannotDestruct;
          state |= getModifiedMethodKind(parser, token);
          key = parseLiteral(parser, context);

          value = parseMethodDefinition(
            parser,
            context,
            privateScope,
            state,
            inGroup,
            parser.tokenStart,
          );
        } else {
          parser.report(Errors.UnexpectedCharAfterObjLit);
        }
      } else if (
        (parser.getToken() & Token.IsStringOrNumber) ===
        Token.IsStringOrNumber
      ) {
        key = parseLiteral(parser, context);

        if (parser.getToken() === Token.Colon) {
          consume(parser, context | Context.AllowRegExp, Token.Colon);

          const {
            tokenStart,
            tokenValue: valueAfterColon,
            currentLocation,
          } = parser;
          valueStart = tokenStart;

          if (tokenValue === "__proto__") prototypeCount++;

          if (parser.getToken() & Token.IsIdentifier) {
            value = parsePrimaryExpression(
              parser,
              context,
              privateScope,
              kind,
              0,
              1,
              inGroup,
              1,
              tokenStart,
            );

            const token = parser.getToken();

            value = parseMemberOrUpdateExpression(
              parser,
              context,
              privateScope,
              value,
              inGroup,
              0,
              tokenStart,
            );

            if (
              parser.getToken() === Token.Comma ||
              parser.getToken() === Token.RightBrace
            ) {
              if (
                token === Token.Assign ||
                token === Token.RightBrace ||
                token === Token.Comma
              ) {
                if (
                  parser.assignable &
                  (AssignmentTargetKind.Invalid |
                    AssignmentTargetKind.WebCompat)
                ) {
                  destructible |= DestructuringKind.CannotDestruct;
                } else {
                  scope?.addVarOrBlock(
                    context,
                    valueAfterColon,
                    kind,
                    tokenStart,
                    currentLocation,
                    origin,
                  );
                }
              } else {
                destructible |=
                  parser.assignable & AssignmentTargetKind.Simple
                    ? DestructuringKind.Assignable
                    : DestructuringKind.CannotDestruct;
              }
            } else if (parser.getToken() === Token.Assign) {
              if (
                parser.assignable &
                (AssignmentTargetKind.Invalid | AssignmentTargetKind.WebCompat)
              ) {
                destructible |= DestructuringKind.CannotDestruct;
              } else if (token !== Token.Assign) {
                destructible |= DestructuringKind.Assignable;
              } else {
                scope?.addVarOrBlock(
                  context,
                  valueAfterColon,
                  kind,
                  tokenStart,
                  currentLocation,
                  origin,
                );
              }
              value = parseAssignmentExpression(
                parser,
                context,
                privateScope,
                inGroup,
                isPattern,
                tokenStart,
                value,
              );
            } else {
              destructible |= DestructuringKind.CannotDestruct;
              value = parseAssignmentExpression(
                parser,
                context,
                privateScope,
                inGroup,
                isPattern,
                tokenStart,
                value,
              );
            }
          } else if (
            (parser.getToken() & Token.IsPatternStart) ===
            Token.IsPatternStart
          ) {
            value =
              parser.getToken() === Token.LeftBracket
                ? parseArrayExpressionOrPattern(
                    parser,
                    context,
                    scope,
                    privateScope,
                    0,
                    inGroup,
                    isPattern,
                    kind,
                    origin,
                  )
                : parseObjectLiteralOrPattern(
                    parser,
                    context,
                    scope,
                    privateScope,
                    0,
                    inGroup,
                    isPattern,
                    kind,
                    origin,
                  );

            destructible = parser.destructible;

            parser.assignable =
              destructible & DestructuringKind.CannotDestruct
                ? AssignmentTargetKind.Invalid
                : AssignmentTargetKind.Simple;

            if (
              parser.getToken() === Token.Comma ||
              parser.getToken() === Token.RightBrace
            ) {
              if (parser.assignable & AssignmentTargetKind.Invalid) {
                destructible |= DestructuringKind.CannotDestruct;
              }
            } else if (
              (parser.destructible & DestructuringKind.HasToDestruct) !==
              DestructuringKind.HasToDestruct
            ) {
              if (parser.destructible & DestructuringKind.SeenProto)
                parser.report(Errors.DuplicateProto);

              value = parseMemberOrUpdateExpression(
                parser,
                context,
                privateScope,
                value as ESTree.Expression,
                inGroup,
                0,
                tokenStart,
              );
              destructible =
                parser.assignable &
                (AssignmentTargetKind.Invalid | AssignmentTargetKind.WebCompat)
                  ? DestructuringKind.CannotDestruct
                  : DestructuringKind.Assignable;

              if ((parser.getToken() & Token.IsAssignOp) === Token.IsAssignOp) {
                value = parseAssignmentExpressionOrPattern(
                  parser,
                  context,
                  privateScope,
                  inGroup,
                  isPattern,
                  tokenStart,
                  value,
                );
              } else {
                if (
                  (parser.getToken() & Token.IsBinaryOp) ===
                  Token.IsBinaryOp
                ) {
                  value = parseBinaryExpression(
                    parser,
                    context,
                    privateScope,
                    1,
                    tokenStart,
                    4,
                    token,
                    value,
                  );
                }
                if (
                  consumeOpt(
                    parser,
                    context | Context.AllowRegExp,
                    Token.QuestionMark,
                  )
                ) {
                  value = parseConditionalExpression(
                    parser,
                    context,
                    privateScope,
                    value,
                    tokenStart,
                    inGroup,
                  );
                }
                destructible |=
                  parser.assignable & AssignmentTargetKind.Simple
                    ? DestructuringKind.Assignable
                    : DestructuringKind.CannotDestruct;
              }
            }
          } else {
            value = parseLeftHandSideExpression(
              parser,
              context,
              privateScope,
              1,
              inGroup,
              1,
              context & Context.DisallowIn ? 0 : 1,
            );

            destructible |=
              parser.assignable & AssignmentTargetKind.Simple
                ? DestructuringKind.Assignable
                : DestructuringKind.CannotDestruct;

            if (
              parser.getToken() === Token.Comma ||
              parser.getToken() === Token.RightBrace
            ) {
              if (parser.assignable & AssignmentTargetKind.Invalid) {
                destructible |= DestructuringKind.CannotDestruct;
              }
            } else {
              value = parseMemberOrUpdateExpression(
                parser,
                context,
                privateScope,
                value,
                inGroup,
                0,
                tokenStart,
              );

              destructible =
                parser.assignable & AssignmentTargetKind.Simple
                  ? DestructuringKind.Assignable
                  : DestructuringKind.CannotDestruct;

              if (
                parser.getToken() !== Token.Comma &&
                parser.getToken() !== Token.RightBrace
              ) {
                if (parser.getToken() !== Token.Assign)
                  destructible |= DestructuringKind.CannotDestruct;
                value = parseAssignmentExpression(
                  parser,
                  context,
                  privateScope,
                  inGroup,
                  isPattern,
                  tokenStart,
                  value,
                );
              }
            }
          }
        } else if (parser.getToken() === Token.LeftParen) {
          state |= PropertyKind.Method;
          value = parseMethodDefinition(
            parser,
            context,
            privateScope,
            state,
            inGroup,
            parser.tokenStart,
          );
          destructible = DestructuringKind.CannotDestruct;
        } else {
          parser.report(Errors.InvalidObjLitKey);
        }
      } else if (parser.getToken() === Token.LeftBracket) {
        key = parseComputedPropertyName(parser, context, privateScope, inGroup);

        destructible |=
          parser.destructible & DestructuringKind.Yield
            ? DestructuringKind.Yield
            : 0;

        state |= PropertyKind.Computed;

        if (parser.getToken() === Token.Colon) {
          nextToken(parser, context | Context.AllowRegExp); // skip ':'

          const { tokenStart, tokenValue, currentLocation } = parser;
          valueStart = tokenStart;

          if (parser.getToken() & Token.IsIdentifier) {
            value = parsePrimaryExpression(
              parser,
              context,
              privateScope,
              kind,
              0,
              1,
              inGroup,
              1,
              tokenStart,
            );

            const token = parser.getToken();

            value = parseMemberOrUpdateExpression(
              parser,
              context,
              privateScope,
              value,
              inGroup,
              0,
              tokenStart,
            );

            if ((parser.getToken() & Token.IsAssignOp) === Token.IsAssignOp) {
              destructible |=
                parser.assignable & AssignmentTargetKind.Simple
                  ? token === Token.Assign
                    ? 0
                    : DestructuringKind.Assignable
                  : DestructuringKind.CannotDestruct;
              if (
                parser.assignable & AssignmentTargetKind.Simple &&
                token === Token.Assign
              ) {
                scope?.addVarOrBlock(
                  context,
                  tokenValue,
                  kind,
                  tokenStart,
                  currentLocation,
                  origin,
                );
              }
              value = parseAssignmentExpressionOrPattern(
                parser,
                context,
                privateScope,
                inGroup,
                isPattern,
                tokenStart,
                value,
              );
            } else if (
              parser.getToken() === Token.Comma ||
              parser.getToken() === Token.RightBrace
            ) {
              if (
                token === Token.Assign ||
                token === Token.RightBrace ||
                token === Token.Comma
              ) {
                if (
                  parser.assignable &
                  (AssignmentTargetKind.Invalid |
                    AssignmentTargetKind.WebCompat)
                ) {
                  destructible |= DestructuringKind.CannotDestruct;
                } else {
                  scope?.addVarOrBlock(
                    context,
                    tokenValue,
                    kind,
                    tokenStart,
                    currentLocation,
                    origin,
                  );
                }
              } else {
                destructible |=
                  parser.assignable & AssignmentTargetKind.Simple
                    ? DestructuringKind.Assignable
                    : DestructuringKind.CannotDestruct;
              }
            } else {
              destructible |= DestructuringKind.CannotDestruct;
              value = parseAssignmentExpression(
                parser,
                context,
                privateScope,
                inGroup,
                isPattern,
                tokenStart,
                value,
              );
            }
          } else if (
            (parser.getToken() & Token.IsPatternStart) ===
            Token.IsPatternStart
          ) {
            value =
              parser.getToken() === Token.LeftBracket
                ? parseArrayExpressionOrPattern(
                    parser,
                    context,
                    scope,
                    privateScope,
                    0,
                    inGroup,
                    isPattern,
                    kind,
                    origin,
                  )
                : parseObjectLiteralOrPattern(
                    parser,
                    context,
                    scope,
                    privateScope,
                    0,
                    inGroup,
                    isPattern,
                    kind,
                    origin,
                  );

            destructible = parser.destructible;

            parser.assignable =
              destructible & DestructuringKind.CannotDestruct
                ? AssignmentTargetKind.Invalid
                : AssignmentTargetKind.Simple;

            if (
              parser.getToken() === Token.Comma ||
              parser.getToken() === Token.RightBrace
            ) {
              if (parser.assignable & AssignmentTargetKind.Invalid)
                destructible |= DestructuringKind.CannotDestruct;
            } else if (destructible & DestructuringKind.HasToDestruct) {
              parser.report(Errors.InvalidShorthandPropInit);
            } else if (destructible & DestructuringKind.SeenProto) {
              parser.report(Errors.DuplicateProto);
            } else {
              value = parseMemberOrUpdateExpression(
                parser,
                context,
                privateScope,
                value as ESTree.Expression,
                inGroup,
                0,
                tokenStart,
              );

              destructible =
                parser.assignable &
                (AssignmentTargetKind.Invalid | AssignmentTargetKind.WebCompat)
                  ? destructible | DestructuringKind.CannotDestruct
                  : DestructuringKind.Assignable;

              if ((parser.getToken() & Token.IsAssignOp) === Token.IsAssignOp) {
                if (parser.getToken() !== Token.Assign)
                  destructible |= DestructuringKind.CannotDestruct;
                value = parseAssignmentExpressionOrPattern(
                  parser,
                  context,
                  privateScope,
                  inGroup,
                  isPattern,
                  tokenStart,
                  value,
                );
              } else {
                if (
                  (parser.getToken() & Token.IsBinaryOp) ===
                  Token.IsBinaryOp
                ) {
                  value = parseBinaryExpression(
                    parser,
                    context,
                    privateScope,
                    1,
                    tokenStart,
                    4,
                    token,
                    value,
                  );
                }
                if (
                  consumeOpt(
                    parser,
                    context | Context.AllowRegExp,
                    Token.QuestionMark,
                  )
                ) {
                  value = parseConditionalExpression(
                    parser,
                    context,
                    privateScope,
                    value,
                    tokenStart,
                    inGroup,
                  );
                }
                destructible |=
                  parser.assignable & AssignmentTargetKind.Simple
                    ? DestructuringKind.Assignable
                    : DestructuringKind.CannotDestruct;
              }
            }
          } else {
            value = parseLeftHandSideExpression(
              parser,
              context,
              privateScope,
              1,
              inGroup,
              1,
              context & Context.DisallowIn ? 0 : 1,
            );

            destructible |=
              parser.assignable & AssignmentTargetKind.Simple
                ? DestructuringKind.Assignable
                : DestructuringKind.CannotDestruct;

            if (
              parser.getToken() === Token.Comma ||
              parser.getToken() === Token.RightBrace
            ) {
              if (parser.assignable & AssignmentTargetKind.Invalid)
                destructible |= DestructuringKind.CannotDestruct;
            } else {
              value = parseMemberOrUpdateExpression(
                parser,
                context,
                privateScope,
                value,
                inGroup,
                0,
                tokenStart,
              );

              destructible =
                parser.assignable & AssignmentTargetKind.Simple
                  ? DestructuringKind.Assignable
                  : DestructuringKind.CannotDestruct;

              if (
                parser.getToken() !== Token.Comma &&
                parser.getToken() !== Token.RightBrace
              ) {
                if (parser.getToken() !== Token.Assign)
                  destructible |= DestructuringKind.CannotDestruct;
                value = parseAssignmentExpression(
                  parser,
                  context,
                  privateScope,
                  inGroup,
                  isPattern,
                  tokenStart,
                  value,
                );
              }
            }
          }
        } else if (parser.getToken() === Token.LeftParen) {
          state |= PropertyKind.Method;

          value = parseMethodDefinition(
            parser,
            context,
            privateScope,
            state,
            inGroup,
            parser.tokenStart,
          );

          destructible = DestructuringKind.CannotDestruct;
        } else {
          parser.report(Errors.InvalidComputedPropName);
        }
      } else if (token === Token.Multiply) {
        consume(parser, context | Context.AllowRegExp, Token.Multiply);

        state |= PropertyKind.Generator;

        if (
          parser.getToken() & Token.IsIdentifier ||
          parser.getToken() === Token.EscapedReserved ||
          parser.getToken() === Token.EscapedFutureReserved
        ) {
          const token = parser.getToken();

          key = parseIdentifier(parser, context);

          state |= PropertyKind.Method;

          if (parser.getToken() === Token.LeftParen) {
            destructible |= DestructuringKind.CannotDestruct;
            value = parseMethodDefinition(
              parser,
              context,
              privateScope,
              state,
              inGroup,
              parser.tokenStart,
            );
          } else {
            throw new ParseError(
              parser.tokenStart,
              parser.currentLocation,
              token === Token.AsyncKeyword
                ? Errors.InvalidAsyncGetter
                : token === Token.GetKeyword ||
                    parser.getToken() === Token.SetKeyword
                  ? Errors.InvalidGetSetGenerator
                  : Errors.InvalidGenMethodShorthand,
              KeywordDescTable[token & Token.Type],
            );
          }
        } else if (
          (parser.getToken() & Token.IsStringOrNumber) ===
          Token.IsStringOrNumber
        ) {
          destructible |= DestructuringKind.CannotDestruct;
          key = parseLiteral(parser, context);
          state |= PropertyKind.Method;
          value = parseMethodDefinition(
            parser,
            context,
            privateScope,
            state,
            inGroup,
            parser.tokenStart,
          );
        } else if (parser.getToken() === Token.LeftBracket) {
          destructible |= DestructuringKind.CannotDestruct;
          state |= PropertyKind.Computed | PropertyKind.Method;
          key = parseComputedPropertyName(
            parser,
            context,
            privateScope,
            inGroup,
          );
          value = parseMethodDefinition(
            parser,
            context,
            privateScope,
            state,
            inGroup,
            parser.tokenStart,
          );
        } else {
          parser.report(Errors.InvalidObjLitKeyStar);
        }
      } else {
        parser.reportUnexpectedToken();
      }

      destructible |=
        parser.destructible &
        (DestructuringKind.Await | DestructuringKind.Yield);

      parser.destructible = destructible;

      properties.push(
        parser.finishNode<ESTree.Property>(
          {
            type: "Property",
            key: key as ESTree.Expression,
            value,
            kind: !(state & PropertyKind.GetSet)
              ? "init"
              : state & PropertyKind.Setter
                ? "set"
                : "get",
            computed: (state & PropertyKind.Computed) > 0,
            method: (state & PropertyKind.Method) > 0,
            shorthand: (state & PropertyKind.Shorthand) > 0,
          },
          tokenStart,
        ),
      );
    }

    destructible |= previousDestructible | parser.destructible;

    if (
      destructible & DestructuringKind.CannotDestruct &&
      !(previousDestructible & DestructuringKind.CannotDestruct)
    ) {
      const property = properties[properties.length - 1];
      invalidTargetRange = invalidTargetRangeOf(
        parser,
        property.type === "Property" ? property.value : property,
        valueStart,
      );
    }

    if (
      destructible & DestructuringKind.HasToDestruct &&
      !(previousDestructible & DestructuringKind.HasToDestruct)
    ) {
      shorthandInitRange = parser.shorthandInitRange;
    }

    if (parser.getToken() !== Token.Comma) break;
    nextToken(parser, context);
  }

  consume(parser, context, Token.RightBrace);

  if (prototypeCount > 1) destructible |= DestructuringKind.SeenProto;

  const node = parser.finishNode(
    {
      type: isPattern ? "ObjectPattern" : "ObjectExpression",
      properties,
    } as ESTree.ObjectExpression | ESTree.ObjectPattern,
    start,
  );

  parser.invalidTargetRange = invalidTargetRange;
  parser.shorthandInitRange = shorthandInitRange;

  if (!skipInitializer && parser.getToken() & Token.IsAssignOp) {
    return parseArrayOrObjectAssignmentPattern(
      parser,
      outerContext,
      privateScope,
      destructible,
      inGroup,
      isPattern,
      start,
      node,
    );
  }

  parser.destructible = destructible | outerAwaitYield;

  return node;
}

/**
 * Parses method formals
 *
 * @param parser parser object
 * @param context context masks
 * @param kind
 * @param type Binding kind
 * @param inGroup
 */
function parseMethodFormals(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  kind: PropertyKind,
  type: BindingKind,
  inGroup: 0 | 1,
): ESTree.Parameter[] {
  // FormalParameter[Yield,GeneratorParameter] :
  //   BindingElement[?Yield, ?GeneratorParameter]

  consume(parser, context, Token.LeftParen);

  const params: (ESTree.AssignmentPattern | ESTree.Parameter)[] = [];

  // Drop what the parameters of an enclosing function left behind, so that
  // `function f(eval, a = class { m(b) { b } }) {}` checks only the inner list
  parser.flags &= ~(
    Flags.NonSimpleParameterList |
    Flags.StrictEvalArguments |
    Flags.HasStrictReserved
  );
  parser.strictReservedRange = null;

  if (parser.getToken() === Token.RightParen) {
    if (kind & PropertyKind.Setter) {
      parser.report(Errors.AccessorWrongArgs, "Setter", "one", "");
    }
    nextToken(parser, context);
    return params;
  }

  // Parameters are behind the function boundary. Yield/await recorded while parsing them
  // belong to this function, not to an enclosing arrow parameter list.
  const previousAwaitYield =
    parser.destructible & (DestructuringKind.Yield | DestructuringKind.Await);
  const previousFirstAwaitLocation = parser.firstAwaitLocation;
  const previousFirstYieldLocation = parser.firstYieldLocation;
  parser.destructible &= ~(DestructuringKind.Yield | DestructuringKind.Await);
  parser.firstAwaitLocation = null;
  parser.firstYieldLocation = null;

  if (kind & PropertyKind.Getter) {
    parser.report(Errors.AccessorWrongArgs, "Getter", "no", "s");
  }
  if (kind & PropertyKind.Setter && parser.getToken() === Token.Ellipsis) {
    parser.report(Errors.BadSetterRestParameter);
  }

  context = (context | Context.DisallowIn) ^ Context.DisallowIn;

  let setterArgs = 0;
  let isNonSimpleParameterList: 0 | 1 = 0;

  while (parser.getToken() !== Token.Comma) {
    let left = null;
    const { tokenStart } = parser;

    if (parser.getToken() & Token.IsIdentifier) {
      if ((context & Context.Strict) === 0) {
        if (
          (parser.getToken() & Token.FutureReserved) ===
          Token.FutureReserved
        ) {
          parser.flags |= Flags.HasStrictReserved;
          parser.strictReservedRange ??= [tokenStart, parser.currentLocation];
        }

        if (
          (parser.getToken() & Token.IsEvalOrArguments) ===
          Token.IsEvalOrArguments
        ) {
          parser.flags |= Flags.StrictEvalArguments;
        }
      }

      left = parseAndClassifyIdentifier(parser, context, scope, type);
    } else {
      if (parser.getToken() === Token.LeftBrace) {
        left = parseObjectLiteralOrPattern(
          parser,
          context,
          scope,
          privateScope,
          1,
          inGroup,
          1,
          type,
        );
      } else if (parser.getToken() === Token.LeftBracket) {
        left = parseArrayExpressionOrPattern(
          parser,
          context,
          scope,
          privateScope,
          1,
          inGroup,
          1,
          type,
        );
      } else if (parser.getToken() === Token.Ellipsis) {
        left = parseSpreadOrRestElement(
          parser,
          context,
          scope,
          privateScope,
          Token.RightParen,
          type,
          inGroup,
          1,
        );
      } else if (parser.getToken() === Token.Assign) {
        // A default value needs a name or a pattern before it
        parser.report(Errors.UnexpectedToken, "=");
      }

      isNonSimpleParameterList = 1;

      if (
        parser.destructible &
        (DestructuringKind.Assignable | DestructuringKind.CannotDestruct)
      )
        parser.report(Errors.InvalidBindingDestruct);
    }

    if (parser.getToken() === Token.Assign) {
      nextToken(parser, context | Context.AllowRegExp);

      isNonSimpleParameterList = 1;

      const right = parseExpression(
        parser,
        context,
        privateScope,
        1,
        0,
        parser.tokenStart,
      );

      left = parser.finishNode<ESTree.AssignmentPattern>(
        {
          type: "AssignmentPattern",
          left: left as ESTree.BindingPattern | ESTree.Identifier,
          right,
        },
        tokenStart,
      );
    }

    setterArgs++;

    params.push(left as any);

    if (!consumeOpt(parser, context, Token.Comma)) break;
    if (parser.getToken() === Token.RightParen) {
      // allow the trailing comma
      break;
    }
  }

  if (kind & PropertyKind.Setter && setterArgs !== 1) {
    parser.report(Errors.AccessorWrongArgs, "Setter", "one", "");
  }

  scope?.reportScopeError();
  if (isNonSimpleParameterList) parser.flags |= Flags.NonSimpleParameterList;

  parser.destructible =
    (parser.destructible &
      ~(DestructuringKind.Yield | DestructuringKind.Await)) |
    previousAwaitYield;
  parser.firstAwaitLocation = previousFirstAwaitLocation;
  parser.firstYieldLocation = previousFirstYieldLocation;

  consume(parser, context, Token.RightParen);

  return params;
}

/**
 * Parse computed property name
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseComputedPropertyName(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
): ESTree.Expression {
  // ComputedPropertyName :
  //   [ AssignmentExpression ]
  nextToken(parser, context | Context.AllowRegExp);
  const key = parseExpression(
    parser,
    (context | Context.DisallowIn) ^ Context.DisallowIn,
    privateScope,
    1,
    inGroup,
    parser.tokenStart,
  );
  consume(parser, context, Token.RightBracket);
  return key;
}

/**
 * Parses an expression which has been parenthesised, or arrow head
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param privateScope
 * @param canAssign
 * @param kind Binding kind
 * @param start Start index
 * @param origin Origin
 */
function parseParenthesizedExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  canAssign: 0 | 1,
  kind: BindingKind,
  start: Location,
  origin: Origin,
): any {
  parser.flags =
    (parser.flags | Flags.NonSimpleParameterList) ^
    Flags.NonSimpleParameterList;

  const parenthesesStart = parser.tokenStart;

  nextToken(parser, context | Context.AllowRegExp);

  const scope = parser
    .createScopeIfLexical()
    ?.createChildScope(ScopeKind.ArrowParams);

  // `in` is allowed inside the parentheses, but an arrow body is `ConciseBody[?In]`
  // and keeps the outer `[~In]`, as in `for (() => a in b;;);`
  const arrowContext = context;
  context = (context | Context.DisallowIn) ^ Context.DisallowIn;

  if (consumeOpt(parser, context, Token.RightParen)) {
    // Not valid expression syntax, but this is valid in an arrow function
    // with no params: `() => body`.
    return parseParenthesizedArrow(
      parser,
      arrowContext,
      scope,
      privateScope,
      [],
      canAssign,
      0,
      start,
      origin,
    );
  }

  let destructible = DestructuringKind.None;

  const previousAwaitYield =
    parser.destructible & (DestructuringKind.Yield | DestructuringKind.Await);
  parser.destructible &= ~(DestructuringKind.Yield | DestructuringKind.Await);
  const previousFirstAwaitLocation = parser.firstAwaitLocation;
  parser.firstAwaitLocation = null;
  const previousFirstYieldLocation = parser.firstYieldLocation;
  parser.firstYieldLocation = null;

  let expr;
  let expressions: (
    ESTree.Expression | ESTree.SpreadElement | ESTree.RestElement
  )[] = [];
  let isSequence: 0 | 1 = 0;
  let isNonSimpleParameterList: 0 | 1 = 0;
  let hasStrictReserved: 0 | 1 = 0;

  const tokenAfterParenthesesStart = parser.tokenStart;

  parser.assignable = AssignmentTargetKind.Simple;

  while (parser.getToken() !== Token.RightParen) {
    const { tokenStart, currentLocation } = parser;
    const token = parser.getToken();

    if (token & Token.IsIdentifier) {
      scope?.addBlockName(
        context,
        parser.tokenValue,
        BindingKind.ArgumentList,
        tokenStart,
        currentLocation,
      );

      if ((token & Token.IsEvalOrArguments) === Token.IsEvalOrArguments) {
        isNonSimpleParameterList = 1;
      } else if ((token & Token.FutureReserved) === Token.FutureReserved) {
        hasStrictReserved = 1;
      }

      expr = parsePrimaryExpression(
        parser,
        context,
        privateScope,
        kind,
        0,
        1,
        1,
        1,
        tokenStart,
        Origin.None,
      );

      if (
        parser.getToken() === Token.RightParen ||
        parser.getToken() === Token.Comma
      ) {
        if (
          parser.assignable &
          (AssignmentTargetKind.Invalid | AssignmentTargetKind.WebCompat)
        ) {
          destructible |= DestructuringKind.CannotDestruct;
          isNonSimpleParameterList = 1;
        }
      } else {
        if (parser.getToken() === Token.Assign) {
          isNonSimpleParameterList = 1;
          if (parser.assignable & AssignmentTargetKind.WebCompat)
            destructible |= DestructuringKind.CannotDestruct;
        } else {
          destructible |= DestructuringKind.CannotDestruct;
        }

        expr = parseMemberOrUpdateExpression(
          parser,
          context,
          privateScope,
          expr,
          /* inGroup */ 1,
          0,
          tokenStart,
        );

        if (
          parser.getToken() !== Token.RightParen &&
          parser.getToken() !== Token.Comma
        ) {
          expr = parseAssignmentExpression(
            parser,
            context,
            privateScope,
            1,
            0,
            tokenStart,
            expr,
          );
        }
      }

      // `(a = yield, {b}) => 1`: a later pattern resets parser.destructible
      destructible |=
        parser.destructible &
        (DestructuringKind.Await | DestructuringKind.Yield);
    } else if ((token & Token.IsPatternStart) === Token.IsPatternStart) {
      expr =
        token === Token.LeftBrace
          ? parseObjectLiteralOrPattern(
              parser,
              context,
              scope,
              privateScope,
              0,
              1,
              0,
              kind,
            )
          : parseArrayExpressionOrPattern(
              parser,
              context,
              scope,
              privateScope,
              0,
              1,
              0,
              kind,
            );

      destructible |= parser.destructible;

      isNonSimpleParameterList = 1;

      parser.assignable = AssignmentTargetKind.Invalid;

      if (
        parser.getToken() !== Token.RightParen &&
        parser.getToken() !== Token.Comma
      ) {
        if (destructible & DestructuringKind.HasToDestruct)
          parser.report(Errors.InvalidPatternTail);

        expr = parseMemberOrUpdateExpression(
          parser,
          context,
          privateScope,
          expr as ESTree.Expression,
          /* inGroup */ 1,
          0,
          tokenStart,
        );

        destructible |= DestructuringKind.CannotDestruct;

        if (
          parser.getToken() !== Token.RightParen &&
          parser.getToken() !== Token.Comma
        ) {
          expr = parseAssignmentExpression(
            parser,
            context,
            privateScope,
            1,
            0,
            tokenStart,
            expr,
          );
        }
      }
    } else if (token === Token.Ellipsis) {
      expr = parseSpreadOrRestElement(
        parser,
        context,
        scope,
        privateScope,
        Token.RightParen,
        kind,
        1,
        0,
      );

      if (parser.destructible & DestructuringKind.CannotDestruct)
        parser.report(Errors.InvalidRestArg);

      isNonSimpleParameterList = 1;

      if (
        isSequence &&
        (parser.getToken() === Token.RightParen ||
          parser.getToken() === Token.Comma)
      ) {
        expressions.push(expr);
      }
      // A rest parameter can't be a member expression, keep `Assignable` for the `=>` check, `(...a.b) => 1`
      destructible |=
        (parser.destructible & DestructuringKind.Assignable) |
        DestructuringKind.HasToDestruct;
      break;
    } else {
      // Not arrow parameters any more, so an earlier object literal is an expression, `({a = 1}, 2)`
      if (destructible & DestructuringKind.SeenProto)
        parser.report(Errors.DuplicateProto);
      if (destructible & DestructuringKind.HasToDestruct)
        parser.report(Errors.InvalidShorthandPropInit);

      destructible |= DestructuringKind.CannotDestruct;

      expr = parseExpression(parser, context, privateScope, 1, 1, tokenStart);

      if (
        isSequence &&
        (parser.getToken() === Token.RightParen ||
          parser.getToken() === Token.Comma)
      ) {
        expressions.push(expr);
      }

      if (parser.getToken() === Token.Comma) {
        if (!isSequence) {
          isSequence = 1;
          expressions = [expr];
        }
      }

      if (isSequence) {
        while (consumeOpt(parser, context | Context.AllowRegExp, Token.Comma)) {
          expressions.push(
            parseExpression(
              parser,
              context,
              privateScope,
              1,
              1,
              parser.tokenStart,
            ),
          );
        }

        parser.assignable = AssignmentTargetKind.Invalid;

        expr = parser.finishNode<ESTree.SequenceExpression>(
          {
            type: "SequenceExpression",
            expressions: expressions as ESTree.Expression[],
          },
          tokenAfterParenthesesStart,
        );
      }

      consume(parser, context, Token.RightParen);

      parser.destructible =
        destructible |
        (parser.destructible &
          (DestructuringKind.Await | DestructuringKind.Yield)) |
        previousAwaitYield;

      if (previousFirstAwaitLocation) {
        parser.firstAwaitLocation = previousFirstAwaitLocation;
      }
      if (previousFirstYieldLocation) {
        parser.firstYieldLocation = previousFirstYieldLocation;
      }

      return parser.options.preserveParens
        ? parser.finishNode<ESTree.ParenthesizedExpression>(
            {
              type: "ParenthesizedExpression",
              expression: expr,
            },
            parenthesesStart,
          )
        : expr;
    }

    if (
      isSequence &&
      (parser.getToken() === Token.RightParen ||
        parser.getToken() === Token.Comma)
    ) {
      expressions.push(expr);
    }

    if (!consumeOpt(parser, context | Context.AllowRegExp, Token.Comma)) break;

    if (!isSequence) {
      isSequence = 1;
      expressions = [expr];
    }

    if (parser.getToken() === Token.RightParen) {
      destructible |= DestructuringKind.HasToDestruct;
      break;
    }
  }

  if (isSequence) {
    parser.assignable = AssignmentTargetKind.Invalid;

    expr = parser.finishNode<ESTree.SequenceExpression>(
      {
        type: "SequenceExpression",
        expressions: expressions as ESTree.Expression[],
      },
      tokenAfterParenthesesStart,
    );
  }

  consume(parser, context, Token.RightParen);

  if (
    destructible & DestructuringKind.CannotDestruct &&
    destructible & DestructuringKind.HasToDestruct
  )
    parser.report(Errors.CantAssignToValidRHS);

  destructible |=
    (parser.destructible & DestructuringKind.Yield
      ? DestructuringKind.Yield
      : 0) |
    (parser.destructible & DestructuringKind.Await
      ? DestructuringKind.Await
      : 0);

  if (parser.getToken() === Token.Arrow) {
    if (
      destructible &
      (DestructuringKind.Assignable | DestructuringKind.CannotDestruct)
    )
      parser.report(Errors.InvalidArrowDestructLHS);
    if (
      context & (Context.InAwaitContext | Context.Module) &&
      destructible & DestructuringKind.Await
    ) {
      const loc = parser.firstAwaitLocation!;
      if (loc)
        throw new ParseError(loc.start, loc.end, Errors.AwaitInParameter);
      parser.report(Errors.AwaitInParameter);
    }
    if (
      context & (Context.Strict | Context.InYieldContext) &&
      destructible & DestructuringKind.Yield
    ) {
      const loc = parser.firstYieldLocation!;
      if (loc)
        throw new ParseError(loc.start, loc.end, Errors.YieldInParameter);
      parser.report(Errors.YieldInParameter);
    }
    if (isNonSimpleParameterList) parser.flags |= Flags.NonSimpleParameterList;
    if (hasStrictReserved) parser.flags |= Flags.HasStrictReserved;
    parser.destructible |= previousAwaitYield;

    if (previousFirstAwaitLocation) {
      parser.firstAwaitLocation = previousFirstAwaitLocation;
    }
    if (previousFirstYieldLocation) {
      parser.firstYieldLocation = previousFirstYieldLocation;
    }

    return parseParenthesizedArrow(
      parser,
      arrowContext,
      scope,
      privateScope,
      isSequence ? expressions : [expr],
      canAssign,
      0,
      start,
      origin,
    );
  }

  if (destructible & DestructuringKind.SeenProto) {
    parser.report(Errors.DuplicateProto);
  }

  if (destructible & DestructuringKind.HasToDestruct) {
    parser.report(Errors.IncompleteArrow);
  }

  parser.destructible =
    ((parser.destructible | DestructuringKind.Yield) ^
      DestructuringKind.Yield) |
    destructible |
    previousAwaitYield;

  if (previousFirstAwaitLocation) {
    parser.firstAwaitLocation = previousFirstAwaitLocation;
  }
  if (previousFirstYieldLocation) {
    parser.firstYieldLocation = previousFirstYieldLocation;
  }

  return parser.options.preserveParens
    ? parser.finishNode<ESTree.ParenthesizedExpression>(
        {
          type: "ParenthesizedExpression",
          expression: expr,
        },
        parenthesesStart,
      )
    : expr;
}

/**
 * Parses either an identifier or an arrow function
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param allowRegExp Whether the token after the identifier may start a regular expression
 */
function parseIdentifierOrArrow(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  allowRegExp: 0 | 1 = 0,
  canAssign: 0 | 1 = 1,
): ESTree.Identifier | ESTree.ArrowFunctionExpression {
  const { tokenValue, tokenStart, currentLocation } = parser;

  let isNonSimpleParameterList: 0 | 1 = 0;
  let hasStrictReserved: 0 | 1 = 0;

  if (
    (parser.getToken() & Token.IsEvalOrArguments) ===
    Token.IsEvalOrArguments
  ) {
    isNonSimpleParameterList = 1;
  } else if (
    (parser.getToken() & Token.FutureReserved) ===
    Token.FutureReserved
  ) {
    hasStrictReserved = 1;
  }

  const expr = parseIdentifier(parser, context, allowRegExp);
  parser.assignable = AssignmentTargetKind.Simple;
  if (parser.getToken() === Token.Arrow) {
    if (!canAssign) parser.report(Errors.InvalidAssignmentTarget);
    const scope = parser.options.lexical
      ? createArrowHeadParsingScope(
          parser,
          context,
          tokenValue,
          tokenStart,
          currentLocation,
        )
      : undefined;

    // Like `parseArrowFromIdentifier`, don't keep the flag from an earlier arrow with an
    // expression body, `(a = 1) => 1; await => { "use strict" }`
    parser.flags &= ~Flags.NonSimpleParameterList;
    if (isNonSimpleParameterList) parser.flags |= Flags.NonSimpleParameterList;
    if (hasStrictReserved) parser.flags |= Flags.HasStrictReserved;

    return parseArrowFunctionExpression(
      parser,
      context,
      scope,
      privateScope,
      [expr],
      /* isAsync */ 0,
      tokenStart,
    );
  }
  return expr;
}

/**
 * Parse arrow function expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param privateScope
 * @param value
 * @param expr
 * @param inNew
 * @param canAssign
 * @param isAsync
 * @param start Start index
 * @param origin
 */
function parseArrowFromIdentifier(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  value: any,
  expr: ESTree.Expression,
  inNew: 0 | 1,
  canAssign: 0 | 1,
  isAsync: 0 | 1,
  start: Location,
  origin: Origin = Origin.None,
): ESTree.ArrowFunctionExpression {
  if (!canAssign) parser.report(Errors.InvalidAssignmentTarget);
  if (inNew) parser.report(Errors.InvalidAsyncArrow);
  parser.flags &= ~Flags.NonSimpleParameterList;
  const scope = parser.options.lexical
    ? createArrowHeadParsingScope(
        parser,
        context,
        value,
        start,
        parser.currentLocation,
      )
    : void 0;

  return parseArrowFunctionExpression(
    parser,
    context,
    scope,
    privateScope,
    [expr],
    isAsync,
    start,
    origin,
  );
}

/**
 * Parse arrow function expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope
 * @param privateScope
 * @param params
 * @param canAssign
 * @param isAsync
 * @param start Start index
 * @param origin Origin
 */
function parseParenthesizedArrow(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  params: any,
  canAssign: 0 | 1,
  isAsync: 0 | 1,
  start: Location,
  origin: Origin = Origin.None,
): ESTree.ArrowFunctionExpression {
  if (!canAssign) parser.report(Errors.InvalidAssignmentTarget);

  for (let i = 0; i < params.length; ++i)
    reinterpretToPattern(parser, params[i]);

  return parseArrowFunctionExpression(
    parser,
    context,
    scope,
    privateScope,
    params,
    isAsync,
    start,
    origin,
  );
}

/**
 * Parse arrow function expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param scope
 * @param privateScope
 * @param params
 * @param isAsync
 * @param start Start index
 * @param origin Origin
 */
function parseArrowFunctionExpression(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  params: any,
  isAsync: 0 | 1,
  start: Location,
  origin: Origin = Origin.None,
): ESTree.ArrowFunctionExpression {
  /**
   * ArrowFunction :
   *   ArrowParameters => ConciseBody
   *
   * ArrowParameters :
   *   BindingIdentifier
   *   CoverParenthesizedExpressionAndArrowParameterList
   *
   * CoverParenthesizedExpressionAndArrowParameterList :
   *   ( Expression )
   *   ( )
   *   ( ... BindingIdentifier )
   *   ( Expression , ... BindingIdentifier )
   *
   * ConciseBody :
   *   [lookahead not {] AssignmentExpression
   *   { FunctionBody }
   *
   */

  if (parser.flags & Flags.NewLine) parser.report(Errors.InvalidLineBreak);

  const enclosingContext = context;

  // An arrow body is a function body: top-level `await` (`Context.InGlobal`) does not reach into it
  const modifierFlags =
    Context.InYieldContext |
    Context.InAwaitContext |
    Context.InArgumentList |
    Context.InStaticBlock |
    Context.InGlobal;

  context =
    ((context | modifierFlags) ^ modifierFlags) |
    (isAsync ? Context.InAwaitContext : 0);

  // The token after `=>` is the first of the body, so scan it in the context of the body
  consume(parser, context | Context.AllowRegExp, Token.Arrow);

  const expression = parser.getToken() !== Token.LeftBrace;

  let body: ESTree.BlockStatement | ESTree.Expression;

  scope?.reportScopeError();

  if (expression) {
    parser.flags =
      (parser.flags |
        Flags.StrictEvalArguments |
        Flags.HasStrictReserved |
        Flags.Octal |
        Flags.EightAndNine) ^
      (Flags.StrictEvalArguments |
        Flags.HasStrictReserved |
        Flags.Octal |
        Flags.EightAndNine);

    // An arrow body is a function boundary. Yield/await recorded while parsing it
    // belong to this body, not to an enclosing parameter list.
    const previousAwaitYield =
      parser.destructible & (DestructuringKind.Yield | DestructuringKind.Await);
    const previousFirstAwaitLocation = parser.firstAwaitLocation;
    const previousFirstYieldLocation = parser.firstYieldLocation;
    parser.destructible &= ~(DestructuringKind.Yield | DestructuringKind.Await);
    parser.firstAwaitLocation = null;
    parser.firstYieldLocation = null;

    // Single-expression body
    body = parseExpression(
      parser,
      context,
      privateScope,
      1,
      0,
      parser.tokenStart,
    );

    parser.destructible =
      (parser.destructible &
        ~(DestructuringKind.Yield | DestructuringKind.Await)) |
      previousAwaitYield;
    parser.firstAwaitLocation = previousFirstAwaitLocation;
    parser.firstYieldLocation = previousFirstYieldLocation;

    // A concise body also completes the arrow, so the next token can not extend it.
    parser.noContinuationAt = parser.tokenIndex;
  } else {
    scope = scope?.createChildScope(ScopeKind.FunctionBody);

    // The flags can still hold what an enclosing parameter list set, as in
    // `function f(eval, a = () => { 'use strict' }) {}`, so take them from this
    // arrow's own parameters. Only a simple list (all identifiers) can be strict.
    let strictFlags = 0;
    for (const param of params) {
      if (param.type !== "Identifier") continue;
      const token = descKeywordTable.get(param.name) ?? 0;
      if ((token & Token.IsEvalOrArguments) === Token.IsEvalOrArguments)
        strictFlags |= Flags.StrictEvalArguments;
      else if ((token & Token.FutureReserved) === Token.FutureReserved)
        strictFlags |= Flags.HasStrictReserved;
    }
    parser.flags =
      (parser.flags & ~(Flags.StrictEvalArguments | Flags.HasStrictReserved)) |
      strictFlags;
    if (
      parser.strictReservedRange &&
      parser.strictReservedRange[0].index < start.index
    ) {
      parser.strictReservedRange = null;
    }

    const modifierFlags =
      Context.InSwitch |
      Context.InIteration |
      Context.DisallowIn |
      Context.InGlobal;

    body = parseFunctionBody(
      parser,
      ((context | modifierFlags) ^ modifierFlags) | Context.InReturnContext,
      scope,
      privateScope,
      void 0,
      void 0,
      Origin.Arrow,
    );

    // An unparenthesized arrow function is a complete AssignmentExpression, so a member
    // access, call, tagged template or binary operator on the same line is an error
    // (`x = () => {}(a)`, `x = () => {} + 1`). After a line break such a token can only
    // start a new statement through ASI (`x = () => {}\n+1` is `x = () => {}; +1`), so
    // record it and stop the member and binary parsers before it.
    switch (parser.getToken()) {
      case Token.LeftBracket:
      case Token.LeftParen:
        if ((parser.flags & Flags.NewLine) === 0) {
          parser.report(Errors.InvalidInvokedBlockBodyArrow);
        }
        parser.noContinuationAt = parser.tokenIndex;
        break;
      case Token.Period:
      case Token.QuestionMarkPeriod:
      case Token.TemplateSpan:
      case Token.TemplateContinuation:
        if ((parser.flags & Flags.NewLine) === 0) {
          parser.report(Errors.InvalidAccessedBlockBodyArrow);
        }
        parser.noContinuationAt = parser.tokenIndex;
        break;
      case Token.QuestionMark:
        // A `?` can not start a new statement, so it is an error with and without a line break.
        parser.report(Errors.InvalidAccessedBlockBodyArrow);
        break;
      default: // ignore
    }
    if ((parser.getToken() & Token.IsBinaryOp) === Token.IsBinaryOp) {
      // for (var a = () => {} in b); will be handled later in parseVariableDeclaration.
      // `in` is not a binary operator in a for statement head, so it also ends an async
      // arrow or an arrow nested in the initializer: for (var a = b = async () => {} in c);
      if (
        parser.getToken() !== Token.InKeyword ||
        (origin !== Origin.ForStatement && (context & Context.DisallowIn) === 0)
      ) {
        if ((parser.flags & Flags.NewLine) === 0) {
          parser.reportUnexpectedToken();
        }
        parser.noContinuationAt = parser.tokenIndex;
      }
    }

    if (
      (parser.getToken() & Token.IsUpdateOp) === Token.IsUpdateOp &&
      (parser.flags & Flags.NewLine) === 0
    ) {
      parser.report(Errors.InvalidArrowPostfix);
    }
  }

  rescanEscapedWord(parser, enclosingContext);

  parser.assignable = AssignmentTargetKind.Invalid;

  return parser.finishNode<ESTree.ArrowFunctionExpression>(
    {
      type: "ArrowFunctionExpression",
      params,
      body,
      async: isAsync === 1,
      expression,
      generator: false,
    },
    start,
  );
}

/**
 * Parses formal parameters
 *
 * @param parser  Parser object
 * @param context Context masks
 */
function parseFormalParametersOrFormalList(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
  kind: BindingKind,
): ESTree.Parameter[] {
  /**
   * FormalParameter :
   *    BindingElement
   *
   * FormalParameterList :
   *    [empty]
   *       FunctionRestParameter
   *      FormalsList
   *     FormalsList , FunctionRestParameter
   *
   *     FunctionRestParameter :
   *      ... BindingIdentifier
   *
   *     FormalsList :
   *      FormalParameter
   *     FormalsList , FormalParameter
   *
   *     FormalParameter :
   *      BindingElement
   *
   *     BindingElement :
   *      SingleNameBinding
   *   BindingPattern Initializer opt
   *
   */
  consume(parser, context, Token.LeftParen);

  // Parameter defaults already have the function's own `arguments` binding.
  // An arrow inside a default inherits it even after leaving the parameter list context.
  context |= Context.InMethodOrFunction;

  // Drop what the parameters of an enclosing function left behind, so that
  // `function f(eval, a = function() { 'use strict' }) {}` checks only the inner list
  parser.flags =
    (parser.flags |
      Flags.NonSimpleParameterList |
      Flags.StrictEvalArguments |
      Flags.HasStrictReserved) ^
    (Flags.NonSimpleParameterList |
      Flags.StrictEvalArguments |
      Flags.HasStrictReserved);
  parser.strictReservedRange = null;

  const params: ESTree.Parameter[] = [];

  if (consumeOpt(parser, context, Token.RightParen)) return params;

  // Parameters are behind the function boundary. Yield/await recorded while parsing them
  // belong to this function, not to an enclosing arrow parameter list.
  const previousAwaitYield =
    parser.destructible & (DestructuringKind.Yield | DestructuringKind.Await);
  const previousFirstAwaitLocation = parser.firstAwaitLocation;
  const previousFirstYieldLocation = parser.firstYieldLocation;
  parser.destructible &= ~(DestructuringKind.Yield | DestructuringKind.Await);
  parser.firstAwaitLocation = null;
  parser.firstYieldLocation = null;

  context = (context | Context.DisallowIn) ^ Context.DisallowIn;

  let isNonSimpleParameterList: 0 | 1 = 0;

  while (parser.getToken() !== Token.Comma) {
    let left: any;

    const { tokenStart } = parser;
    const token = parser.getToken();

    if (token & Token.IsIdentifier) {
      if ((context & Context.Strict) === 0) {
        if ((token & Token.FutureReserved) === Token.FutureReserved) {
          parser.flags |= Flags.HasStrictReserved;
          parser.strictReservedRange ??= [tokenStart, parser.currentLocation];
        }
        if ((token & Token.IsEvalOrArguments) === Token.IsEvalOrArguments) {
          parser.flags |= Flags.StrictEvalArguments;
        }
      }

      left = parseAndClassifyIdentifier(
        parser,
        context,
        scope,
        kind | BindingKind.ArgumentList,
      );
    } else {
      if (token === Token.LeftBrace) {
        left = parseObjectLiteralOrPattern(
          parser,
          context,
          scope,
          privateScope,
          1,
          inGroup,
          1,
          kind,
        );
      } else if (token === Token.LeftBracket) {
        left = parseArrayExpressionOrPattern(
          parser,
          context,
          scope,
          privateScope,
          1,
          inGroup,
          1,
          kind,
        );
      } else if (token === Token.Ellipsis) {
        left = parseSpreadOrRestElement(
          parser,
          context,
          scope,
          privateScope,
          Token.RightParen,
          kind,
          inGroup,
          1,
        );
      } else {
        parser.reportUnexpectedToken();
      }

      isNonSimpleParameterList = 1;

      if (
        parser.destructible &
        (DestructuringKind.Assignable | DestructuringKind.CannotDestruct)
      ) {
        parser.report(Errors.InvalidBindingDestruct);
      }
    }

    if (parser.getToken() === Token.Assign) {
      nextToken(parser, context | Context.AllowRegExp);

      isNonSimpleParameterList = 1;

      const right = parseExpression(
        parser,
        context,
        privateScope,
        1,
        inGroup,
        parser.tokenStart,
      );

      left = parser.finishNode<ESTree.AssignmentPattern>(
        {
          type: "AssignmentPattern",
          left,
          right,
        },
        tokenStart,
      );
    }

    params.push(left);

    if (!consumeOpt(parser, context, Token.Comma)) break;
    if (parser.getToken() === Token.RightParen) {
      // allow the trailing comma
      break;
    }
  }
  if (isNonSimpleParameterList) parser.flags |= Flags.NonSimpleParameterList;

  if (isNonSimpleParameterList || context & Context.Strict) {
    scope?.reportScopeError();
  }

  parser.destructible =
    (parser.destructible &
      ~(DestructuringKind.Yield | DestructuringKind.Await)) |
    previousAwaitYield;
  parser.firstAwaitLocation = previousFirstAwaitLocation;
  parser.firstYieldLocation = previousFirstYieldLocation;

  consume(parser, context, Token.RightParen);

  return params;
}

/**
 * Parses member or update expression without call expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param expr  ESTree AST node
 * @param inGroup
 * @param start
 */
function parseMemberExpressionNoCall(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  expr: ESTree.Expression,
  inGroup: 0 | 1,
  start: Location,
): any {
  const token = parser.getToken();

  if (token & Token.IsMemberOrCallExpression) {
    /* Property */
    if (token === Token.Period) {
      nextToken(parser, context | Context.AllowEscapedKeyword);

      if (
        (expr as ESTree.Node).type === "Super" &&
        parser.getToken() === Token.PrivateField
      ) {
        parser.report(Errors.InvalidSuperPrivate);
      }

      parser.assignable = AssignmentTargetKind.Simple;

      const property = parsePropertyOrPrivatePropertyName(
        parser,
        context,
        privateScope,
        1,
      );

      return parseMemberExpressionNoCall(
        parser,
        context,
        privateScope,
        parser.finishNode<ESTree.MemberExpression>(
          {
            type: "MemberExpression",
            object: expr,
            computed: false,
            property,
            optional: false,
          },
          start,
        ),
        inGroup,
        start,
      );
      /* Property */
    } else if (token === Token.LeftBracket) {
      nextToken(parser, context | Context.AllowRegExp);

      const { tokenStart } = parser;

      const property = parseExpressions(
        parser,
        context,
        privateScope,
        inGroup,
        1,
        tokenStart,
      );

      consume(parser, context, Token.RightBracket);

      parser.assignable = AssignmentTargetKind.Simple;

      return parseMemberExpressionNoCall(
        parser,
        context,
        privateScope,
        parser.finishNode<ESTree.MemberExpression>(
          {
            type: "MemberExpression",
            object: expr,
            computed: true,
            property,
            optional: false,
          },
          start,
        ),
        inGroup,
        start,
      );
      /* Template */
    } else if (
      token === Token.TemplateContinuation ||
      token === Token.TemplateSpan
    ) {
      parser.assignable = AssignmentTargetKind.Invalid;

      return parseMemberExpressionNoCall(
        parser,
        context,
        privateScope,
        parser.finishNode<ESTree.TaggedTemplateExpression>(
          {
            type: "TaggedTemplateExpression",
            tag: expr,
            quasi:
              parser.getToken() === Token.TemplateContinuation
                ? parseTemplate(
                    parser,
                    context | Context.TaggedTemplate,
                    privateScope,
                    inGroup,
                  )
                : parseTemplateLiteral(
                    parser,
                    context | Context.TaggedTemplate,
                  ),
          },
          start,
        ),
        inGroup,
        start,
      );
    }
  }
  return expr;
}

/**
 * Parses new or new target expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @returns {(ESTree.Expression | ESTree.MetaProperty)}
 */
function parseNewExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
): ESTree.NewExpression | ESTree.Expression | ESTree.MetaProperty {
  // NewExpression ::
  //   ('new')+ MemberExpression
  //
  // NewTarget ::
  //   'new' '.' 'target'
  //
  // Examples of new expression:
  // - new foo.bar().baz
  // - new foo()()
  // - new new foo()()
  // - new new foo
  // - new new foo()
  // - new new foo().bar().baz
  // - `new.target[await x]`
  // - `new (foo);`
  // - `new (foo)();`
  // - `new foo()();`
  // - `new (await foo);`
  // - `new x(await foo);`
  const { tokenStart: start } = parser;
  const id = parseIdentifier(parser, context | Context.AllowRegExp);
  const { tokenStart } = parser;

  if (consumeOpt(parser, context, Token.Period)) {
    if (
      context & Context.AllowNewTarget &&
      parser.getToken() === Token.Target
    ) {
      parser.assignable = AssignmentTargetKind.Invalid;
      return parseMetaProperty(parser, context, id, start);
    }

    parser.report(Errors.InvalidNewTarget);
  }

  parser.assignable = AssignmentTargetKind.Invalid;

  if ((parser.getToken() & Token.IsUnaryOp) === Token.IsUnaryOp) {
    parser.report(
      Errors.InvalidNewUnary,
      KeywordDescTable[parser.getToken() & Token.Type],
    );
  }

  const expr = parsePrimaryExpression(
    parser,
    context,
    privateScope,
    BindingKind.Empty,
    1,
    0,
    inGroup,
    1,
    tokenStart,
  );

  // `new super()` is invalid, a super call is not a MemberExpression.
  if (expr.type === "Super" && parser.getToken() === Token.LeftParen) {
    throw new ParseError(
      tokenStart,
      parser.startPosition,
      Errors.UnexpectedToken,
      "super",
    );
  }

  context = (context | Context.DisallowIn) ^ Context.DisallowIn;

  // NewExpression without arguments.
  const callee = parseMemberExpressionNoCall(
    parser,
    context,
    privateScope,
    expr,
    inGroup,
    tokenStart,
  );

  // `new a?.b`, `new a.b?.c` and `new a[0]?.b` are invalid; an optional chain needs arguments first.
  if (parser.getToken() === Token.QuestionMarkPeriod)
    parser.report(Errors.OptionalChainingNoNew);

  const args =
    parser.getToken() === Token.LeftParen
      ? parseArguments(parser, context, privateScope, inGroup)
      : [];

  // Set after the arguments, which leave the last argument's kind, `new f(a) = 1`
  parser.assignable = AssignmentTargetKind.Invalid;

  return parser.finishNode<ESTree.NewExpression>(
    {
      type: "NewExpression",
      callee,
      arguments: args,
    },
    start,
  );
}

/**
 * Parse meta property
 *
 * @see [Link](https://tc39.github.io/ecma262/#prod-StatementList)
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param meta ESTree AST node
 */
function parseMetaProperty(
  parser: Parser,
  context: Context,
  meta: ESTree.Identifier,
  start: Location,
): ESTree.MetaProperty {
  const property = parseIdentifier(parser, context);
  return parser.finishNode<ESTree.MetaProperty>(
    {
      type: "MetaProperty",
      meta,
      property,
    },
    start,
  );
}

/**
 * Parses async expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param inNew
 * @param assignable
 */

/**
 * Parses async arrow after identifier
 *
 * @param parser Parser object
 * @param context  Context masks
 * @param canAssign Either true or false
 * @param start Start pos of node
 */
function parseAsyncArrowAfterIdent(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  canAssign: 0 | 1,
  start: Location,
) {
  if ((parser.getToken() & Token.Type) === (Token.AwaitKeyword & Token.Type))
    parser.report(Errors.AwaitInParameter);

  if (
    context & (Context.Strict | Context.InYieldContext) &&
    parser.getToken() === Token.YieldKeyword
  ) {
    parser.report(Errors.YieldInParameter);
  }

  classifyIdentifier(parser, context, parser.getToken());

  if ((parser.getToken() & Token.FutureReserved) === Token.FutureReserved) {
    parser.flags |= Flags.HasStrictReserved;
  }

  return parseArrowFromIdentifier(
    parser,
    context,
    privateScope,
    parser.tokenValue,
    parseIdentifier(parser, context),
    0,
    canAssign,
    1,
    start,
  );
}

/**
 * Parses async arrow or call expressions
 *
 * @param parser Parser object
 * @param context  Context masks
 * @param privateScope
 * @param callee  ESTree AST node
 * @param canAssign
 * @param kind Binding kind
 * @param flags Mutual parser flags
 * @param start Start pos of node
 * @param origin Binding origin
 */
function parseAsyncArrowOrCallExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  callee: ESTree.Identifier,
  canAssign: 0 | 1,
  kind: BindingKind,
  flags: Flags,
  start: Location,
): ESTree.CallExpression | ESTree.ArrowFunctionExpression {
  nextToken(parser, context | Context.AllowRegExp);

  // Like `parseParenthesizedExpression`, don't keep the flag from an earlier arrow with an
  // expression body, `(a = 1) => 1; async () => { "use strict" }`
  parser.flags &= ~Flags.NonSimpleParameterList;

  const scope = parser
    .createScopeIfLexical()
    ?.createChildScope(ScopeKind.ArrowParams);

  const previousFirstAwaitLocation = parser.firstAwaitLocation;
  parser.firstAwaitLocation = null;
  const previousFirstYieldLocation = parser.firstYieldLocation;
  parser.firstYieldLocation = null;

  // Like `parseParenthesizedExpression`, the arrow body keeps the outer `[~In]`
  const arrowContext = context;
  context = (context | Context.DisallowIn) ^ Context.DisallowIn;

  if (consumeOpt(parser, context, Token.RightParen)) {
    if (parser.getToken() === Token.Arrow) {
      if (flags & Flags.NewLine) parser.report(Errors.InvalidLineBreak);
      if (previousFirstAwaitLocation)
        parser.firstAwaitLocation = previousFirstAwaitLocation;
      if (previousFirstYieldLocation)
        parser.firstYieldLocation = previousFirstYieldLocation;
      return parseParenthesizedArrow(
        parser,
        arrowContext,
        scope,
        privateScope,
        [],
        canAssign,
        1,
        start,
      );
    }

    if (!(context & Context.Strict) && parser.options.webcompat) {
      parser.assignable = AssignmentTargetKind.WebCompat;
    } else {
      parser.assignable = AssignmentTargetKind.Invalid;
    }

    if (previousFirstAwaitLocation)
      parser.firstAwaitLocation = previousFirstAwaitLocation;
    if (previousFirstYieldLocation)
      parser.firstYieldLocation = previousFirstYieldLocation;

    return parser.finishNode<ESTree.CallExpression>(
      {
        type: "CallExpression",
        callee,
        arguments: [],
        optional: false,
      },
      start,
    );
  }

  let destructible = DestructuringKind.None;
  let expr: ESTree.Expression | ESTree.SpreadElement | ESTree.RestElement;
  let isNonSimpleParameterList: 0 | 1 = 0;

  // Like `parseParenthesizedExpression`, keep an outer `yield` or `await` for the enclosing
  // arrow parameters, `(a = yield async (b) => 1) => {}`
  const previousAwaitYield =
    parser.destructible & (DestructuringKind.Yield | DestructuringKind.Await);
  parser.destructible =
    (parser.destructible | DestructuringKind.Yield | DestructuringKind.Await) ^
    (DestructuringKind.Yield | DestructuringKind.Await);

  const params: ESTree.Expression[] = [];

  // FIXME: #337 at this point, it's unknown whether this is a argument list, or calling params list.
  // const previousContext = context;
  // context = context | Context.InArgumentList;
  while (parser.getToken() !== Token.RightParen) {
    const { tokenStart, currentLocation } = parser;
    const token = parser.getToken();

    if (token & Token.IsIdentifier) {
      scope?.addBlockName(
        context,
        parser.tokenValue,
        kind,
        tokenStart,
        currentLocation,
      );

      expr = parsePrimaryExpression(
        parser,
        context,
        privateScope,
        kind,
        0,
        1,
        1,
        1,
        tokenStart,
      );

      if (
        parser.getToken() === Token.RightParen ||
        parser.getToken() === Token.Comma
      ) {
        if (
          parser.assignable &
          (AssignmentTargetKind.Invalid | AssignmentTargetKind.WebCompat)
        ) {
          destructible |= DestructuringKind.CannotDestruct;
          isNonSimpleParameterList = 1;
        }
      } else {
        if (parser.getToken() === Token.Assign) {
          isNonSimpleParameterList = 1;
          if (parser.assignable & AssignmentTargetKind.WebCompat)
            destructible |= DestructuringKind.CannotDestruct;
        } else {
          destructible |= DestructuringKind.CannotDestruct;
        }

        expr = parseMemberOrUpdateExpression(
          parser,
          context,
          privateScope,
          expr as ESTree.Expression,
          1,
          0,
          tokenStart,
        );

        if (
          parser.getToken() !== Token.RightParen &&
          parser.getToken() !== Token.Comma
        ) {
          expr = parseAssignmentExpression(
            parser,
            context,
            privateScope,
            1,
            0,
            tokenStart,
            expr as ESTree.Expression,
          );
        }
      }

      // `async (a = yield, {b}) => 1`: a later pattern resets parser.destructible
      destructible |=
        parser.destructible &
        (DestructuringKind.Await | DestructuringKind.Yield);
    } else if (token & Token.IsPatternStart) {
      expr = (
        token === Token.LeftBrace
          ? parseObjectLiteralOrPattern(
              parser,
              context,
              scope,
              privateScope,
              0,
              1,
              0,
              kind,
            )
          : parseArrayExpressionOrPattern(
              parser,
              context,
              scope,
              privateScope,
              0,
              1,
              0,
              kind,
            )
      ) as ESTree.Expression;

      destructible |= parser.destructible;

      isNonSimpleParameterList = 1;

      if (
        parser.getToken() !== Token.RightParen &&
        parser.getToken() !== Token.Comma
      ) {
        if (destructible & DestructuringKind.HasToDestruct)
          parser.report(Errors.InvalidPatternTail);

        // Like an identifier argument, keep an `await` or `yield` in the tail for an enclosing arrow,
        // `async (a = async({}[await])) => 1`
        expr = parseMemberOrUpdateExpression(
          parser,
          context,
          privateScope,
          expr,
          /* inGroup */ 1,
          0,
          tokenStart,
        );

        destructible |= DestructuringKind.CannotDestruct;

        // Like `parseParenthesizedExpression`, the rest is an assignment expression, `async({}.a = 1)`
        expr = parseAssignmentExpression(
          parser,
          context,
          privateScope,
          1,
          0,
          tokenStart,
          expr as ESTree.Expression,
        );
      }
    } else if (token === Token.Ellipsis) {
      expr = parseSpreadOrRestElement(
        parser,
        context,
        scope,
        privateScope,
        Token.RightParen,
        kind,
        1,
        0,
      );

      destructible |=
        (parser.getToken() === Token.RightParen
          ? 0
          : DestructuringKind.CannotDestruct) | parser.destructible;

      isNonSimpleParameterList = 1;
    } else {
      // Not an async arrow head any more, so an earlier object literal is an expression, `async({a = 1}, 2)`
      if (destructible & DestructuringKind.SeenProto)
        parser.report(Errors.DuplicateProto);
      if (destructible & DestructuringKind.HasToDestruct)
        parser.report(Errors.InvalidShorthandPropInit);

      expr = parseExpression(parser, context, privateScope, 1, 1, tokenStart);

      // Keep the await/yield bits earlier arguments recorded, `async(await b, ...(c), 1)`
      destructible &= DestructuringKind.Await | DestructuringKind.Yield;

      params.push(expr);

      // The rest is an argument list, which may spread or end with a comma, `async(1, ...c,)`
      while (consumeOpt(parser, context | Context.AllowRegExp, Token.Comma)) {
        if (parser.getToken() === Token.RightParen) break;

        params.push(
          (parser.getToken() === Token.Ellipsis
            ? parseSpreadElement(parser, context, privateScope, 1)
            : parseExpression(
                parser,
                context,
                privateScope,
                1,
                1,
                parser.tokenStart,
              )) as ESTree.Expression,
        );
      }

      destructible |= parser.assignable;

      consume(parser, context, Token.RightParen);

      parser.destructible =
        destructible |
        DestructuringKind.CannotDestruct |
        (parser.destructible &
          (DestructuringKind.Await | DestructuringKind.Yield)) |
        previousAwaitYield;

      if (!(context & Context.Strict) && parser.options.webcompat) {
        parser.assignable = AssignmentTargetKind.WebCompat;
      } else {
        parser.assignable = AssignmentTargetKind.Invalid;
      }

      if (previousFirstAwaitLocation)
        parser.firstAwaitLocation = previousFirstAwaitLocation;
      if (previousFirstYieldLocation)
        parser.firstYieldLocation = previousFirstYieldLocation;

      return parser.finishNode<ESTree.CallExpression>(
        {
          type: "CallExpression",
          callee,
          arguments: params,
          optional: false,
        },
        start,
      );
    }

    params.push(expr as ESTree.Expression);

    if (!consumeOpt(parser, context | Context.AllowRegExp, Token.Comma)) break;
  }

  // context = previousContext;
  consume(parser, context, Token.RightParen);

  destructible |=
    (parser.destructible & DestructuringKind.Yield
      ? DestructuringKind.Yield
      : 0) |
    (parser.destructible & DestructuringKind.Await
      ? DestructuringKind.Await
      : 0);

  if (parser.getToken() === Token.Arrow) {
    if (
      destructible &
      (DestructuringKind.Assignable | DestructuringKind.CannotDestruct)
    )
      parser.report(Errors.InvalidLHSAsyncArrow);
    if (parser.flags & Flags.NewLine || flags & Flags.NewLine)
      parser.report(Errors.InvalidLineBreak);
    if (destructible & DestructuringKind.Await) {
      const loc = parser.firstAwaitLocation!;
      if (loc)
        throw new ParseError(loc.start, loc.end, Errors.AwaitInParameter);
      parser.report(Errors.AwaitInParameter);
    }
    if (
      context & (Context.Strict | Context.InYieldContext) &&
      destructible & DestructuringKind.Yield
    ) {
      const loc = parser.firstYieldLocation!;
      if (loc)
        throw new ParseError(loc.start, loc.end, Errors.YieldInParameter);
      parser.report(Errors.YieldInParameter);
    }
    if (isNonSimpleParameterList) parser.flags |= Flags.NonSimpleParameterList;
    parser.destructible |= previousAwaitYield;

    if (previousFirstAwaitLocation)
      parser.firstAwaitLocation = previousFirstAwaitLocation;
    if (previousFirstYieldLocation)
      parser.firstYieldLocation = previousFirstYieldLocation;

    return parseParenthesizedArrow(
      parser,
      arrowContext,
      scope,
      privateScope,
      params,
      canAssign,
      1,
      start,
    );
  }

  if (destructible & DestructuringKind.SeenProto) {
    parser.report(Errors.DuplicateProto);
  }

  if (destructible & DestructuringKind.HasToDestruct) {
    parser.report(Errors.InvalidShorthandPropInit);
  }

  if (!(context & Context.Strict) && parser.options.webcompat) {
    parser.assignable = AssignmentTargetKind.WebCompat;
  } else {
    parser.assignable = AssignmentTargetKind.Invalid;
  }

  parser.destructible |=
    (destructible & (DestructuringKind.Await | DestructuringKind.Yield)) |
    previousAwaitYield;

  if (previousFirstAwaitLocation)
    parser.firstAwaitLocation = previousFirstAwaitLocation;
  if (previousFirstYieldLocation)
    parser.firstYieldLocation = previousFirstYieldLocation;

  return parser.finishNode<ESTree.CallExpression>(
    {
      type: "CallExpression",
      callee,
      arguments: params,
      optional: false,
    },
    start,
  );
}

/**
 * Parse regular expression literal
 *
 * @see [Link](https://tc39.github.io/ecma262/#sec-literals-regular-expression-literals)
 *
 * @param parser Parser object
 * @param context Context masks
 */

/**
 * Parses regular expression literal AST node
 *
 * @param parser Parser object
 * @param context Context masks
 */
function parseRegExpLiteral(
  parser: Parser,
  context: Context,
): ESTree.RegExpLiteral {
  const { tokenRaw, tokenRegExp, tokenValue, tokenStart } = parser;
  nextToken(parser, context);
  parser.assignable = AssignmentTargetKind.Invalid;
  const node: ESTree.RegExpLiteral = {
    type: "Literal",
    value: tokenValue,
    regex: tokenRegExp as { pattern: string; flags: string },
  };

  if (parser.options.raw) {
    node.raw = tokenRaw;
  }

  return parser.finishNode(node, tokenStart);
}

/**
 * Parse class expression
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param ExportDefault
 */
function parseClassDeclaration(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  flags: HoistedClassFlags,
): ESTree.ClassDeclaration {
  // ClassDeclaration ::
  //   'class' Identifier ('extends' LeftHandSideExpression)? '{' ClassBody '}'
  //   'class' ('extends' LeftHandSideExpression)? '{' ClassBody '}'
  //   DecoratorList[?Yield, ?Await]opt classBindingIdentifier[?Yield, ?Await]ClassTail[?Yield, ?Await]
  //   DecoratorList[?Yield, ?Await]opt classClassTail[?Yield, ?Await]
  //

  let start;
  let decorators;
  if (parser.leadingDecorators.decorators.length) {
    start = parser.leadingDecorators.start!;
    decorators = [...parser.leadingDecorators.decorators];
    parser.leadingDecorators.decorators.length = 0;
  } else {
    start = parser.tokenStart;
    decorators = parseDecorators(parser, context, privateScope);
  }

  const enclosingStrict = context & Context.Strict;

  context =
    (context | Context.InConstructor | Context.Strict) ^ Context.InConstructor;

  consume(parser, context, Token.ClassKeyword);
  let id: ESTree.Expression | null = null;
  let superClass: ESTree.Expression | null = null;

  const { tokenValue, tokenStart, currentLocation } = parser;

  if (
    parser.getToken() & Token.Keyword &&
    parser.getToken() !== Token.ExtendsKeyword
  ) {
    if (isStrictReservedWord(parser, context, parser.getToken())) {
      parser.report(Errors.UnexpectedStrictReserved);
    }

    if (
      (parser.getToken() & Token.IsEvalOrArguments) ===
      Token.IsEvalOrArguments
    ) {
      parser.report(Errors.StrictEvalArguments);
    }

    if (scope) {
      // A named class creates a new lexical scope with a const binding of the
      // class name for the "inner name".
      scope.addBlockName(
        context,
        tokenValue,
        BindingKind.Class,
        tokenStart,
        currentLocation,
      );

      if (flags) {
        if (flags & HoistedClassFlags.Export) {
          parser.declareUnboundVariable(
            tokenValue,
            tokenStart,
            currentLocation,
          );
        }
      }
    }

    id = parseIdentifier(parser, context);
  } else {
    // Only under the "export default" context, class declaration does not require the class name.
    //
    //     ExportDeclaration:
    //         ...
    //         export default ClassDeclaration[~Yield, +Default]
    //         ...
    //
    //     ClassDeclaration[Yield, Default]:
    //         ...
    //         [+Default] class ClassTail[?Yield]
    //
    if ((flags & HoistedClassFlags.Hoisted) === 0)
      parser.report(Errors.DeclNoName, "Class");
  }
  let inheritedContext = context;

  if (consumeOpt(parser, context | Context.AllowRegExp, Token.ExtendsKeyword)) {
    superClass = parseLeftHandSideExpression(
      parser,
      context,
      privateScope,
      0,
      0,
      0,
    );
    inheritedContext |= Context.SuperCall;
  } else {
    inheritedContext =
      (inheritedContext | Context.SuperCall) ^ Context.SuperCall;
  }

  const body = parseClassBody(
    parser,
    inheritedContext,
    context,
    scope,
    privateScope,
    BindingKind.Empty,
    0,
    enclosingStrict,
    Origin.Declaration,
  );

  return parser.finishNode<ESTree.ClassDeclaration>(
    {
      type: "ClassDeclaration",
      id,
      superClass,
      body,
      ...(parser.features & Features.Decorators ? { decorators } : null),
    },
    start,
  );
}

/**
 * Parse class expression
 *
 * @param parser Parser object
 * @param context Context masks
 */
function parseClassExpression(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inGroup: 0 | 1,
  start: Location,
): ESTree.ClassExpression {
  // ClassExpression ::
  //   'class' Identifier ('extends' LeftHandSideExpression)? '{' ClassBody '}'
  //   'class' ('extends' LeftHandSideExpression)? '{' ClassBody '}'
  //   DecoratorList[?Yield, ?Await]opt classBindingIdentifier[?Yield, ?Await]ClassTail[?Yield, ?Await]
  //

  let id: ESTree.Expression | null = null;
  let superClass: ESTree.Expression | null = null;

  const decorators = parseDecorators(parser, context, privateScope);

  const enclosingStrict = context & Context.Strict;

  context =
    (context | Context.Strict | Context.InConstructor) ^ Context.InConstructor;

  consume(parser, context, Token.ClassKeyword);

  if (
    parser.getToken() & Token.Keyword &&
    parser.getToken() !== Token.ExtendsKeyword
  ) {
    if (isStrictReservedWord(parser, context, parser.getToken()))
      parser.report(Errors.UnexpectedStrictReserved);
    if (
      (parser.getToken() & Token.IsEvalOrArguments) ===
      Token.IsEvalOrArguments
    ) {
      parser.report(Errors.StrictEvalArguments);
    }

    id = parseIdentifier(parser, context);
  }

  // Second set of context masks to fix 'super' edge cases
  let inheritedContext = context;

  if (consumeOpt(parser, context | Context.AllowRegExp, Token.ExtendsKeyword)) {
    superClass = parseLeftHandSideExpression(
      parser,
      context,
      privateScope,
      0,
      inGroup,
      0,
    );
    inheritedContext |= Context.SuperCall;
  } else {
    inheritedContext =
      (inheritedContext | Context.SuperCall) ^ Context.SuperCall;
  }

  const body = parseClassBody(
    parser,
    inheritedContext,
    context,
    void 0,
    privateScope,
    BindingKind.Empty,
    inGroup,
    enclosingStrict,
  );

  parser.assignable = AssignmentTargetKind.Invalid;

  return parser.finishNode<ESTree.ClassExpression>(
    {
      type: "ClassExpression",
      id,
      superClass,
      body,
      ...(parser.features & Features.Decorators ? { decorators } : null),
    },
    start,
  );
}

/**
 * Parses a list of decorators
 *
 * @param parser Parser object
 * @param context Context masks
 */
function parseDecorators(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
): ESTree.Decorator[] {
  const list: ESTree.Decorator[] = [];

  if (parser.features & Features.Decorators) {
    while (parser.getToken() === Token.Decorator) {
      list.push(parseDecorator(parser, context, privateScope));
    }
  }

  return list;
}

/**
 * Parses a decorator
 *
 * @param parser Parser object
 * @param context Context masks
 */
function parseDecorator(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
): ESTree.Decorator {
  // Decorator[Yield, Await] :
  //    @ DecoratorMemberExpression[?Yield, ?Await]
  //    @ DecoratorParenthesizedExpression[?Yield, ?Await]
  //    @ DecoratorCallExpression[?Yield, ?Await]
  //  DecoratorMemberExpression[Yield, Await] :
  //    IdentifierReference[?Yield, ?Await]
  //    DecoratorMemberExpression[?Yield, ?Await] . IdentifierName
  //    DecoratorMemberExpression[?Yield, ?Await] . PrivateIdentifier
  //  DecoratorParenthesizedExpression[Yield, Await] :
  //    ( Expression[+In, ?Yield, ?Await] )
  //  DecoratorCallExpression[Yield, Await] :
  //    DecoratorMemberExpression[?Yield, ?Await] Arguments[?Yield, ?Await]
  const start = parser.tokenStart;

  nextToken(parser, context | Context.AllowRegExp);
  const expressionStart = parser.tokenStart;

  let expression: ESTree.Decorator["expression"];

  if (parser.getToken() === Token.LeftParen) {
    expression = parsePrimaryExpression(
      parser,
      context,
      privateScope,
      BindingKind.Empty,
      0,
      // `@() => {} class {}`: an arrow function needs its own parentheses
      /* canAssign */ 0,
      0,
      1,
      expressionStart,
    );
  } else {
    const token = parser.getToken();

    if (
      ((token & Token.IsIdentifier) !== Token.IsIdentifier &&
        !isValidIdentifier(context, token)) ||
      (context & Context.Strict &&
        (token & Token.FutureReserved) === Token.FutureReserved)
    ) {
      parser.reportUnexpectedToken();
    }

    // Checks `await` and `yield`, and records an `await` for `async(x = @await class {}) => 1`
    isStrictReservedWord(parser, context, token);

    let memberExpression: ESTree.Identifier | ESTree.MemberExpression =
      parseIdentifier(parser, context);

    if (
      context & Context.InClass &&
      !(context & Context.InMethodOrFunction) &&
      memberExpression.name === "arguments"
    ) {
      throw new ParseError(
        expressionStart,
        parser.startPosition,
        Errors.InvalidClassFieldArgEval,
      );
    }

    while (parser.getToken() === Token.Period) {
      nextToken(
        parser,
        (context | Context.AllowEscapedKeyword | Context.InGlobal) ^
          Context.InGlobal,
      );

      const property = parsePropertyOrPrivatePropertyName(
        parser,
        context,
        privateScope,
        1,
      );

      memberExpression = parser.finishNode<ESTree.MemberExpression>(
        {
          type: "MemberExpression",
          object: memberExpression,
          computed: false,
          property,
          optional: false,
        },
        expressionStart,
      );
    }

    expression = memberExpression;

    if (parser.getToken() === Token.LeftParen) {
      // `Arguments` take `AssignmentExpression[+In]`
      const args = parseArguments(
        parser,
        (context | Context.DisallowIn) ^ Context.DisallowIn,
        privateScope,
        1,
      );

      expression = parser.finishNode<ESTree.CallExpression>(
        {
          type: "CallExpression",
          callee: memberExpression,
          arguments: args,
          optional: false,
        },
        expressionStart,
      );
    }
  }

  return parser.finishNode<ESTree.Decorator>(
    {
      type: "Decorator",
      expression,
    },
    start,
  );
}
/**
 * Parses class body
 *
 * @param parser Parser object
 * @param context  Context masks
 * @param inheritedContext Second set of context masks
 * @param scope
 * @param parentScope
 * @param kind Binding kind
 * @param inGroup
 * @param origin  Binding origin
 */

function parseClassBody(
  parser: Parser,
  context: Context,
  inheritedContext: Context,
  scope: Scope | undefined,
  parentScope: PrivateScope | undefined,
  kind: BindingKind,
  inGroup: 0 | 1,
  enclosingStrict: Context,
  origin: Origin = Origin.None,
): ESTree.ClassBody {
  /**
   * ClassElement :
   *   static MethodDefinition
   *   MethodDefinition
   *   DecoratorList
   *   DecoratorList static MethodDefinition
   *   DecoratorList PropertyDefinition
   *   DecoratorList static PropertyDefinition
   *
   * MethodDefinition :
   *   ClassElementName ( FormalParameterList ) { FunctionBody }
   *    get ClassElementName ( ) { FunctionBody }
   *    set ClassElementName ( PropertySetParameterList ) { FunctionBody }
   *
   * ClassElementName :
   *   PropertyName
   *   PrivateIdentifier
   *
   * PrivateIdentifier ::
   *   # IdentifierName
   *
   * IdentifierName ::
   *   IdentifierStart
   *   IdentifierName IdentifierPart
   *
   * IdentifierStart ::
   *   UnicodeIDStart
   *   $
   *   _
   *   \ UnicodeEscapeSequence
   * IdentifierPart::
   *   UnicodeIDContinue
   *   $
   *   \ UnicodeEscapeSequence
   *   <ZWNJ> <ZWJ>
   *
   * UnicodeIDStart::
   *   any Unicode code point with the Unicode property "ID_Start"
   *
   * UnicodeIDContinue::
   *   any Unicode code point with the Unicode property "ID_Continue"
   *
   * GeneratorMethod :
   *   * ClassElementName ( UniqueFormalParameters ){GeneratorBody}
   *
   * AsyncMethod :
   *  async [no LineTerminator here] ClassElementName ( UniqueFormalParameters ) { AsyncFunctionBody }
   *
   * AsyncGeneratorMethod :
   *  async [no LineTerminator here]* ClassElementName ( UniqueFormalParameters ) { AsyncGeneratorBody }
   */

  const { tokenStart } = parser;

  const privateScope = parser.createPrivateScopeIfLexical(parentScope);

  consume(parser, context | Context.AllowRegExp, Token.LeftBrace);

  const modifierFlags = Context.DisallowIn | Context.InStaticBlock;
  context = (context | modifierFlags) ^ modifierFlags;

  const hasConstr = parser.flags & Flags.HasConstructor;
  parser.flags = (parser.flags | Flags.HasConstructor) ^ Flags.HasConstructor;

  const body: (
    | ESTree.MethodDefinition
    | ESTree.PropertyDefinition
    | ESTree.AccessorProperty
    | ESTree.StaticBlock
  )[] = [];

  while (parser.getToken() !== Token.RightBrace) {
    // See: https://github.com/tc39/proposal-decorators

    const decoratorStart = parser.tokenStart;
    // Evaluated outside of the class like a computed key, so `super()` belongs to the enclosing constructor
    const decorators = parseDecorators(parser, inheritedContext, privateScope);

    // Only a name or a string sets `tokenValue`, before `[`, `*` or `#` it still belongs to the decorator
    if (
      decorators.length > 0 &&
      parser.getToken() & (Token.IsIdentifier | Token.IsStringOrNumber) &&
      parser.tokenValue === "constructor"
    ) {
      parser.report(Errors.GeneratorConstructor);
    }

    if (parser.getToken() === Token.RightBrace)
      parser.report(Errors.TrailingDecorators);

    if (consumeOpt(parser, context, Token.Semicolon)) {
      if (decorators.length > 0)
        parser.report(Errors.InvalidDecoratorSemicolon);
      continue;
    }
    body.push(
      parseClassElementList(
        parser,
        context,
        scope,
        privateScope,
        inheritedContext,
        kind,
        decorators,
        0,
        inGroup,
        decorators.length > 0 ? decoratorStart : parser.tokenStart,
      ),
    );
  }
  // Class bodies are always strict, but the token after the closing `}` belongs to the
  // enclosing code, so it is scanned with the enclosing strictness.
  context = (context & ~Context.Strict) | enclosingStrict;
  consume(
    parser,
    origin & Origin.Declaration ? context | Context.AllowRegExp : context,
    Token.RightBrace,
  );

  privateScope?.validatePrivateIdentifierRefs();

  parser.flags = (parser.flags & ~Flags.HasConstructor) | hasConstr;

  return parser.finishNode<ESTree.ClassBody>(
    {
      type: "ClassBody",
      body,
    },
    tokenStart,
  );
}

/**
 * Parses class element list
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param inheritedContext Second set of context masks
 * @param type  Binding type
 * @param decorators
 * @param isStatic
 */
function parseClassElementList(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  inheritedContext: Context,
  type: BindingKind,
  decorators: ESTree.Decorator[],
  isStatic: 0 | 1,
  inGroup: 0 | 1,
  start: Location,
):
  | ESTree.MethodDefinition
  | ESTree.PropertyDefinition
  | ESTree.AccessorProperty
  | ESTree.StaticBlock {
  let kind: PropertyKind = isStatic ? PropertyKind.Static : PropertyKind.None;
  let key: ESTree.Expression | ESTree.PrivateIdentifier | null = null;
  // Range of the element name, to report a bad `constructor`/`prototype` at the name
  // itself instead of at the token after it. A modifier (`static`, `get`, ...) is
  // parsed as the key first and overwritten by the real name below.
  let keyStart = parser.tokenStart;
  let keyEnd = parser.startPosition;
  const token = parser.getToken();

  // Escaped reserved keyword can be used as ClassElementName which is NOT a Identifier,
  // However in ESTree definition, "Identifier" is used for ClassElementName
  if (
    token & (Token.IsIdentifier | Token.FutureReserved) ||
    token === Token.EscapedReserved
  ) {
    keyStart = parser.tokenStart;
    key = parseIdentifier(parser, context);
    keyEnd = parser.startPosition;

    switch (token) {
      case Token.StaticKeyword:
        if (
          !isStatic &&
          parser.getToken() !== Token.LeftParen &&
          (parser.getToken() & Token.IsAutoSemicolon) !==
            Token.IsAutoSemicolon &&
          parser.getToken() !== Token.Assign &&
          parser.getToken() !== Token.Decorator
        ) {
          return parseClassElementList(
            parser,
            context,
            scope,
            privateScope,
            inheritedContext,
            type,
            decorators,
            1,
            inGroup,
            start,
          );
        }
        break;

      case Token.AsyncKeyword:
        if (
          parser.getToken() !== Token.LeftParen &&
          (parser.flags & Flags.NewLine) === 0
        ) {
          if ((parser.getToken() & Token.IsClassField) === Token.IsClassField) {
            return parsePropertyDefinition(
              parser,
              context,
              privateScope,
              key,
              kind,
              decorators,
              start,
            );
          }

          kind |=
            PropertyKind.Async |
            (optionalBit(parser, context, Token.Multiply)
              ? PropertyKind.Generator
              : 0);
        }
        break;

      case Token.GetKeyword:
        if (parser.getToken() !== Token.LeftParen) {
          if (
            parser.getToken() === Token.Multiply &&
            parser.flags & Flags.NewLine
          ) {
            return parsePropertyDefinition(
              parser,
              context,
              privateScope,
              key,
              kind,
              decorators,
              start,
            );
          }
          if ((parser.getToken() & Token.IsClassField) === Token.IsClassField) {
            return parsePropertyDefinition(
              parser,
              context,
              privateScope,
              key,
              kind,
              decorators,
              start,
            );
          }
          kind |= PropertyKind.Getter;
        }
        break;

      case Token.SetKeyword:
        if (parser.getToken() !== Token.LeftParen) {
          if (
            parser.getToken() === Token.Multiply &&
            parser.flags & Flags.NewLine
          ) {
            return parsePropertyDefinition(
              parser,
              context,
              privateScope,
              key,
              kind,
              decorators,
              start,
            );
          }
          if ((parser.getToken() & Token.IsClassField) === Token.IsClassField) {
            return parsePropertyDefinition(
              parser,
              context,
              privateScope,
              key,
              kind,
              decorators,
              start,
            );
          }
          kind |= PropertyKind.Setter;
        }
        break;
      case Token.AccessorKeyword:
        if (
          parser.getToken() !== Token.LeftParen &&
          (parser.flags & Flags.NewLine) === 0
        ) {
          if ((parser.getToken() & Token.IsClassField) === Token.IsClassField) {
            return parsePropertyDefinition(
              parser,
              context,
              privateScope,
              key,
              kind,
              decorators,
              start,
            );
          }
          // class auto-accessor is part of stage 3 decorator spec
          if (parser.features & Features.Decorators)
            kind |= PropertyKind.Accessor;
        }
        break;
      default: // ignore
    }
  } else if (token === Token.LeftBracket) {
    kind |= PropertyKind.Computed;
    key = parseComputedPropertyName(
      parser,
      inheritedContext,
      privateScope,
      inGroup,
    );
  } else if ((token & Token.IsStringOrNumber) === Token.IsStringOrNumber) {
    keyStart = parser.tokenStart;
    key = parseLiteral(parser, context);
    keyEnd = parser.startPosition;
  } else if (token === Token.Multiply) {
    kind |= PropertyKind.Generator;
    nextToken(parser, context); // skip: '*'
  } else if (parser.getToken() === Token.PrivateField) {
    kind |= PropertyKind.PrivateField;
    key = parsePrivateIdentifier(
      parser,
      context | Context.InClass,
      privateScope,
      // #privateId without get/set prefix is both GetSet.
      PropertyKind.GetSet,
    );
  } else if (isStatic && token === Token.LeftBrace) {
    if (decorators.length > 0)
      parser.report(Errors.InvalidDecoratedStaticBlock);
    return parseStaticBlock(
      parser,
      context | Context.InClass,
      scope,
      privateScope,
      start,
    );
  } else if (token === Token.EscapedFutureReserved) {
    keyStart = parser.tokenStart;
    key = parseIdentifier(parser, context);
    keyEnd = parser.startPosition;
  } else {
    parser.reportUnexpectedToken();
  }

  if (
    kind &
    (PropertyKind.Generator |
      PropertyKind.Async |
      PropertyKind.GetSet |
      PropertyKind.Accessor)
  ) {
    if (
      parser.getToken() & Token.IsIdentifier ||
      // Escaped reserved keyword can be used as ClassElementName which is NOT a Identifier
      parser.getToken() === Token.EscapedReserved ||
      parser.getToken() === Token.EscapedFutureReserved
    ) {
      keyStart = parser.tokenStart;
      key = parseIdentifier(parser, context);
      keyEnd = parser.startPosition;
    } else if (
      (parser.getToken() & Token.IsStringOrNumber) ===
      Token.IsStringOrNumber
    ) {
      keyStart = parser.tokenStart;
      key = parseLiteral(parser, context);
      keyEnd = parser.startPosition;
    } else if (parser.getToken() === Token.LeftBracket) {
      kind |= PropertyKind.Computed;
      key = parseComputedPropertyName(
        parser,
        inheritedContext,
        privateScope,
        inGroup,
      );
    } else if (parser.getToken() === Token.PrivateField) {
      kind |= PropertyKind.PrivateField;
      key = parsePrivateIdentifier(parser, context, privateScope, kind);
    } else parser.report(Errors.InvalidKeyToken);
  }

  if ((kind & PropertyKind.Computed) === 0) {
    // Check the key itself: `parser.tokenValue` may already belong to the token after it
    const keyName =
      key?.type === "Identifier"
        ? key.name
        : key?.type === "Literal"
          ? key.value
          : null;
    if (keyName === "constructor") {
      if (parser.getToken() !== Token.LeftParen) {
        throw new ParseError(
          keyStart,
          keyEnd,
          Errors.InvalidClassFieldConstructor,
        );
      } else if ((kind & PropertyKind.Static) === 0) {
        if (
          kind &
          (PropertyKind.GetSet |
            PropertyKind.Async |
            PropertyKind.ClassField |
            PropertyKind.Generator)
        ) {
          throw new ParseError(
            keyStart,
            keyEnd,
            Errors.InvalidConstructor,
            "accessor",
          );
        }
        if (parser.flags & Flags.HasConstructor)
          throw new ParseError(keyStart, keyEnd, Errors.DuplicateConstructor);
        parser.flags |= Flags.HasConstructor;
        // Only a non-static `constructor` is the class constructor. A static method with
        // that name is an ordinary method, so it can't call `super()`.
        kind |= PropertyKind.Constructor;
      }
    } else if (
      // Private Methods and static private methods can be named "#prototype" (class declaration).
      // Async/Generator/GetSet can be named "prototype".
      (kind & PropertyKind.PrivateField) === 0 &&
      kind & PropertyKind.Static &&
      keyName === "prototype"
    ) {
      throw new ParseError(keyStart, keyEnd, Errors.StaticPrototype);
    }
  }

  if (
    kind & PropertyKind.Accessor ||
    (parser.getToken() !== Token.LeftParen &&
      (kind & PropertyKind.GetSet) === 0)
  ) {
    return parsePropertyDefinition(
      parser,
      context,
      privateScope,
      key,
      kind,
      decorators,
      start,
    );
  }

  const value = parseMethodDefinition(
    parser,
    context | Context.InClass,
    privateScope,
    kind,
    inGroup,
    parser.tokenStart,
  );

  return parser.finishNode<ESTree.MethodDefinition>(
    {
      type: "MethodDefinition",
      kind:
        (kind & PropertyKind.Static) === 0 && kind & PropertyKind.Constructor
          ? "constructor"
          : kind & PropertyKind.Getter
            ? "get"
            : kind & PropertyKind.Setter
              ? "set"
              : "method",
      static: (kind & PropertyKind.Static) > 0,
      computed: (kind & PropertyKind.Computed) > 0,
      key,
      value,
      ...(parser.features & Features.Decorators ? { decorators } : null),
    },
    start,
  );
}

/**
 * Parses private name
 *
 * @param parser Parser object
 * @param context Context masks
 */
function parsePrivateIdentifier(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  kind: PropertyKind,
): ESTree.PrivateIdentifier {
  const { tokenStart } = parser;

  // PrivateIdentifier::
  //    #IdentifierName
  nextToken(parser, context); // skip: '#'
  const { tokenValue } = parser;
  if (tokenValue === "constructor")
    parser.report(Errors.InvalidStaticClassFieldConstructor);

  if (parser.options.lexical) {
    if (!privateScope)
      parser.report(Errors.InvalidPrivateIdentifier, tokenValue);

    if (kind) {
      // Define a private property
      privateScope.addPrivateIdentifier(tokenValue, kind);
    } else {
      privateScope.addPrivateIdentifierRef(tokenValue);
    }
  }

  nextToken(parser, context);

  return parser.finishNode<ESTree.PrivateIdentifier>(
    {
      type: "PrivateIdentifier",
      name: tokenValue,
    },
    tokenStart,
  );
}

/**
 * Parses field definition
 *
 * @param parser Parser object
 * @param context  Context masks
 * @param key ESTree AST node
 * @param state
 * @param decorators
 */

function parsePropertyDefinition(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  key: ESTree.PrivateIdentifier | ESTree.Expression | null,
  state: PropertyKind,
  decorators: ESTree.Decorator[],
  start: Location,
): ESTree.PropertyDefinition | ESTree.AccessorProperty {
  //  ClassElement :
  //    MethodDefinition
  //    static MethodDefinition
  //    PropertyDefinition ;
  //  ;
  let value: ESTree.Expression | null = null;

  if (state & PropertyKind.Generator) parser.report(Errors.Unexpected);

  // `async` on the same line as the name starts a method, which needs a parameter list
  if (state & PropertyKind.Async) {
    parser.reportUnexpectedToken();
  }

  if (parser.getToken() === Token.Assign) {
    // Initializer[+In, ~Yield, ~Await]: a module top-level `await` must not reach the initializer either.
    const modifierFlags =
      Context.InYieldContext |
      Context.InAwaitContext |
      Context.InGlobal |
      Context.InArgumentList |
      Context.InMethodOrFunction |
      ((state & PropertyKind.Constructor) === 0
        ? Context.SuperCall | Context.InConstructor
        : 0);

    context =
      ((context | modifierFlags) ^ modifierFlags) |
      (state & PropertyKind.Generator ? Context.InYieldContext : 0) |
      (state & PropertyKind.Async ? Context.InAwaitContext : 0) |
      (state & PropertyKind.Constructor ? Context.InConstructor : 0) |
      Context.SuperProperty |
      Context.AllowNewTarget;

    // The token after `=` is the first of the initializer, so scan it in the context of the initializer
    nextToken(parser, context | Context.AllowRegExp);

    const { tokenStart } = parser;

    // A class field initializer is a function boundary. Yield/await recorded
    // while parsing it belong to this initializer, not to an enclosing
    // parameter list.
    const previousAwaitYield =
      parser.destructible & (DestructuringKind.Yield | DestructuringKind.Await);
    const previousFirstAwaitLocation = parser.firstAwaitLocation;
    const previousFirstYieldLocation = parser.firstYieldLocation;
    parser.destructible &= ~(DestructuringKind.Yield | DestructuringKind.Await);
    parser.firstAwaitLocation = null;
    parser.firstYieldLocation = null;

    value = parsePrimaryExpression(
      parser,
      context | Context.InClass,
      privateScope,
      BindingKind.Empty,
      0,
      1,
      0,
      1,
      tokenStart,
      Origin.None,
      1,
    );

    if (
      (parser.getToken() & Token.IsClassField) !== Token.IsClassField ||
      (parser.getToken() & Token.IsAssignOp) === Token.IsAssignOp
    ) {
      value = parseMemberOrUpdateExpression(
        parser,
        context | Context.InClass,
        privateScope,
        value as ESTree.Expression,
        0,
        0,
        tokenStart,
      );

      value = parseAssignmentExpression(
        parser,
        context | Context.InClass,
        privateScope,
        0,
        0,
        tokenStart,
        value,
      );
    }

    parser.destructible =
      (parser.destructible &
        ~(DestructuringKind.Yield | DestructuringKind.Await)) |
      previousAwaitYield;
    parser.firstAwaitLocation = previousFirstAwaitLocation;
    parser.firstYieldLocation = previousFirstYieldLocation;
  }

  matchOrInsertSemicolon(parser, context);

  return parser.finishNode(
    {
      type:
        state & PropertyKind.Accessor
          ? "AccessorProperty"
          : "PropertyDefinition",
      key,
      value,
      static: (state & PropertyKind.Static) > 0,
      computed: (state & PropertyKind.Computed) > 0,
      ...(parser.features & Features.Decorators ? { decorators } : null),
    } as any,
    start,
  );
}

/**
 * Parses binding pattern
 *
 * @param parser Parser object
 * @param context Context masks
 * @param scope
 * @param privateScope
 * @param kind Binding kind
 * @param origin
 */
function parseBindingPattern(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  privateScope: PrivateScope | undefined,
  kind: BindingKind,
  origin: Origin = Origin.None,
): ESTree.BindingPattern {
  // Pattern ::
  //   Identifier
  //   ArrayLiteral
  //   ObjectLiteral

  if (
    parser.getToken() & Token.IsIdentifier ||
    ((context & Context.Strict) === 0 &&
      parser.getToken() === Token.EscapedFutureReserved)
  )
    return parseAndClassifyIdentifier(parser, context, scope, kind, origin);

  if ((parser.getToken() & Token.IsPatternStart) !== Token.IsPatternStart)
    parser.reportUnexpectedToken();

  const left: any =
    parser.getToken() === Token.LeftBracket
      ? parseArrayExpressionOrPattern(
          parser,
          context,
          scope,
          privateScope,
          1,
          0,
          1,
          kind,
          origin,
        )
      : parseObjectLiteralOrPattern(
          parser,
          context,
          scope,
          privateScope,
          1,
          0,
          1,
          kind,
          origin,
        );

  if (parser.destructible & DestructuringKind.CannotDestruct)
    parser.report(Errors.InvalidBindingDestruct);

  if (parser.destructible & DestructuringKind.Assignable)
    parser.report(Errors.InvalidBindingDestruct);

  return left;
}

/**
 * Classify and parse identifier if of valid type
 *
 * @param parser Parser object
 * @param context  Context masks
 * @param scope
 * @param kind Binding kind
 * @param origin
 */
function parseAndClassifyIdentifier(
  parser: Parser,
  context: Context,
  scope: Scope | undefined,
  kind: BindingKind,
  origin: Origin = Origin.None,
): ESTree.Identifier {
  const token = parser.getToken();

  if (context & Context.Strict) {
    if ((token & Token.IsEvalOrArguments) === Token.IsEvalOrArguments) {
      parser.report(Errors.StrictEvalArguments);
    } else if (
      (token & Token.FutureReserved) === Token.FutureReserved ||
      token === Token.EscapedFutureReserved
    ) {
      parser.report(Errors.UnexpectedStrictReserved);
    }
  }

  if ((token & Token.Reserved) === Token.Reserved) {
    parser.report(Errors.KeywordNotId);
  }

  if (token === Token.YieldKeyword) {
    if (context & Context.InYieldContext)
      parser.report(Errors.YieldInParameter);
    if (context & Context.Module) parser.report(Errors.YieldIdentInModule);
  }

  if ((token & Token.Type) === (Token.LetKeyword & Token.Type)) {
    if (kind & (BindingKind.Let | BindingKind.Const))
      parser.report(Errors.InvalidLetConstBinding);
  }
  if (token === Token.AwaitKeyword) {
    if (context & Context.InAwaitContext)
      parser.report(Errors.InvalidAwaitAsIdentifier);
    if (context & Context.Module)
      parser.report(Errors.AwaitIdentInModuleOrAsyncFunc);
  }

  const { tokenValue, tokenStart, currentLocation } = parser;
  // A binding identifier is never followed by a division, but it can end a
  // declaration before a line break, so a `/` after it starts a regular expression
  nextToken(parser, context | Context.AllowRegExp);

  scope?.addVarOrBlock(
    context,
    tokenValue,
    kind,
    tokenStart,
    currentLocation,
    origin,
  );

  return parser.finishNode<ESTree.Identifier>(
    {
      type: "Identifier",
      name: tokenValue,
    },
    tokenStart,
  );
}

/**
 * Parses either a JSX element or JSX Fragment
 *
 * @param parser Parser object
 * @param context  Context masks
 * @param inJSXChild
 */

function parseJSXRootElementOrFragment(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inJSXChild: 0 | 1,
  start: Location,
): ESTree.JSXElement | ESTree.JSXFragment {
  // "<" is pre-consumed in parseJSXChildren
  if (!inJSXChild) consume(parser, context | Context.InJSXTag, Token.LessThan);

  // JSX fragments
  if (parser.getToken() === Token.GreaterThan) {
    const openingFragment = parseJSXOpeningFragment(parser, start);
    const [children, closingFragment] = parseJSXChildrenAndClosingFragment(
      parser,
      context,
      privateScope,
      inJSXChild,
    );

    return parser.finishNode<ESTree.JSXFragment>(
      {
        type: "JSXFragment",
        openingFragment,
        children,
        closingFragment,
      },
      start,
    );
  }

  // Unexpected JSX Close
  if (parser.getToken() === Token.Divide) parser.reportUnexpectedToken();

  let closingElement: ESTree.JSXClosingElement | null = null;
  let children: ESTree.JSXChild[] = [];

  const openingElement: ESTree.JSXOpeningElement =
    parseJSXOpeningElementOrSelfCloseElement(
      parser,
      context,
      privateScope,
      inJSXChild,
      start,
    );

  if (!openingElement.selfClosing) {
    [children, closingElement] = parseJSXChildrenAndClosingElement(
      parser,
      context,
      privateScope,
      inJSXChild,
    );

    const close = isEqualTagName(closingElement.name);
    if (isEqualTagName(openingElement.name) !== close)
      parser.report(Errors.ExpectedJSXClosingTag, close);
  }

  return parser.finishNode<ESTree.JSXElement>(
    {
      type: "JSXElement",
      children,
      openingElement,
      closingElement,
    },
    start,
  );
}

/**
 * Parses JSX opening fragment
 *
 * @param parser Parser object
 */
function parseJSXOpeningFragment(
  parser: Parser,
  start: Location,
): ESTree.JSXOpeningFragment {
  nextJSXToken(parser);
  return parser.finishNode<ESTree.JSXOpeningFragment>(
    {
      type: "JSXOpeningFragment",
    },
    start,
  );
}

/**
 * Parses JSX Closing element
 *
 * @param parser Parser object
 * @param context  Context masks
 * @param inJSXChild
 */
function parseJSXClosingElement(
  parser: Parser,
  context: Context,
  inJSXChild: 0 | 1,
  start: Location,
): ESTree.JSXClosingElement {
  consume(parser, context, Token.Divide);
  const name = parseJSXElementName(parser, context);

  if (parser.getToken() !== Token.GreaterThan) {
    parser.report(
      Errors.ExpectedToken,
      KeywordDescTable[Token.GreaterThan & Token.Type],
    );
  }

  if (inJSXChild) {
    nextJSXToken(parser);
  } else {
    nextToken(parser, context);
  }

  return parser.finishNode<ESTree.JSXClosingElement>(
    {
      type: "JSXClosingElement",
      name,
    },
    start,
  );
}

/**
 * Parses JSX closing fragment
 *
 * @param parser Parser object
 * @param context  Context masks
 */
function parseJSXClosingFragment(
  parser: Parser,
  context: Context,
  inJSXChild: 0 | 1,
  start: Location,
): ESTree.JSXClosingFragment {
  consume(parser, context | Context.InJSXTag, Token.Divide);

  if (parser.getToken() !== Token.GreaterThan) {
    parser.report(
      Errors.ExpectedToken,
      KeywordDescTable[Token.GreaterThan & Token.Type],
    );
  }

  if (inJSXChild) {
    nextJSXToken(parser);
  } else {
    nextToken(parser, context);
  }

  return parser.finishNode<ESTree.JSXClosingFragment>(
    {
      type: "JSXClosingFragment",
    },
    start,
  );
}

/**
 * Parses JSX children
 *
 * @param parser Parser object
 * @param context  Context masks
 */
function parseJSXChildrenAndClosingElement(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inJSXChild: 0 | 1,
): [ESTree.JSXChild[], ESTree.JSXClosingElement] {
  const children: ESTree.JSXChild[] = [];
  while (true) {
    const child = parseJSXChildOrClosingElement(
      parser,
      context,
      privateScope,
      inJSXChild,
    );
    if (child.type === "JSXClosingElement") {
      return [children, child];
    }
    children.push(child);
  }
}

/**
 * Parses JSX children
 *
 * @param parser Parser object
 * @param context  Context masks
 */
function parseJSXChildrenAndClosingFragment(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inJSXChild: 0 | 1,
): [ESTree.JSXChild[], ESTree.JSXClosingFragment] {
  const children: ESTree.JSXChild[] = [];
  while (true) {
    const child = parseJSXChildOrClosingFragment(
      parser,
      context,
      privateScope,
      inJSXChild,
    );
    if (child.type === "JSXClosingFragment") {
      return [children, child];
    }
    children.push(child);
  }
}

/**
 * Parses a JSX child node or closing element
 *
 * @param parser Parser object
 * @param context  Context masks
 */
function parseJSXChildOrClosingElement(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inJSXChild: 0 | 1,
) {
  if (parser.getToken() === Token.JSXText) return parseJSXText(parser);
  if (parser.getToken() === Token.LeftBrace)
    return parseJSXExpressionContainer(
      parser,
      context,
      privateScope,
      /*inJSXChild*/ 1,
      /* isAttr */ 0,
    );
  if (parser.getToken() === Token.LessThan) {
    const { tokenStart } = parser;
    nextToken(parser, context | Context.InJSXTag);
    if (parser.getToken() === Token.Divide)
      return parseJSXClosingElement(parser, context, inJSXChild, tokenStart);
    return parseJSXRootElementOrFragment(
      parser,
      context & ~Context.InJSXTag,
      privateScope,
      /*inJSXChild*/ 1,
      tokenStart,
    );
  }

  parser.report(Errors.Unexpected);
}

/**
 * Parses a JSX child node or closing fragment
 *
 * @param parser Parser object
 * @param context  Context masks
 */
function parseJSXChildOrClosingFragment(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inJSXChild: 0 | 1,
) {
  if (parser.getToken() === Token.JSXText) return parseJSXText(parser);
  if (parser.getToken() === Token.LeftBrace)
    return parseJSXExpressionContainer(
      parser,
      context,
      privateScope,
      /*inJSXChild*/ 1,
      /* isAttr */ 0,
    );
  if (parser.getToken() === Token.LessThan) {
    const { tokenStart } = parser;
    nextToken(parser, context | Context.InJSXTag);
    if (parser.getToken() === Token.Divide)
      return parseJSXClosingFragment(parser, context, inJSXChild, tokenStart);
    return parseJSXRootElementOrFragment(
      parser,
      context & ~Context.InJSXTag,
      privateScope,
      /*inJSXChild*/ 1,
      tokenStart,
    );
  }

  parser.report(Errors.Unexpected);
}

/**
 * Parses JSX Text
 *
 * @param parser Parser object
 */
function parseJSXText(parser: Parser): ESTree.JSXText {
  const start = parser.tokenStart;

  nextJSXToken(parser);

  const node = {
    type: "JSXText",
    value: parser.tokenValue as string,
  } as ESTree.JSXText;

  if (parser.options.raw) {
    node.raw = parser.tokenRaw;
  }

  return parser.finishNode(node, start);
}

/**
 * Parses either a JSX element, JSX Fragment or JSX self close element
 *
 * @param parser Parser object
 * @param context  Context masks
 * @param inJSXChild
 */
function parseJSXOpeningElementOrSelfCloseElement(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inJSXChild: 0 | 1,
  start: Location,
): ESTree.JSXOpeningElement {
  if (
    (parser.getToken() & Token.IsIdentifier) !== Token.IsIdentifier &&
    (parser.getToken() & Token.Keyword) !== Token.Keyword
  )
    parser.report(Errors.Unexpected);

  const tagName = parseJSXElementName(parser, context);
  const attributes = parseJSXAttributes(parser, context, privateScope);
  const selfClosing = parser.getToken() === Token.Divide;

  if (selfClosing) consume(parser, context | Context.InJSXTag, Token.Divide);

  if (parser.getToken() !== Token.GreaterThan) {
    parser.report(
      Errors.ExpectedToken,
      KeywordDescTable[Token.GreaterThan & Token.Type],
    );
  }

  if (inJSXChild || !selfClosing) {
    nextJSXToken(parser);
  } else {
    nextToken(parser, context);
  }

  return parser.finishNode<ESTree.JSXOpeningElement>(
    {
      type: "JSXOpeningElement",
      name: tagName,
      attributes,
      selfClosing,
    },
    start,
  );
}

/**
 * Parses JSX element name
 *
 * @param parser Parser object
 * @param context  Context masks
 */
function parseJSXElementName(
  parser: Parser,
  context: Context,
):
  ESTree.JSXIdentifier | ESTree.JSXMemberExpression | ESTree.JSXNamespacedName {
  const { tokenStart } = parser;

  rescanJSXIdentifier(parser);

  let key: ESTree.JSXIdentifier | ESTree.JSXMemberExpression =
    parseJSXIdentifier(parser, context);

  // Namespace
  if (parser.getToken() === Token.Colon)
    return parseJSXNamespacedName(parser, context, key, tokenStart);

  // Member expression
  while (consumeOpt(parser, context, Token.Period)) {
    rescanJSXIdentifier(parser);
    key = parseJSXMemberExpression(parser, context, key, tokenStart);
  }
  return key;
}

/**
 * Parses JSX member expression
 *
 * @param parser Parser object
 * @param context  Context masks
 */
function parseJSXMemberExpression(
  parser: Parser,
  context: Context,
  object: ESTree.JSXIdentifier | ESTree.JSXMemberExpression,
  start: Location,
): ESTree.JSXMemberExpression {
  const property = parseJSXIdentifier(parser, context);
  return parser.finishNode<ESTree.JSXMemberExpression>(
    {
      type: "JSXMemberExpression",
      object,
      property,
    },
    start,
  );
}

/**
 * Parses JSX attributes
 *
 * @param parser Parser object
 * @param context  Context masks
 */
function parseJSXAttributes(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
): (ESTree.JSXAttribute | ESTree.JSXSpreadAttribute)[] {
  const attributes: (ESTree.JSXAttribute | ESTree.JSXSpreadAttribute)[] = [];
  while (
    parser.getToken() !== Token.Divide &&
    parser.getToken() !== Token.GreaterThan &&
    parser.getToken() !== Token.EOF
  ) {
    attributes.push(parseJsxAttribute(parser, context, privateScope));
  }
  return attributes;
}

/**
 * Parses JSX Spread attribute
 *
 * @param parser Parser object
 * @param context  Context masks
 */
function parseJSXSpreadAttribute(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
): ESTree.JSXSpreadAttribute {
  const start = parser.tokenStart;
  const exprContext = context & ~Context.InJSXTag;

  nextToken(parser, exprContext); // skips: '{'
  consume(parser, exprContext | Context.AllowRegExp, Token.Ellipsis);
  const expression = parseExpression(
    parser,
    exprContext,
    privateScope,
    1,
    1,
    parser.tokenStart,
  );
  consume(parser, context | Context.InJSXTag, Token.RightBrace);
  return parser.finishNode<ESTree.JSXSpreadAttribute>(
    {
      type: "JSXSpreadAttribute",
      argument: expression,
    },
    start,
  );
}

/**
 * Parses JSX attribute
 *
 * @param parser Parser object
 * @param context  Context masks
 */
function parseJsxAttribute(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
): ESTree.JSXAttribute | ESTree.JSXSpreadAttribute {
  const { tokenStart } = parser;

  if (parser.getToken() === Token.LeftBrace)
    return parseJSXSpreadAttribute(parser, context, privateScope);
  rescanJSXIdentifier(parser);
  let value: ESTree.JSXAttributeValue | null = null;
  let name: ESTree.JSXNamespacedName | ESTree.JSXIdentifier =
    parseJSXIdentifier(parser, context);

  if (parser.getToken() === Token.Colon) {
    name = parseJSXNamespacedName(parser, context, name, tokenStart);
  }

  // HTML empty attribute
  if (parser.getToken() === Token.Assign) {
    const token = scanJSXAttributeValue(parser, context);
    switch (token) {
      case Token.StringLiteral:
        value = parseLiteral<ESTree.StringLiteral>(
          parser,
          context | Context.InJSXTag,
        );
        break;
      case Token.LessThan:
        value = parseJSXRootElementOrFragment(
          parser,
          context | Context.InJSXTag,
          privateScope,
          /*inJSXChild*/ 0,
          parser.tokenStart,
        )!;
        break;
      case Token.LeftBrace:
        value = parseJSXExpressionContainer(
          parser,
          context,
          privateScope,
          /*inJSXChild*/ 0,
          1,
        ) as ESTree.JSXExpressionContainer;
        break;
      default:
        parser.report(Errors.InvalidJSXAttributeValue);
    }
  }

  return parser.finishNode<ESTree.JSXAttribute>(
    {
      type: "JSXAttribute",
      value,
      name,
    },
    tokenStart,
  );
}

/**
 * Parses JSX namespace name
 *
 * @param parser Parser object
 * @param context  Context masks
 * @param namespace
 */

function parseJSXNamespacedName(
  parser: Parser,
  context: Context,
  namespace: ESTree.JSXIdentifier,
  start: Location,
): ESTree.JSXNamespacedName {
  consume(parser, context, Token.Colon);
  rescanJSXIdentifier(parser);
  const name = parseJSXIdentifier(parser, context);
  return parser.finishNode<ESTree.JSXNamespacedName>(
    {
      type: "JSXNamespacedName",
      namespace,
      name,
    },
    start,
  );
}

/**
 * Parses JSX Expression container
 *
 * @param parser Parser object
 * @param context  Context masks
 * @param inJSXChild
 */
function parseJSXExpressionContainer(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  inJSXChild: 0 | 1,
  isAttr: 0 | 1,
): ESTree.JSXExpressionContainer | ESTree.JSXSpreadChild {
  const { tokenStart: start } = parser;
  const exprContext = context & ~Context.InJSXTag;

  nextToken(parser, exprContext | Context.AllowRegExp);
  const { tokenStart } = parser;
  if (parser.getToken() === Token.Ellipsis) {
    // A spread is only a child, `<a>{...b}</a>`, never an attribute value, `<a b={...c} />`
    if (isAttr) parser.reportUnexpectedToken();
    return parseJSXSpreadChild(parser, exprContext, privateScope, start);
  }

  let expression: ESTree.Expression | ESTree.JSXEmptyExpression;

  if (parser.getToken() === Token.RightBrace) {
    // JSX attributes must only be assigned a non-empty 'expression'
    if (isAttr) parser.report(Errors.InvalidNonEmptyJSXExpr);
    expression = parseJSXEmptyExpression(parser, {
      index: parser.startIndex,
      line: parser.startLine,
      column: parser.startColumn,
    });
  } else {
    expression = parseExpression(
      parser,
      exprContext,
      privateScope,
      1,
      1,
      tokenStart,
    );
  }

  if (parser.getToken() !== Token.RightBrace) {
    parser.report(
      Errors.ExpectedToken,
      KeywordDescTable[Token.RightBrace & Token.Type],
    );
  }

  if (inJSXChild) {
    nextJSXToken(parser);
  } else {
    nextToken(parser, context | Context.InJSXTag);
  }

  return parser.finishNode<ESTree.JSXExpressionContainer>(
    {
      type: "JSXExpressionContainer",
      expression,
    },
    start,
  );
}

/**
 * Parses JSX spread child
 *
 * @param parser Parser object
 * @param context  Context masks
 */
function parseJSXSpreadChild(
  parser: Parser,
  context: Context,
  privateScope: PrivateScope | undefined,
  start: Location,
): ESTree.JSXSpreadChild {
  consume(parser, context | Context.AllowRegExp, Token.Ellipsis);
  const expression = parseExpression(
    parser,
    context,
    privateScope,
    1,
    1,
    parser.tokenStart,
  );

  if (parser.getToken() !== Token.RightBrace) {
    parser.report(
      Errors.ExpectedToken,
      KeywordDescTable[Token.RightBrace & Token.Type],
    );
  }

  // JSX text may follow, as after an expression container
  nextJSXToken(parser);

  return parser.finishNode<ESTree.JSXSpreadChild>(
    {
      type: "JSXSpreadChild",
      expression,
    },
    start,
  );
}

/**
 * Parses JSX empty expression
 *
 * @param parser Parser object
 */
function parseJSXEmptyExpression(
  parser: Parser,
  start: Location,
): ESTree.JSXEmptyExpression {
  return parser.finishNode<ESTree.JSXEmptyExpression>(
    {
      type: "JSXEmptyExpression",
    },
    start,
    // Since " }" is treated as single token, we have to artificially break
    // it into " " and "}".
    parser.tokenStart,
  );
}

/**
 * Parses JSX Identifier
 *
 * @param parser Parser object
 * @param context  Context masks
 */
function parseJSXIdentifier(
  parser: Parser,
  context: Context,
): ESTree.JSXIdentifier {
  const start = parser.tokenStart;

  if (!(parser.getToken() & Token.IsIdentifier)) {
    parser.reportUnexpectedToken();
  }
  const { tokenValue } = parser;
  nextToken(parser, context | Context.InJSXTag);

  return parser.finishNode<ESTree.JSXIdentifier>(
    {
      type: "JSXIdentifier",
      name: tokenValue,
    },
    start,
  );
}

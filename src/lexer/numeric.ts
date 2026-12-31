import { Chars } from "../chars.ts";
import { Context, Flags } from "../common.ts";
import { Errors, ParseError } from "../errors.ts";
import { type Parser } from "../parser/parser.ts";
import { Token } from "../token.ts";
import { CharFlags, CharTypes, isIdentifierStart } from "./charClassifier.ts";
import { advanceChar, NumberKind, toHex } from "./common.ts";

/**
 * Scans numeric literal
 *
 * @param parser  Parser object
 * @param context Context masks
 * @param isFloat
 */
export function scanNumber(
  parser: Parser,
  context: Context,
  kind: NumberKind,
): Token {
  // DecimalLiteral ::
  //   DecimalIntegerLiteral . DecimalDigits_opt
  //   . DecimalDigits
  let char = parser.currentChar;
  let value: any = 0;
  let digit = 9;
  let atStart = kind & NumberKind.Float ? 0 : 1;
  let digits = 0;
  let allowSeparator: 0 | 1 = 0;

  if (kind & NumberKind.Float) {
    value = "." + scanDecimalDigitsOrSeparator(parser, char);
    char = parser.currentChar;
    // It is a Syntax Error if the MV is not an integer. (dot decimalDigits)
    if (char === Chars.LowerN) parser.report(Errors.InvalidBigInt);
  } else {
    if (char === Chars.Zero) {
      char = advanceChar(parser);

      // Hex
      if ((char | 32) === Chars.LowerX) {
        kind = NumberKind.Hex | NumberKind.ValidBigIntKind;
        char = advanceChar(parser); // skips 'X', 'x'
        while (CharTypes[char] & (CharFlags.Hex | CharFlags.Underscore)) {
          if (char === Chars.Underscore) {
            if (!allowSeparator) {
              throw separatorErrorAtCurrentChar(
                parser,
                digits === 0
                  ? Errors.LeadingNumericSeparator
                  : Errors.ContinuousNumericSeparator,
              );
            }
            allowSeparator = 0;
            char = advanceChar(parser);
            continue;
          }
          allowSeparator = 1;
          value = value * 0x10 + toHex(char);
          digits++;
          char = advanceChar(parser);
        }

        if (digits === 0) parser.report(Errors.MissingHexDigits);
        if (!allowSeparator) throw trailingSeparatorError(parser);
        // Octal
      } else if ((char | 32) === Chars.LowerO) {
        kind = NumberKind.Octal | NumberKind.ValidBigIntKind;
        char = advanceChar(parser); // skips 'X', 'x'
        while (CharTypes[char] & (CharFlags.Octal | CharFlags.Underscore)) {
          if (char === Chars.Underscore) {
            if (!allowSeparator) {
              throw separatorErrorAtCurrentChar(
                parser,
                digits === 0
                  ? Errors.LeadingNumericSeparator
                  : Errors.ContinuousNumericSeparator,
              );
            }
            allowSeparator = 0;
            char = advanceChar(parser);
            continue;
          }
          allowSeparator = 1;
          value = value * 8 + (char - Chars.Zero);
          digits++;
          char = advanceChar(parser);
        }
        if (digits === 0) parser.report(Errors.Unexpected);
        if (!allowSeparator) throw trailingSeparatorError(parser);
      } else if ((char | 32) === Chars.LowerB) {
        kind = NumberKind.Binary | NumberKind.ValidBigIntKind;
        char = advanceChar(parser); // skips 'B', 'b'
        while (CharTypes[char] & (CharFlags.Binary | CharFlags.Underscore)) {
          if (char === Chars.Underscore) {
            if (!allowSeparator) {
              throw separatorErrorAtCurrentChar(
                parser,
                digits === 0
                  ? Errors.LeadingNumericSeparator
                  : Errors.ContinuousNumericSeparator,
              );
            }
            allowSeparator = 0;
            char = advanceChar(parser);
            continue;
          }
          allowSeparator = 1;
          value = value * 2 + (char - Chars.Zero);
          digits++;
          char = advanceChar(parser);
        }
        if (digits === 0) parser.report(Errors.Unexpected);
        if (!allowSeparator) throw trailingSeparatorError(parser);
      } else if (CharTypes[char] & CharFlags.Octal) {
        parser.flags |= Flags.Octal;
        kind = NumberKind.ImplicitOctal;
        while (CharTypes[char] & CharFlags.Decimal) {
          if (CharTypes[char] & CharFlags.ImplicitOctalDigits) {
            kind = NumberKind.NonOctalDecimal;
            atStart = 0;
            break;
          }
          value = value * 8 + (char - Chars.Zero);
          char = advanceChar(parser);
        }
        if (char === Chars.Underscore) {
          throw separatorErrorAtCurrentChar(
            parser,
            Errors.ZeroDigitNumericSeparator,
          );
        }
        // Legacy octal integer literals are not permitted in strict mode code
        if (context & Context.Strict && kind & NumberKind.ImplicitOctal) {
          parser.report(Errors.StrictOctalLiteral);
        }
      } else if (CharTypes[char] & CharFlags.ImplicitOctalDigits) {
        parser.flags |= Flags.Octal;
        kind = NumberKind.NonOctalDecimal;
      } else if (char === Chars.Underscore) {
        throw separatorErrorAtCurrentChar(
          parser,
          Errors.ZeroDigitNumericSeparator,
        );
      }
    }

    // Parse decimal digits and allow trailing fractional part
    if (kind & NumberKind.DecimalNumberKind) {
      if (atStart) {
        while (
          digit >= 0 &&
          CharTypes[char] & (CharFlags.Decimal | CharFlags.Underscore)
        ) {
          if (char === Chars.Underscore) {
            if (kind & NumberKind.NonOctalDecimal) {
              throw separatorErrorAtCurrentChar(
                parser,
                Errors.ZeroDigitNumericSeparator,
              );
            }
            char = advanceChar(parser);
            if (char === Chars.Underscore) {
              throw separatorErrorAtCurrentChar(parser);
            }
            allowSeparator = 1;
            continue;
          }
          allowSeparator = 0;
          value = 10 * value + (char - Chars.Zero);
          char = advanceChar(parser);
          --digit;
        }

        if (allowSeparator) throw trailingSeparatorError(parser);

        if (
          digit >= 0 &&
          !isIdentifierStart(char) &&
          char !== Chars.Period &&
          (kind & NumberKind.NonOctalDecimal) === 0
        ) {
          // Most numbers are pure decimal integers without fractional component
          // or exponential notation.  Handle that with optimized code.
          parser.tokenValue = value;
          if (parser.options.raw)
            parser.tokenRaw = parser.source.slice(
              parser.tokenIndex,
              parser.index,
            );
          return Token.NumericLiteral;
        }
      }

      if (kind & NumberKind.NonOctalDecimal) {
        // A NonOctalDecimalIntegerLiteral (`08`, `0779`) has no numeric separators, and its leading
        // digits may have been read as octal above, so take the integer part from the source.
        while (CharTypes[char] & CharFlags.Decimal) char = advanceChar(parser);
        if (char === Chars.Underscore) {
          throw separatorErrorAtCurrentChar(
            parser,
            Errors.ZeroDigitNumericSeparator,
          );
        }
        // NonOctalDecimalIntegerLiterals are not permitted in strict mode code
        if (context & Context.Strict) {
          parser.report(Errors.StrictDecimalWithLeadingZero);
        }
        value = parser.source.slice(parser.tokenIndex, parser.index);
      } else {
        value += scanDecimalDigitsOrSeparator(parser, char);
      }

      char = parser.currentChar;

      // Consume any decimal dot and fractional component.
      if (char === Chars.Period) {
        if (advanceChar(parser) === Chars.Underscore)
          parser.report(Errors.Unexpected);
        kind = NumberKind.Float;
        value += "." + scanDecimalDigitsOrSeparator(parser, parser.currentChar);
        char = parser.currentChar;
      }
    }
  }
  const end = parser.index;

  let isBigInt: 0 | 1 = 0;

  if (char === Chars.LowerN && kind & NumberKind.ValidBigIntKind) {
    isBigInt = 1;
    char = advanceChar(parser);
  } else {
    // Consume any exponential notation. Only decimal literals have an exponent part,
    // so an `e` after a binary, octal or legacy octal literal is left for the check below.
    if (
      (char | 32) === Chars.LowerE &&
      kind & (NumberKind.DecimalNumberKind | NumberKind.Float)
    ) {
      char = advanceChar(parser);

      // '-', '+'
      if (CharTypes[char] & CharFlags.Exponent) char = advanceChar(parser);

      const { index } = parser;

      // Exponential notation must contain at least one digit
      if ((CharTypes[char] & CharFlags.Decimal) === 0)
        parser.report(Errors.MissingExponent);

      // Consume exponential digits
      value +=
        parser.source.substring(end, index) +
        scanDecimalDigitsOrSeparator(parser, char);

      char = parser.currentChar;
    }
  }

  // The source character immediately following a numeric literal must
  // not be an identifier start or a decimal digit
  if (
    (parser.index < parser.end && CharTypes[char] & CharFlags.Decimal) ||
    isIdentifierStart(char)
  ) {
    parser.report(Errors.IDStartAfterNumber);
  }

  if (isBigInt) {
    parser.tokenRaw = parser.source.slice(parser.tokenIndex, parser.index);
    parser.tokenValue = BigInt(
      parser.tokenRaw.slice(0, -1).replaceAll("_", ""),
    );
    return Token.BigIntLiteral;
  }

  if (
    kind &
    (NumberKind.ImplicitOctal |
      NumberKind.Binary |
      NumberKind.Hex |
      NumberKind.Octal)
  ) {
    // Past 2^53 every added digit rounds, so convert the whole literal once.
    if (value > Number.MAX_SAFE_INTEGER) {
      const digits = parser.source
        .slice(parser.tokenIndex, parser.index)
        .replaceAll("_", "");
      value = Number(
        BigInt(kind & NumberKind.ImplicitOctal ? `0o${digits}` : digits),
      );
    }
    parser.tokenValue = value;
  } else {
    parser.tokenValue = +value;
  }

  if (parser.options.raw)
    parser.tokenRaw = parser.source.slice(parser.tokenIndex, parser.index);

  return Token.NumericLiteral;
}

/**
 * Scans numeric literal and skip underscore '_' if it exist
 *
 * @param parser  Parser object
 * @param char Code point
 */
function scanDecimalDigitsOrSeparator(parser: Parser, char: number): string {
  let allowSeparator: 0 | 1 = 0;
  let start = parser.index;
  let ret = "";
  while (CharTypes[char] & (CharFlags.Decimal | CharFlags.Underscore)) {
    if (char === Chars.Underscore) {
      const { index } = parser;
      char = advanceChar(parser);
      if (char === Chars.Underscore) throw separatorErrorAtCurrentChar(parser);
      allowSeparator = 1;
      ret += parser.source.substring(start, index);
      start = parser.index;
      continue;
    }
    allowSeparator = 0;
    char = advanceChar(parser);
  }

  if (allowSeparator) throw trailingSeparatorError(parser);

  return ret + parser.source.substring(start, parser.index);
}

/**
 * A `_` that can't be a separator, reported at the current character, the second `_` in `1__0` or `0x1__0`,
 * or the `_` before any digit in `0x_1`
 */
function separatorErrorAtCurrentChar(
  parser: Parser,
  type:
    | Errors.ContinuousNumericSeparator
    | Errors.LeadingNumericSeparator
    | Errors.ZeroDigitNumericSeparator = Errors.ContinuousNumericSeparator,
): ParseError {
  return new ParseError(
    parser.currentLocation,
    { index: parser.index + 1, line: parser.line, column: parser.column + 1 },
    type,
  );
}

/**
 * A `_` at the end of a numeric literal, reported at the `_` before the current character, `1_` or `0x1_`
 */
function trailingSeparatorError(parser: Parser): ParseError {
  return new ParseError(
    { index: parser.index - 1, line: parser.line, column: parser.column - 1 },
    parser.currentLocation,
    Errors.TrailingNumericSeparator,
  );
}

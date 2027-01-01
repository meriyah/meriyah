import * as t from "node:assert/strict";
import { outdent } from "outdent";
import { describe, it } from "bun:test";
import type * as ESTree from "../../../src/estree.ts";
import { parseSource } from "../../../src/parser.ts";
import { fail, pass } from "../../test-utils.ts";

describe("Miscellaneous - JSX", () => {
  for (const text of [
    "<Component {...x}></Component>;",
    "<Component.Test />;",
    "<div>{...this.props.children}</div>;",
    "{foo && <Something foo={foo} /> }",
    "<Component:Test />;",
    "<Component.Test />;",
    outdent`
      <></>;

      <
      >
        text
      </>;
    `,
    "<div>{this.props.children}</div>;",
    "<a>{}</a>;",
    "<p>{1/2}</p>",
    "<p>{/w/.test(s)}</p>",
  ]) {
    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text, { jsx: true });
      });
    });
    it(text, () => {
      t.doesNotThrow(() => {
        parseSource(text, { jsx: true, webcompat: true });
      });
    });
  }

  it("allows literal Unicode in JSX names and escapes in JS expressions", () => {
    t.doesNotThrow(() =>
      parseSource("<\u00e9 data-id={\\u0061} />", { jsx: true }),
    );
  });

  // Line terminators inside a JSX attribute value have to be counted, or every
  // location after the attribute is wrong. https://github.com/meriyah/meriyah/issues/90
  for (const [name, separator] of [
    ["<LF>", "\n"],
    ["<CR>", "\r"],
    ["<CR><LF>", "\r\n"],
    ["<LS>", "\u2028"],
    ["<PS>", "\u2029"],
  ] as const) {
    it(`${name} in a JSX attribute value counts as one line`, () => {
      // The attribute value holds one line terminator, `var after = 1;` follows
      // one more, so the program ends on line 3.
      const { loc } = parseSource(`<a b="x${separator}y" />;\nvar after = 1;`, {
        jsx: true,
        loc: true,
      });

      t.equal(loc?.end.line, 3);
      t.equal(loc?.end.column, 14);
    });
  }

  // `nextJSXToken` previously looked up line terminators through `CharTypes`,
  // which has the `CarriageReturn`/`LineFeed` flags swapped relative to the
  // conventional `\r`/`\n` mapping and only covers the first 128 code points.
  // That made `<CR><LF>` two line terminators (instead of one), `<LF><CR>`
  // one (instead of two), and skipped `<LS>` / `<PS>` entirely. The decoded
  // `JSXText.value` also kept `<CR><LF>` raw instead of normalizing it to
  // `<LF>`, which Babel and acorn-jsx both do.
  for (const [name, source, expectedValue, expectedEndLine] of [
    ["<LF>", "<a>foo\nbar</a>", "foo\nbar", 2],
    ["<CR>", "<a>foo\rbar</a>", "foo\rbar", 2],
    ["<CR><LF>", "<a>foo\r\nbar</a>", "foo\nbar", 2],
    ["<LF><CR>", "<a>foo\n\rbar</a>", "foo\n\rbar", 3],
    ["<LS>", "<a>foo\u2028bar</a>", "foo\u2028bar", 2],
    ["<PS>", "<a>foo\u2029bar</a>", "foo\u2029bar", 2],
    ["two <CR><LF>", "<a>\r\n\r\n</a>", "\n\n", 3],
  ] as const) {
    it(`${name} in JSX text counts as one line terminator`, () => {
      const ast = parseSource(source, { jsx: true, loc: true });
      const element = (ast.body[0] as ESTree.ExpressionStatement)
        .expression as ESTree.JSXElement;
      const text = element.children[0] as ESTree.JSXText;

      t.equal(text.value, expectedValue);
      t.equal(text.loc?.end.line, expectedEndLine);
    });
  }

  it("normalizes <CR><LF> to <LF> in JSX text value but keeps a lone <CR>", () => {
    const ast = parseSource("<a>foo\r\nbar\rbaz</a>", { jsx: true });
    const element = (ast.body[0] as ESTree.ExpressionStatement)
      .expression as ESTree.JSXElement;
    const text = element.children[0] as ESTree.JSXText;

    // `<CR><LF>` -> `<LF>`, lone `<CR>` stays.
    t.equal(text.value, "foo\nbar\rbaz");
  });

  it("keeps <CR><LF> in the `raw` of JSX text", () => {
    const ast = parseSource("<a>foo\r\n&amp;</a>", { jsx: true, raw: true });
    const element = (ast.body[0] as ESTree.ExpressionStatement)
      .expression as ESTree.JSXElement;
    const text = element.children[0] as ESTree.JSXText;

    t.equal(text.value, "foo\n&");
    t.equal(text.raw, "foo\r\n&amp;");
  });

  // `nextJSXToken` decodes HTML entities in JSX text, `scanJSXString` has to do
  // the same for attribute values. https://github.com/meriyah/meriyah/issues/133
  for (const [attributeValue, value] of [
    ["&amp;", "&"],
    ["&#38;", "&"],
    ["&#x26;", "&"],
    ["&nbsp;", "\u00a0"],
    ["&#0123;&hellip;&#x7D;", "{…}"],
    // Not entities, kept as is
    ["&notanentity;", "&notanentity;"],
    ["&amp", "&amp"],
    ["&#;", "&#;"],
  ] as const) {
    it(`decodes ${attributeValue} in a JSX attribute value`, () => {
      const ast = parseSource(`<a b="${attributeValue}" />`, {
        jsx: true,
        raw: true,
      });
      const element = (ast.body[0] as ESTree.ExpressionStatement)
        .expression as ESTree.JSXElement;
      const attribute = element.openingElement
        .attributes[0] as ESTree.JSXAttribute;
      const literal = attribute.value as ESTree.StringLiteral;

      t.equal(literal.value, value);
      // The raw text is the source slice, decoding must not touch it
      t.equal(literal.raw, `"${attributeValue}"`);
    });
  }

  // White space and comments after `=` don't make the value a normal string
  for (const [name, separator] of [
    ["a space", " "],
    ["a tab", "\t"],
    ["<LF>", "\n"],
    ["<CR><LF> and spaces", "\r\n  "],
    ["a comment", "/* c */"],
    ["a line comment", "// c\n"],
  ] as const) {
    it(`reads a JSX attribute value after ${name}`, () => {
      const rawValue = String.raw`"&amp; \u{x} C:\"`;
      const source = `<a b=${separator}${rawValue} c =${separator}'x\ny' />`;
      const ast = parseSource(source, { jsx: true, raw: true, ranges: true });
      const element = (ast.body[0] as ESTree.ExpressionStatement)
        .expression as ESTree.JSXElement;
      const [first, second] = element.openingElement.attributes.map(
        (attribute) =>
          (attribute as ESTree.JSXAttribute).value as ESTree.StringLiteral,
      );

      t.equal(first.value, "& \\u{x} C:\\");
      t.equal(first.raw, rawValue);
      t.equal(source.slice(first.start, first.end), rawValue);
      t.equal(second.value, "x\ny");
    });
  }

  // `>` closing a JSX opening tag or fragment must not merge with a following `=`
  // into `>=` (which belongs to the JSX text child).
  for (const [label, source, expectedText] of [
    ["after a string attribute", '<a b="x">=1</a>', "=1"],
    ["after an expression attribute", "<a b={c}>===</a>", "==="],
    ["after a spread attribute", "<a {...b}>=1</a>", "=1"],
    ["after a self-closing element attribute", "<a b=<c />>=1</a>", "=1"],
    ["after an element attribute", "<a b=<c>x</c>>=1</a>", "=1"],
    ["after a fragment attribute", "<a b=<>x</>>=1</a>", "=1"],
    ["after nested element attributes", '<a b=<c d="x">=1</c>>=2</a>', "=2"],
    ["after a comment in an opening tag", '<a b="x" /* c */ >=1</a>', "=1"],
    ["in an opening fragment", "<>=1</>", "=1"],
    ["in a fragment after a comment", "< /* c */ >=1</>", "=1"],
  ] as const) {
    it(`does not scan >= across > ${label}`, () => {
      const ast = parseSource(source, { jsx: true, ranges: true });
      const root = (ast.body[0] as ESTree.ExpressionStatement).expression as
        ESTree.JSXElement | ESTree.JSXFragment;
      const text = root.children[0] as ESTree.JSXText;

      t.equal(text.type, "JSXText");
      t.equal(text.value, expectedText);
      t.equal(source.slice(text.start, text.end), expectedText);
    });
  }

  for (const [label, source] of [
    ["inside a JSX element", "<a><>=1</></a>"],
    ["inside a JSX fragment", "<><>=1</></>"],
    ["in a fragment attribute value", "<a b=<>=1</>>=2</a>"],
  ] as const) {
    it(`does not scan >= across > of a nested opening fragment ${label}`, () => {
      const ast = parseSource(source, { jsx: true });
      const outer = (ast.body[0] as ESTree.ExpressionStatement).expression as
        ESTree.JSXElement | ESTree.JSXFragment;
      const fragment = (
        outer.type === "JSXElement" && outer.openingElement.attributes.length
          ? (outer.openingElement.attributes[0] as ESTree.JSXAttribute).value
          : outer.children[0]
      ) as ESTree.JSXFragment;

      t.equal(fragment.type, "JSXFragment");
      t.equal((fragment.children[0] as ESTree.JSXText).value, "=1");
    });
  }

  // What follows a spread child is JSX text, not JavaScript
  for (const [source, expectedChildren] of [
    ["<a>{...b} text</a>", ["{...b}", " text"]],
    ["<a>{...b}, don't</a>", ["{...b}", ", don't"]],
    ["<a>{...b}1st</a>", ["{...b}", "1st"]],
    ["<a>{...b}&amp;</a>", ["{...b}", "&amp;"]],
    ["<a>{...b} </a>", ["{...b}", " "]],
    ["<a>{...b}/* c */</a>", ["{...b}", "/* c */"]],
    ["<a>{...b}// c</a>", ["{...b}", "// c"]],
    ["<a>\n{...b}\n<c />\n</a>", ["\n", "{...b}", "\n", "<c />", "\n"]],
    ["<a>{...b} {...c} {d}</a>", ["{...b}", " ", "{...c}", " ", "{d}"]],
    ["<a>{...b /* } */ } text</a>", ["{...b /* } */ }", " text"]],
    ["<>{...b} text</>", ["{...b}", " text"]],
  ] as const) {
    it(`reads the text after a spread child in ${source}`, () => {
      const ast = parseSource(source, { jsx: true, ranges: true });
      const { children } = (ast.body[0] as ESTree.ExpressionStatement)
        .expression as ESTree.JSXElement | ESTree.JSXFragment;

      t.deepEqual(
        children.map((child) => source.slice(child.start, child.end)),
        expectedChildren,
      );
    });
  }

  // Expressions inside attribute values and expressions following a JSX root
  // must still scan `>=` and `>>` as JavaScript operators.
  for (const [source, expectedOperator] of [
    ["<a b=<c>{1 >= 2}</c>>=3</a> >= 4", ">="],
    ["<a b=<c d={1 >= 2} {...(3 >= 4)} />>=5</a> >> 6", ">>"],
    ["<a b=<c>{<d /> >= 1}</c>>=2</a> >= 3", ">="],
    ["<a b={1 >= 2}>=3</a> >= 4", ">="],
    ["<a {...(1 >= 2)}>=3</a> >= 4", ">="],
    ["<>=1</> >= 2", ">="],
    ["<a b=<c />>=1</a>>=2", ">="],
  ] as const) {
    it(`keeps JavaScript >= / >> operators around ${source}`, () => {
      const ast = parseSource(source, { jsx: true });
      const expr = (ast.body[0] as ESTree.ExpressionStatement)
        .expression as ESTree.BinaryExpression;

      t.equal(expr.type, "BinaryExpression");
      t.equal(expr.operator, expectedOperator);
    });
  }

  // `>` in JSX text right after an opening tag or fragment is rejected as an
  // unexpected `>` in JSX text, not as a `>>` shift operator.
  for (const source of [
    '<a b="x">></a>',
    "<a b={c}>></a>",
    "<a {...b}>></a>",
    "<a b=<c />>></a>",
    "<>></>",
    "<a><>></></a>",
  ]) {
    it(`reports unexpected '>' in JSX text for ${source}`, () => {
      t.throws(
        () => parseSource(source, { jsx: true }),
        /Unexpected token `>`\./,
      );
    });
  }

  fail("Miscellaneous - JSX (fail)", [
    { code: "<a/> = 1", options: { jsx: true } },
    { code: "<a/> += 1", options: { jsx: true } },
    { code: "<></> = 1", options: { jsx: true } },
    { code: "<a/>++", options: { jsx: true } },
    { code: "<a></a>--", options: { jsx: true } },
    { code: "++<a/>", options: { jsx: true } },
    { code: "(<a/>) = 1", options: { jsx: true } },
    { code: "[<a/>] = b", options: { jsx: true } },
    { code: "[<a/> = 1] = b", options: { jsx: true } },
    { code: "[...<a/>] = b", options: { jsx: true } },
    { code: "({ x: <a/> } = b)", options: { jsx: true } },
    { code: "({ ...<a/> } = b)", options: { jsx: true } },
    { code: "for (<a/> of b);", options: { jsx: true } },
    { code: "for (<a/> in b);", options: { jsx: true } },
    { code: "<!--ccc-->", options: { jsx: true } },
    "<",
    "<foo",
    ">",
    "<>",
    "< >",
    "</>",
    "<><//>",
    { code: "<", options: { jsx: true } },
    { code: ">", options: { jsx: true } },
    { code: "<>", options: { jsx: true } },
    { code: "< >", options: { jsx: true } },
    { code: "</>", options: { jsx: true } },
    { code: "<><//>", options: { jsx: true } },
    { code: "<p>", options: { jsx: true } },
    { code: "<p></q>", options: { jsx: true } },
    { code: "<p></>", options: { jsx: true } },
    { code: "<>text</div>", options: { jsx: true } },
    { code: "<p><q></p>", options: { jsx: true } },
    { code: "<1/>", options: { jsx: true } },
    { code: "<div>}</div>", options: { jsx: true } },
    { code: "<div>foo}bar</div>", options: { jsx: true } },
    { code: "<div>></div>", options: { jsx: true } },
    { code: "<div>foo>bar</div>", options: { jsx: true } },
    { code: "<div id={}></div>", options: { jsx: true } },
    { code: "<input value={name disabled />", options: { jsx: true } },
    { code: "<div>{name;}</div>", options: { jsx: true } },
    { code: "<div>{...items;}</div>", options: { jsx: true } },
    { code: "<div>one</div><div>two</div>", options: { jsx: true } },
    { code: "</>", options: { jsx: true } },
    { code: "<a/!", options: { jsx: true } },
    { code: "<img src={}>", options: { jsx: true } },
    { code: "<a b={...c} />", options: { jsx: true } },
    { code: "<a b={...c}></a>", options: { jsx: true } },
    { code: "<a {...b} c={...d} />", options: { jsx: true } },
    { code: "<a b:c={...d} />", options: { jsx: true } },
    { code: "<a b={<c d={...e} />} />", options: { jsx: true } },
    { code: "<a b=: />", options: { jsx: true } },
    { code: "<xyz. />", options: { jsx: true } },
    { code: "<.abc />", options: { jsx: true } },
    { code: "<Foo></Bar>", options: { jsx: true } },
    { code: "<dd><e></e></dddd>;", options: { jsx: true } },
    { code: "<{...b} {...a }>{...b}</{...b}>", options: { jsx: true } },
    { code: "<f><g/></ff>;", options: { jsx: true } },
    { code: "<:path />", options: { jsx: true } },
    { code: "<path></svg:path>", options: { jsx: true } },
    { code: "<a:b></c:d>", options: { jsx: true } },
    { code: "<a:x></b:x>", options: { jsx: true } },
    { code: "<x:a></x:b>", options: { jsx: true } },
    { code: "<a:b-c></a:b-d>", options: { jsx: true } },
    { code: "<a:b-c></a:b>", options: { jsx: true } },
    { code: "<foo.bar></foo.baz>", options: { jsx: true } },
    { code: "<chinese:alladinfoo.bar></foo.baz>", options: { jsx: true } },
    { code: "<foo:bar></foo.baz>", options: { jsx: true } },
    { code: "<foo:bar.baz></foo.baz:bar>", options: { jsx: true } },
    { code: "<foo.bar></foo.baz>", options: { jsx: true } },
    {
      code: "var x = <div>one</div> /* intervening comment */ <div>two</div>;",
      options: { jsx: true },
    },
    { code: "<tag className=></tag>", options: { jsx: true } },
    { code: '<tag ${"className"}="tag"></tag>', options: { jsx: true } },
    { code: "<a: />;", options: { jsx: true } },
    { code: "<:a />;", options: { jsx: true } },
    { code: "<a></b>", options: { jsx: true } },
    { code: '<a foo="bar;', options: { jsx: true } },
    { code: "<a:b></b>;", options: { jsx: true } },
    { code: "<a.b:c></a.b:c>;", options: { jsx: true } },
    { code: "<a[foo]></a[foo]>;", options: { jsx: true } },
    { code: '<a["foo"]></a["foo"]>;', options: { jsx: true } },
    { code: "<a b={}>;", options: { jsx: true } },
    { code: "var x = <div>one</div><div>two</div>;", options: { jsx: true } },
    { code: "<div {props} />;", options: { jsx: true } },
    { code: "<div {...props}>stuff</div {...props}>;", options: { jsx: true } },
    { code: "<a>></a>;", options: { jsx: true } },
    { code: "<a b=}>;", options: { jsx: true } },
    { code: " > ;", options: { jsx: true } },
    { code: "<a>;</>;", options: { jsx: true } },
    { code: "<a b></b>;", options: { jsx: true } },
    { code: "<a.b.c></a>;", options: { jsx: true } },
    { code: " < .a > ;", options: { jsx: true } },
    { code: "a > ;", options: { jsx: true } },
    { code: "[foo] > ;", options: { jsx: true } },
    { code: "<.a></.a>", options: { jsx: true } },
    { code: "<a.></a.>", options: { jsx: true } },
    { code: '<div className"app">', options: { jsx: true } },
    { code: "<div {props} />", options: { jsx: true } },
    { code: "<a>></a>", options: { jsx: true } },
    { code: "<div {...props}>stuff</div {...props}>", options: { jsx: true } },
    { code: "<a><</a>", options: { jsx: true } },
    { code: "[foo] > ;", options: { jsx: true } },
    { code: "[foo] > ;", options: { jsx: true } },
    { code: "[foo] > ;", options: { jsx: true } },
    { code: "[foo] > ;", options: { jsx: true } },
    { code: "var x = <div>one</div>, <div>two</div>;", options: { jsx: true } },
    { code: "<p>{/}</p>", options: { jsx: true } },
    { code: '<div=""></div>', options: { jsx: true } },
    { code: '<div =""></div>', options: { jsx: true } },
    { code: "<div=1></div>", options: { jsx: true } },
    { code: "<div=div></div>", options: { jsx: true } },
    { code: "<div=/>", options: { jsx: true } },
    { code: "<div=-/>", options: { jsx: true } },
    { code: "<div=/>", options: { jsx: true } },
    { code: "<div =/>", options: { jsx: true } },
    { code: "<div=+-%&([)]}.../>", options: { jsx: true } },
    // The error location has to account for the line terminator in the attribute value
    { code: '<a b="x\ny', options: { jsx: true } },
    { code: '<a b="x\r\ny"', options: { jsx: true } },
    // JSX names cannot contain Unicode escape sequences, unlike JS identifiers.
    { code: String.raw`<\u0061 />`, options: { jsx: true } },
    { code: String.raw`<a\u0062 />`, options: { jsx: true } },
    { code: String.raw`<\u{61} />`, options: { jsx: true } },
    { code: String.raw`<a \u0062="x" />`, options: { jsx: true } },
    { code: String.raw`<a.\u0062 />`, options: { jsx: true } },
    { code: String.raw`<a:\u0062 />`, options: { jsx: true } },
    { code: String.raw`<a></\u0061>`, options: { jsx: true } },
  ]);

  pass("Miscellaneous - JSX (pass)", [
    { code: "<a b=<></>></a>", options: { jsx: true } },
    { code: "<a b=<></>>x</a>", options: { jsx: true } },
    { code: "<a b=<></> c=<></>></a>", options: { jsx: true } },
    { code: "<a b=<><c/></>></a>", options: { jsx: true } },
    { code: "x = <></>>1", options: { jsx: true } },
    { code: "x = <></>>=1", options: { jsx: true } },
    { code: "<a/>.b = 1", options: { jsx: true } },
    { code: "<a/>[b]++", options: { jsx: true } },
    { code: "[<a/>.b] = c", options: { jsx: true } },
    { code: "({ x: <a/>.b } = c)", options: { jsx: true } },
    { code: "for (<a/>.b of c);", options: { jsx: true } },
    { code: "x = [<a/>, <b/>]", options: { jsx: true } },
    { code: "<!--ccc-->", options: { jsx: true, webcompat: true } },
    {
      code: outdent`
        class Columns extends React.Component {
          render() {
            return (
              <>
                <td>Hello</td>
                <td>World</td>
              </>
            );
          }
        }
      `,
      options: { jsx: true, ranges: true, loc: true },
    },
    { code: "<div>{111}</div>", options: { jsx: true, ranges: true } },
    { code: "<div></div>", options: { jsx: true, ranges: true } },
    { code: "<div {...[<div/>]} />", options: { jsx: true, ranges: true } },
    { code: "<div >{111}</div>", options: { jsx: true } },
    {
      code: "<div >xxx{111}xxx{222}</div>",
      options: { jsx: true, ranges: true },
    },
    {
      code: "<div >xxx{function(){return <div id={aaa}>111</div>}}xxx{222}</div>",
      options: { jsx: true, ranges: true },
    },
    {
      code: "<ul><li>111</li><li>222</li><li>333</li><li>444</li></ul>",
      options: { jsx: true, ranges: true },
    },
    {
      code: '<div id="复杂结构">xxx{function(){return <div id={aaa}>111</div>}}xxx{222}</div>',
      options: { jsx: true },
    },
    { code: "<ul>  <li>  </li> <li>x</li> </ul>", options: { jsx: true } },
    {
      code: "<option><b>dddd</b><script>333</script><xmp>eee</xmp><template>eeeee</template></option>",
      options: { jsx: true },
    },
    {
      code: '<div id={aa} class="className" > t </div>',
      options: { jsx: true, ranges: true, loc: true, raw: true },
    },
    {
      code: '<div id={function(){ return <div/> }} class="className"><p>xxx</p></div>',
      options: { jsx: true },
    },
    {
      code: '<div id={aa} title={ bb } {...{a:1}} class="className" ></div>',
      options: { jsx: true },
    },
    { code: '<X prop="2"><Y /><Z /></X>', options: { jsx: true } },
    { code: "<X>{a} {b}</X>", options: { jsx: true } },
    {
      code: "<X data-prop={x ? <Y prop={2} /> : <Z>\n</Z>}></X>",
      options: { jsx: true },
    },
    { code: "/** @jsx CUSTOM_DOM */<a></a>", options: { jsx: true } },
    {
      code: outdent`
        import React from 'react'
        const Component = () => (
          <div>Hello, World</div>
        )
      `,
      options: { jsx: true, sourceType: "module" },
    },
    {
      code: outdent`
        <Basic>
          <BasicChild>
            <BasicChild>
              <BasicChild>
                Title 2
              </BasicChild>
            </BasicChild>
          </BasicChild>
        </Basic>
      `,
      options: { jsx: true, sourceType: "module" },
    },
    {
      code: outdent`
        <div>
          one
          <div>
            two
            <span>
              three
            </span>
          </div>
        </div>
      `,
      options: { jsx: true },
    },
    { code: "<>Fragment</>", options: { jsx: true } },
    { code: "<p>hello,world</p>", options: { jsx: true } },
    { code: "<></>", options: { jsx: true, ranges: true } },
    { code: "<    ></   >", options: { jsx: true, ranges: true } },
    {
      code: "< /*starting wrap*/ ></ /*ending wrap*/>;",
      options: { jsx: true },
    },
    { code: "<>hi</>;", options: { jsx: true } },
    {
      code: "<><div>JSXElement</div>JSXText{'JSXExpressionContainer'}</>",
      options: { jsx: true },
    },
    { code: "<><span>hi</span><div>bye</div></>;", options: { jsx: true } },
    {
      code: "<><span>1</span><><span>2.1</span><span>2.2</span></><span>3</span></>;",
      options: { jsx: true },
    },
    { code: "<><span> hi </span> <div>bye</div> </>", options: { jsx: true } },
    {
      code: outdent`
        <>
          <>
            <>
             Ghost!
            </>
          </>
        </>
      `,
      options: { jsx: true },
    },
    {
      code: outdent`
        <>
          <>
            <>
              super deep
            </>
          </>
        </>
      `,
      options: { jsx: true },
    },
    {
      code: outdent`
        <dl>
          {props.items.map(item => (
            <React.Fragment key={item.id}>
              <dt>{item.term}</dt>
              <dd>{item.description}</dd>
            </React.Fragment>
          ))}
        </dl>
      `,
      options: { jsx: true },
    },

    {
      code: outdent`
        <em>
        One
        Two
        Three
        </em>
      `,
      options: { jsx: true },
    },
    {
      code: "<SolarSystem.Earth.America.USA.California.mountain-view></SolarSystem.Earth.America.USA.California.mountain-view>",
      options: { jsx: true },
    },
    { code: "function *g() { yield <h1>Hello</h1> }", options: { jsx: true } },
    { code: "<a>{`${1}`}</a>", options: { jsx: true } },
    {
      code: '<strong><em><a href="{link}"><test/></a></em></strong>',
      options: { jsx: true },
    },
    { code: '<x y="&#123abc &#123;" />', options: { jsx: true } },
    { code: '<a b="&#xA2; &#x00A3;"/>', options: { jsx: true } },
    { code: '<p q="Just my &#xA2;2" />', options: { jsx: true } },
    {
      code: '<a b="&amp;&#38;&#x26;" />;\nvar after = 1;',
      options: { jsx: true, ranges: true, loc: true, raw: true },
    },
    {
      code: '<a b="x\ny" />;\nvar after = 1;',
      options: { jsx: true, ranges: true, loc: true, raw: true },
    },
    {
      code: '<a b="x\ry" />;\nvar after = 1;',
      options: { jsx: true, ranges: true, loc: true, raw: true },
    },
    {
      code: '<a b="x\r\ny" />;\nvar after = 1;',
      options: { jsx: true, ranges: true, loc: true, raw: true },
    },
    {
      code: '<a b="x\u2028y" />;\nvar after = 1;',
      options: { jsx: true, ranges: true, loc: true, raw: true },
    },
    {
      code: '<a b="x\u2029y" />;\nvar after = 1;',
      options: { jsx: true, ranges: true, loc: true, raw: true },
    },
    { code: "class C {  static a = <C.z></C.z> }", options: { jsx: true } },

    { code: "<n:a n:v />", options: { jsx: true } },

    { code: "<n:a />", options: { jsx: true, ranges: true } },
    { code: "<a:b><a:b></a:b></a:b>;", options: { jsx: true, ranges: true } },
    { code: "<a:b-c />", options: { jsx: true, ranges: true } },
    { code: "<a:b-c></a:b-c>", options: { jsx: true } },
    { code: '<a-b:c-d e-f:g-h="1" />', options: { jsx: true } },
    { code: "<a-é></a-é>", options: { jsx: true, ranges: true } },
    { code: "<a b-é={1} />", options: { jsx: true, ranges: true } },
    { code: "<a-𠮷:b-é />", options: { jsx: true, ranges: true, loc: true } },
    { code: "<a e:f-g />", options: { jsx: true, ranges: true } },
    {
      code: "<A aa={aa.bb.cc} bb={bb.cc.dd}><div>{aa.b}</div></A>",
      options: { jsx: true },
    },

    {
      code: "var component = <Component {...props} />;",
      options: { jsx: true },
    },
    {
      code: outdent`
        class SayHello extends React.Component {
          constructor(props) {
            super(props);
            this.state = {message: 'Hello!'};
            // This line is important!
            this.handleClick = this.handleClick.bind(this);
          }
          handleClick() {
            alert(this.state.message);
          }
          render() {
            // Because "this.handleClick" is bound, we can use it as an event handler.
            return (
              <button onClick={this.handleClick}>
                Say hello
              </button>
            );
          }
        }
      `,
      options: { jsx: true },
    },
    { code: "<a>{\r\n}</a>", options: { jsx: true } },
    {
      code: "<a>{/* this\nis\na\nmulti-line\ncomment */}</a>",
      options: { jsx: true },
    },
    /*[
      '<a>= == =</a>',
      Context.OptionsJSX,
      {
        type: 'Program',
        sourceType: 'script',
        body: [
          {
            type: 'ExpressionStatement',
            expression: {
              type: 'JSXElement',
              children: [
                {
                  type: 'JSXText',
                  value: '= == ='
                }
              ],
              openingElement: {
                type: 'JSXOpeningElement',
                name: {
                  type: 'JSXIdentifier',
                  name: 'a'
                },
                attributes: [],
                selfClosing: false
              },
              closingElement: {
                type: 'JSXClosingElement',
                name: {
                  type: 'JSXIdentifier',
                  name: 'a'
                }
              }
            }
          }
        ]
      }
    ],*/
    { code: "<this />", options: { jsx: true } },
    {
      code: '<Switch checkedChildren="开" unCheckedChildren={"关"} />',
      options: { jsx: true },
    },
    { code: '<a b="&notanentity;" />', options: { jsx: true } },
    {
      code: 'let child = <img src={url} key="img" />;',
      options: { jsx: true },
    },
    {
      code: '<img src="/cat.jpg" style={{ position: "absolute", left: mouse.x, top: mouse.y }} />',
      options: { jsx: true },
    },
    { code: "<Component {...{...props, y: 1 }} />", options: { jsx: true } },
    { code: "<Component {...props} y={1} />", options: { jsx: true } },
    { code: "<a {.../b/.exec(c)?.groups} />", options: { jsx: true } },
    { code: "<a {... /=/} />", options: { jsx: true } },
    { code: "<a>{.../b/.exec(c)}</a>", options: { jsx: true } },
    {
      code: outdent`
        var div = (
          <div className='foo'>
            <img src='foo.gif'/>
            <img src='bar.gif'/>
          </div>
        );
      `,
      options: { jsx: true },
    },
    {
      code: outdent`
        <h1>
          Hello {name}
          !
        </h1>
      `,
      options: { jsx: true },
    },
    {
      code: outdent`
        var div = (
          <div>
            { images.map( src => <img src={src}/> ) }
          </div>
        );
      `,
      options: { jsx: true },
    },
    {
      code: "<div {...c}> {...children}{a}{...b}</div>",
      options: { jsx: true },
    },
    { code: "function* test() { yield <Hey />;    }", options: { jsx: true } },
    { code: "function* test() { yield (<Hey />); }", options: { jsx: true } },
    {
      code: "<div {...c}> {...children}{a}{...b}</div>",
      options: { jsx: true },
    },
    {
      code: 'function Meet({name = "world"}) { return <div>Hello, {name}</div>; }',
      options: { jsx: true },
    },
    {
      code: "const d1 = <TestingOneThing y1 extra-data />;",
      options: { jsx: true },
    },
    {
      code: 'const d2 = <TestingOneThing extra-data="hello" />;',
      options: { jsx: true },
    },
    { code: "<a b={x ? <c /> : <d />} />", options: { jsx: true } },
    { code: '<Test {...{a: "foo"}} {...{b: 123}} />;', options: { jsx: true } },
    {
      code: outdent`
        ReactDOM.render(
          <CommentBox url="/api/comments" pollInterval={2000} />,
          document.getElementById('content')
        );
      `,
      options: { jsx: true },
    },
    { code: "<div>{0}</div>;", options: { jsx: true } },
    { code: "(<div />) < x;", options: { jsx: true } },
    { code: '<div>{() => (<div text="wat" />)}</div>', options: { jsx: true } },
    { code: "<a />;", options: { jsx: true } },
    {
      code: 'const c2 = <OneThing yy={100}  yy1="hello"/>;',
      options: { jsx: true },
    },
    {
      code: 'const c3 = <OneThing yxx="hello" ignore-prop />',
      options: { jsx: true },
    },
    {
      code: 'const d3 = <TestingOneThing extra-data="hello" yy="hihi" />',
      options: { jsx: true },
    },
    {
      code: 'const d4 = <TestingOneThing extra-data="hello" yy={9} direction={10} />',
      options: { jsx: true },
    },
    {
      code: 'const d5 = <TestingOneThing extra-data="hello" yy="hello" name="Bob" />',
      options: { jsx: true },
    },
    {
      code: 'const e3 = <TestingOptional y1="hello"/>',
      options: { jsx: true },
    },
    {
      code: 'const e4 = <TestingOptional y1="hello" y2={1000} />',
      options: { jsx: true },
    },
    { code: "const e5 = <TestingOptional y1 y3/>", options: { jsx: true } },
    {
      code: "const e6 = <TestingOptional y1 y3 y2={10} />",
      options: { jsx: true },
    },
    {
      code: "const e2 = <TestingOptional y1 y3 extra-prop/>",
      options: { jsx: true },
    },
    {
      code: 'let k3 = <Comp a={10} b="hi"><Button /><AnotherButton /></Comp>',
      options: { jsx: true },
    },
    { code: 'var selfClosed2 = <div x="1" />', options: { jsx: true } },
    { code: 'var selfClosed5 = <div x={0} y="0" />', options: { jsx: true } },
    { code: 'var selfClosed6 = <div x={"1"} y="0" />', options: { jsx: true } },
    { code: 'var selfClosed7 = <div x={p} y="p" b />', options: { jsx: true } },
    {
      code: 'var openClosed4 = <div n="m">{p < p}</div>',
      options: { jsx: true },
    },
    { code: "var rewrites1 = <div>{() => this}</div>", options: { jsx: true } },
    {
      code: "var rewrites2 = <div>{[p, ...p, p]}</div>",
      options: { jsx: true },
    },
    { code: "var rewrites3 = <div>{{p}}</div>", options: { jsx: true } },
    {
      code: "var rewrites4 = <div a={() => this}></div>",
      options: { jsx: true, ranges: true },
    },
    {
      code: "var rewrites5 = <div a={[p, ...p, p]}></div>",
      options: { jsx: true },
    },
    {
      code: "var rewrites6 = <div a={{p}}></div>",
      options: { jsx: true, ranges: true },
    },
    { code: "var whitespace1 = <div>      </div>", options: { jsx: true } },
    { code: "var whitespace2 = <div>  {p}    </div>", options: { jsx: true } },
    { code: "const Tag = (x) => <div></div>", options: { jsx: true } },
    { code: "<div>hi hi hi!</div>", options: { jsx: true } },
    { code: 'var m = <div x-y="val"></div>', options: { jsx: true } },

    { code: 'var o = <div x-yy="val"></div>', options: { jsx: true } },
    { code: 'var p = <div xx-yy="val"></div>', options: { jsx: true } },
    { code: 'var e = <div xxxxx="val"></div>', options: { jsx: true } },
    {
      code: 'const b3 = <MainButton {...{goTo:"home"}} extra />',
      options: { jsx: true },
    },
    {
      code: "const c1 = <NoOverload  {...{onClick: (k) => {console.log(k)}}} extra />",
      options: { jsx: true },
    },
    {
      code: 'const d1 = <NoOverload1 {...{goTo:"home"}} extra  />',
      options: { jsx: true },
    },
    {
      code: "let k1 = <div> <h2> Hello </h2> <h1> world </h1></div>",
      options: { jsx: true },
    },
    {
      code: 'let k3 = <div> {1} {"That is a number"} </div>',
      options: { jsx: true },
    },
    {
      code: "<LeftRight left=<a /> right=<b>monkeys</b> />",
      options: { jsx: true },
    },
    {
      code: "<america state=<usa.california></usa.california> />",
      options: { jsx: true },
    },
    { code: "<america state=<a/> />", options: { jsx: true } },
    { code: "<div {...children}></div>", options: { jsx: true } },
    { code: "<a b={[...c]} d={{...e}} f={g(...h)} />", options: { jsx: true } },
    { code: "<a b={<c>{...d}</c>} />", options: { jsx: true } },
    { code: "<div {...a }>{...b}</div>", options: { jsx: true, loc: true } },
    { code: "let e1 = <EmptyProp {...{}} />", options: { jsx: true } },
    { code: "let e2 = <EmptyProp {...j} />", options: { jsx: true } },
    {
      code: 'let e5 = <EmptyProp {...{ "data-prop": true}} />',
      options: { jsx: true },
    },
    { code: '<div>{() => <div text="wat" />}</div>', options: { jsx: true } },
    { code: '<Poisoned {...{x: "ok", y: "2"}} />', options: { jsx: true } },
    { code: 'let w = <Poisoned {...{x: 5, y: "2"}}/>', options: { jsx: true } },
    {
      code: 'let w1 = <Poisoned {...{x: 5, y: "2"}} X="hi" />',
      options: { jsx: true },
    },
    { code: "<div>\n</div>", options: { jsx: true } },
    {
      code: '<div attr="&#0123;&hellip;&#x7D;"></div>',
      options: { jsx: true },
    },
    { code: "<div attr='\"'></div>", options: { jsx: true } },
    { code: "<foo bar=<baz.zoo></baz.zoo> />", options: { jsx: true } },
    { code: "<a href={link}></a>", options: { jsx: true } },
    { code: "<img width={320}/>", options: { jsx: true, ranges: true } },
    { code: "<日本語></日本語>", options: { jsx: true } },
    {
      code: outdent`
        <em>
        One
        Two
        Three
        </em>
      `,
      options: { jsx: true },
    },

    {
      code: "<SolarSystem.Earth.America.USA.California.mountain-view />",
      options: { jsx: true, ranges: true },
    },
    {
      code: "<div> foo:bar</div>",
      options: { jsx: true, ranges: true, raw: true },
    },
    {
      code: "<div><li>Item 1</li><li>Item 1</li></div>",
      options: { jsx: true },
    },
    {
      code: "<div style={{color: 'red', fontWeight: 'bold'}} />",
      options: { jsx: true },
    },
    { code: "<h1>Hello {data.target}</h1>", options: { jsx: true } },
    {
      code: outdent`
        <div style={{ height: '100%' }} onMouseMove={this.handleMouseMove}>
          <h1>Move the mouse around!</h1>
          <p>The current mouse position is ({this.state.x}, {this.state.y})</p>
        </div>
      `,
      options: { jsx: true },
    },
    { code: "var element = <Hello name={name}/>", options: { jsx: true } },
    { code: "var div = <div contentEditable />", options: { jsx: true } },
    { code: "<div {...this.props}/>", options: { jsx: true } },
    { code: "<Foo> <h1>Hello {name}!</h1>   </Foo>", options: { jsx: true } },

    { code: "<Foo> {true} </Foo>", options: { jsx: true } },

    { code: "<a>{ }</a>", options: { jsx: true } },
    { code: "<a>{b}</a>", options: { jsx: true } },
    { code: "<input disabled />", options: { jsx: true } },
    { code: "<a>{/* this is a comment */}</a>", options: { jsx: true } },
    { code: "<div>@test content</div>", options: { jsx: true } },
    {
      code: "<div><br />7x invalid-js-identifier</div>",
      options: { jsx: true },
    },
    { code: "<a.b></a.b>", options: { jsx: true } },
    { code: "<a>    </a>", options: { jsx: true } },
    {
      code: "<title>{ {caption} }</title>",
      options: { jsx: true, ranges: true },
    },
    { code: '"use strict"; <async />', options: { jsx: true } },
    { code: "<A.B.C.D.E.foo-bar />", options: { jsx: true } },
    { code: "<a>  <b><c/></b> </a>", options: { jsx: true } },

    { code: "<Test.X></Test.X>", options: { jsx: true } },
    {
      code: "<View {...this.props} {...this.state} />",
      options: { jsx: true },
    },
    { code: "<div />", options: { jsx: true } },

    { code: "<a>{}</a>", options: { jsx: true } },
    { code: "<a> a </a>", options: { jsx: true } },
    { code: "<a/>", options: { jsx: true } },
    { code: "<div><span></span></div>", options: { jsx: true } },
    { code: "<div>{ }</div>", options: { jsx: true, ranges: true, loc: true } },
    {
      code: "<div>&nbsp;&amp;</div>",
      options: { jsx: true, ranges: true, loc: true, raw: true },
    },
    { code: "<a><// line\n/a>;", options: { jsx: true, ranges: true } },
    { code: "<// line\na\n><\n/\na\n>;", options: { jsx: true, ranges: true } },
    { code: "<a></* block */\n/a>;", options: { jsx: true } },
    {
      code: "</* open fragment */>\n</ /* close fragment */>;",
      options: { jsx: true, ranges: true },
    },
    { code: "<a><  /a>", options: { jsx: true, ranges: true } },
    { code: "<a with-dash />", options: { jsx: true } },
    { code: "<with-dash />", options: { jsx: true } },
    { code: "<a with />", options: { jsx: true } },
    { code: "<with/>", options: { jsx: true } },
    { code: "<a>=</a>", options: { jsx: true } },
    { code: "<a/>==1", options: { jsx: true } },
  ]);
});

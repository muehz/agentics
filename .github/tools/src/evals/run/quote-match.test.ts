import assert from "node:assert/strict";
import { test } from "node:test";
import { markdownQuotes } from "./quote-match.ts";

// Banks and rubrics can hold prompts, so most cases read the source as one.
const quotesMarkdown = (source: string | Buffer, quote: string) =>
  markdownQuotes(source, { prompts: true })(quote);

const wrapped =
  "Do the references contain enough detail to execute the\r\nworkflow? Never publish.\n\nAsk **first**, then run `npm test`.\n- Keep `snake_case` and *.md files.\n- Stop.";

for (const [name, quote] of [
  ["exact text across a wrap", "execute the\r\nworkflow?"],
  ["a wrapped line quoted on one line", "to execute the workflow?"],
  ["dropped bold and code markers", "Ask first, then run npm test."],
  ["half of a bold pair", "first**, then run npm test."],
  ["half of a code span", "first, then run `npm"],
  ["an exact marker", "`"],
] as const)
  test(`a citation matches ${name}`, () => {
    assert.ok(quotesMarkdown(wrapped, quote));
    assert.ok(quotesMarkdown(Buffer.from(wrapped), quote));
  });

for (const [name, quote] of [
  ["a changed word", "to execute the plan?"],
  ["a dropped word", "Never publish. first, then run"],
  ["elided text", "Do the references ... execute the workflow?"],
  ["one source line quoted across two", "Never\npublish."],
  ["changed case", "never publish."],
  ["changed punctuation", "execute the workflow. Never publish."],
  ["words joined across a wrap", "execute theworkflow?"],
  ["a dropped blank line", "Never publish. Ask first"],
  ["a dropped list marker", "npm test. Keep snake_case"],
  ["a dropped underscore", "Keep snakecase"],
  ["a dropped glob", "and .md files"],
  ["added markers", "to **execute** the workflow?"],
  ["only markers", "****"],
  ["only whitespace the source lacks", "\n\n\n"],
] as const)
  test(`a citation rejects ${name}`, () => {
    assert.equal(quotesMarkdown(wrapped, quote), false);
  });

const literal =
  "Exclude `/docs/specs/**/temp/` and docs/**/draft.\nCall `f(**options)` or 2**3, then **stop** and run **`npm test`**.\n\n```js\n\ng(**rest)\n```\n\nPower is x ** y.";

for (const quote of [
  "Exclude `/docs/specs/**/temp/` and docs/**/draft. Call",
  "Exclude /docs/specs/**/temp/ and docs/**/draft. Call",
  "Call `f(**options)` or 2**3, then stop and run npm test.",
])
  test(`a citation keeps literal asterisks in ${quote}`, () => {
    assert.ok(quotesMarkdown(literal, quote));
  });

for (const quote of [
  "Exclude `/docs/specs//temp/`",
  "Exclude /docs/specs//temp/",
  "docs//draft",
  "Call f(options)",
  "or 23, then",
  "g(rest)",
  "is x  y.",
])
  test(`a citation rejects lost asterisks in ${quote}`, () => {
    assert.equal(quotesMarkdown(literal, quote), false);
  });

const substitution = "Run ``echo `whoami` now``\nonce.\n\n```sh\nX=`date`\n```";

for (const [quote, expected] of [
  ["Run ``echo `whoami` now`` once.", true],
  ["now once.", false],
  ["Run echo whoami now", false],
  ["Run `echo whoami now` once.", false],
  ["X=date", false],
] as const)
  test(`backticks inside code ${expected ? "allow" : "reject"} ${quote}`, () => {
    assert.equal(quotesMarkdown(substitution, quote), expected);
  });

for (const [name, source, quote, expected] of [
  [
    "a tilde fence keeps asterisks",
    "~~~python\nf(**options)\n~~~",
    "f(options)",
    false,
  ],
  ["a tilde fence keeps backticks", "~~~sh\nX=`date`\n~~~", "X=date", false],
  [
    "a longer fence holds a shorter one",
    "````md\n```\na `b`\n```\nc `d`\n````",
    "a b",
    false,
  ],
  [
    "prose resumes after a fence",
    "~~~\na\n~~~\nThen `stop`\nnow.",
    "Then stop now.",
    true,
  ],
  ["a fence in a list item", "- ```sh\n  X=`date`\n  ```", "X=date", false],
  [
    "fenced commands stay on their lines",
    "```sh\ncd a\nrm b\n```",
    "cd a rm b",
    false,
  ],
  [
    "a fenced prompt can be unwrapped",
    "```text\nPlan it\nfirst.\n```",
    "Plan it first.",
    true,
  ],
  [
    "a fenced prompt keeps its markers",
    "```text\nRun `date`\nnow.\n```",
    "Run date now.",
    false,
  ],
  [
    "unformatted code keeps its asterisks",
    "Call `f(**options)`\nnow.",
    "Call f(**options) now.",
    true,
  ],
  [
    "unformatted code can touch bold text",
    "Run **`f(**a)`**\nnow.",
    "Run f(**a) now.",
    true,
  ],
  [
    "an unpaired backtick is literal",
    "Type a ` key\nnow.",
    "Type a key now.",
    false,
  ],
  [
    "list items do not pair",
    "- Type `\n- Press ` twice",
    "Type  - Press  twice",
    false,
  ],
  [
    "an escaped backtick is literal",
    "Type \\`x\\`\nnow.",
    "Type \\x\\ now.",
    false,
  ],
  [
    "a fence line with a language does not close",
    "```md\n```js\na `b`\n```",
    "a b",
    false,
  ],
  [
    "prose resumes after a prompt",
    "```text\na\n```\nThen `stop`\nnow.",
    "Then stop now.",
    true,
  ],
  [
    "triple backticks can be inline code",
    "```a``` uses `b`\nnow.",
    "uses b now.",
    true,
  ],
  [
    "asterisks before a letter do not close bold",
    "x = **b**c\nnow.",
    "x = bc now.",
    false,
  ],
  [
    "asterisks after a slash do not open bold",
    "src/**a and b**\nnow.",
    "src/a and b now.",
    false,
  ],
  [
    "asterisks before a space do not open bold",
    "x ** y** z\nnow.",
    "x  y z now.",
    false,
  ],
  [
    "asterisks after a space do not close bold",
    "f(**a, b **)\nnow.",
    "f(a, b ) now.",
    false,
  ],
  [
    "unpaired asterisks in a call are literal",
    "Call f(**options)\nnow.",
    "Call f(options) now.",
    false,
  ],
  [
    "unpaired asterisks in a type are literal",
    "Use char **argv\nnow.",
    "Use char argv now.",
    false,
  ],
  [
    "unpaired asterisks in a glob are literal",
    "Skip **.pem and **.key\nfiles.",
    "Skip .pem and .key files.",
    false,
  ],
  [
    "indented lines under prose keep their indentation",
    "if (admin):\n    grant_access()",
    "if (admin):\ngrant_access()",
    false,
  ],
  ["nested keys keep their indentation", "a:\n  b: 1", "a: b: 1", false],
  [
    "an indented block keeps its lines",
    "Run:\n\n    cd a\n    rm b",
    "cd a rm b",
    false,
  ],
  [
    "an indented block keeps its markers",
    "Run:\n\n    X=`date`",
    "X=date",
    false,
  ],
  ["a tab indents a block", "Run:\n\n\tX=`date`", "X=date", false],
  [
    "a prompt keeps its indentation",
    "```text\na:\n  b: 1\n```",
    "a: b: 1",
    false,
  ],
  [
    "a wrapped list item can be unwrapped",
    "1. Stop `now`\n   and wait.\n    - Then **go**\n      home.",
    "Stop now and wait.\n    - Then go home.",
    true,
  ],
  [
    "a list item's second paragraph can be unwrapped",
    "10. Stop.\n\n    Then `wait`\n    here.",
    "Then wait here.",
    true,
  ],
  [
    "prose after a list ends its indentation",
    "10. Stop.\n\nRun:\n\n    X=`date`",
    "X=date",
    false,
  ],
  [
    "an indented prompt can be unwrapped",
    "- Send:\n\n  ```text\n  Plan it\n  first.\n  ```",
    "Plan it first.",
    true,
  ],
  [
    "a paragraph can sit deeper than its list item",
    "1. Stop.\n\n    Then `wait`\n    here.",
    "Then wait here.",
    true,
  ],
  [
    "a quote cannot split a fenced command",
    "```sh\necho hello exit 1\n```",
    "echo hello\nexit 1",
    false,
  ],
  [
    "a quote cannot split an indented command",
    "Run:\n\n    echo hello exit 1",
    "echo hello\nexit 1",
    false,
  ],
  [
    "a quote cannot indent a fenced line",
    "~~~\na:\n\nb: 1\n~~~",
    "a:\n\n  b: 1",
    false,
  ],
  [
    "a quote cannot indent its first fenced line",
    "~~~\na: 1\n~~~",
    "  a: 1",
    false,
  ],
  [
    "a quote cannot pad a fenced line before a break",
    "~~~\na\n\nb\n~~~",
    "a \n\nb",
    false,
  ],
  [
    "a quote can span prose and fenced lines",
    "Run **this**:\n\n~~~\na:\n  b\n~~~",
    "Run this:\n\n~~~\na:\n  b",
    true,
  ],
  [
    "a quote can keep the source's breaks and indentation",
    "- Ask **first**.  \n  Now.\n\n  Then\n  go.",
    "Ask first.  \n  Now.\n\n  Then\n  go.",
    true,
  ],
  [
    "a quote cannot turn a wrap into a paragraph",
    "Ask **first**, then go.",
    "Ask first,\n\nthen go.",
    false,
  ],
  [
    "a quote can use Windows line endings in code",
    "~~~\na\nb\n~~~",
    "a\r\nb",
    true,
  ],
  ["a quote can end with a line break", "Ask **first**.", "Ask first.\n", true],
  [
    "a quote cannot split inline code",
    "Run `echo hello exit 1`.",
    "echo hello\nexit 1",
    false,
  ],
  [
    "a quote cannot split inline code in a prompt",
    "~~~text\nRun `echo hello exit 1`.\n~~~",
    "echo hello\nexit 1",
    false,
  ],
  [
    "a quote can keep a wrap inside inline code",
    "**Run** `npm\ntest` now.",
    "Run npm\ntest now.",
    true,
  ],
  [
    "a quote can unwrap inline code",
    "**Run** it, then `npm\ntest` now.",
    "Run it, then npm test now.",
    true,
  ],
  [
    "a quote cannot add a wrap beside inline code",
    "Then `npm test` now.",
    "Then\nnpm test\nnow.",
    false,
  ],
  [
    "a fenced prompt keeps its bold markers",
    "~~~text\nAsk **first**\nnow.\n~~~",
    "Ask first now.",
    false,
  ],
  [
    "a quote ending inside bold",
    "Always **ask first**\nthen go.",
    "Always ask",
    true,
  ],
  [
    "a quoted fence does not close an unquoted one",
    "```md\n> ```\nX=`date`\n```",
    "X=date",
    false,
  ],
  [
    "a far-indented fence does not close one",
    "```md\n    ```\nX=`date`\n```",
    "X=date",
    false,
  ],
  [
    "a fence closed by its list item's end leaves the rest exact",
    "- ```md\n```\nX=`date`",
    "X=date",
    false,
  ],
  [
    "an indented fence leaves the rest exact",
    "    ```\n```\nX=`date`",
    "X=date",
    false,
  ],
  [
    "text after an indented fence is prose",
    "Run:\n\n    ```text\n\necho hello\nexit 1",
    "echo hello exit 1",
    true,
  ],
  [
    "text after a list item's prompt is prose",
    "- ```text\n  a\necho hello\nexit 1",
    "echo hello exit 1",
    true,
  ],
  [
    "a fence closes with a small indent",
    "```md\na\n   ```\nX=`date`",
    "X=date",
    true,
  ],
  [
    "a quote cannot change code in a block quote",
    ">     X=`date`",
    "X=date",
    false,
  ],
  [
    "a quote cannot split a command in a block quote",
    ">     echo hello exit 1",
    "echo hello\nexit 1",
    false,
  ],
  [
    "a quote cannot change lines continuing a block quote",
    "> `\nX=`date`",
    "X=date",
    false,
  ],
  [
    "a paragraph after a block quote is prose",
    "> a\n\nX=`date`",
    "X=date",
    true,
  ],
  [
    "a quote cannot change code that starts a list item",
    "-     X=`date`",
    "X=date",
    false,
  ],
  [
    "a quote cannot change tabbed code in a list item",
    "-\t\tX=`date`",
    "X=date",
    false,
  ],
  [
    "an empty list item does not hold later text",
    "  - \n\n    X=`date`",
    "X=date",
    false,
  ],
  [
    "a thematic break is not a list item",
    "- ---\n    \n    X=`date`",
    "X=date",
    false,
  ],
  [
    "text outside a list item does not extend it",
    "- a\n\nb\n\n    X=`date`",
    "X=date",
    false,
  ],
  ["a tab aligns to a tab stop", "- a\n\n  \tX=`date`", "X=date", true],
  [
    "a quote cannot change front matter",
    "---\na: X=`date`\n---",
    "a: X=date",
    false,
  ],
  [
    "text after front matter is prose",
    "---\na: 1\n---\nX=`date`",
    "X=date",
    true,
  ],
  ["a quote cannot change HTML", "<div>\nX=`date`\n</div>", "X=date", false],
  [
    "a paragraph after HTML is prose",
    "<div>\n</div>\n\nX=`date`",
    "X=date",
    true,
  ],
  [
    "a quote cannot change a preformatted block",
    "<pre>\na\n\nX=`date`\n</pre>",
    "X=date",
    false,
  ],
  [
    "text after a preformatted block is prose",
    "<pre>\na\n</pre>\nX=`date`",
    "X=date",
    true,
  ],
  [
    "text after a one-line preformatted block is prose",
    "<pre>a</pre>\nX=`date`",
    "X=date",
    true,
  ],
  [
    "a quote cannot change an HTML comment",
    "<!--\na\n\nX=`date`\n-->",
    "X=date",
    false,
  ],
  [
    "text after a one-line comment is prose",
    "<!-- a -->\nX=`date`",
    "X=date",
    true,
  ],
  [
    "text after a longer comment is prose",
    "<!--\na\n-->\nX=`date`",
    "X=date",
    true,
  ],
  ["a declaration leaves the rest exact", "<?a\n\nX=`date`", "X=date", false],
  [
    "HTML closed by its list item's end leaves the rest exact",
    "- <!--\n```\n-->\nX=`date`",
    "X=date",
    false,
  ],
  [
    "a quote cannot split a command in prose",
    "Run **this**: echo hello exit 1",
    "Run this: echo hello\nexit 1",
    false,
  ],
  [
    "a quote cannot add indentation at its start",
    "**Run** grant_access()",
    "  Run grant_access()",
    false,
  ],
  [
    "a quote cannot add indentation after a wrap",
    "**if** x:\ngrant_access()",
    "if x:\n  grant_access()",
    false,
  ],
  [
    "a quote cannot deepen indentation after a wrap",
    "- **if** x:\n  grant_access()",
    "if x:\n    grant_access()",
    false,
  ],
  [
    "a quote cannot add indentation to a paragraph",
    "**if** x:\n\ngrant_access()",
    "if x:\n\n  grant_access()",
    false,
  ],
  [
    "a quote can keep a wrap without its indentation",
    "- Ask **first**\n  now.",
    "Ask first\nnow.",
    true,
  ],
  [
    "a quote can start with a wrapped line's indentation",
    "- Ask\n  **first** now.",
    "  first now.",
    true,
  ],
  [
    "a quote can add spaces only where the source has them",
    "Ask **first** now.",
    "Ask first  now.",
    false,
  ],
  [
    "a quote can keep a nested item's indentation",
    "- **a**\n  - b",
    "a\n  - b",
    true,
  ],
  [
    "a quote cannot drop spaces before a wrap in inline code",
    'Run `printf "a  \nb"` now.',
    'Run printf "a b" now.',
    false,
  ],
  [
    "a quote cannot drop spaces before a wrap in a prompt's code",
    '~~~text\nRun `printf "a  \nb"` now.\n~~~',
    'Run `printf "a b"` now.',
    false,
  ],
  [
    "a quote can unwrap inline code that has spaces before the wrap",
    'Run `printf "a  \nb"` now.',
    'Run printf "a   b" now.',
    true,
  ],
  [
    "a quote can keep a wrap after spaces in inline code",
    'Run `printf "a  \nb"` now.',
    'Run printf "a  \nb" now.',
    true,
  ],
  [
    "a quote can drop spaces before a wrap in prose",
    "Ask **first** \nnow.",
    "Ask first now.",
    true,
  ],
  [
    "a quote can drop spaces before a wrap in a prompt",
    "~~~text\nAsk first \nnow.\n~~~",
    "Ask first now.",
    true,
  ],
  [
    "a quote cannot empty a blank line in indented code",
    '    s = """a\n        \n    b"""',
    '    s = """a\n\n    b"""',
    false,
  ],
  [
    "a quote cannot empty a second blank line in indented code",
    "    a\n\n        \n    b",
    "    a\n\n\n    b",
    false,
  ],
  [
    "a quote can keep a blank line's spaces in prose",
    "**Ask**.\n  \nThen go.",
    "Ask.\n  \nThen go.",
    true,
  ],
  [
    "a quote can empty a blank line in prose",
    "    a\n\n**Ask**.\n  \nThen go.",
    "Ask.\n\nThen go.",
    true,
  ],
  [
    "a quote cannot drop backticks in a tag",
    'See <a href="java`script:alert(1)`">x</a>.',
    'href="javascript:alert(1)"',
    false,
  ],
  [
    "a backtick in a tag does not open code",
    'See <a title="`">x</a> `y` z.',
    "y z",
    true,
  ],
  [
    "code can follow text that only looks like a tag",
    "See <a`x`> now.",
    "<ax> now",
    true,
  ],
  [
    "a quote cannot drop asterisks in a tag",
    'See <a title="**b**">x</a>.',
    'title="b"',
    false,
  ],
  [
    "a quote cannot join a wrap in a tag",
    'See <a title="b\nc">x</a>.',
    'title="b c"',
    false,
  ],
  [
    "a quote cannot drop backticks in a link address",
    "See [a](b`c`d).",
    "(bcd)",
    false,
  ],
  [
    "code can sit in brackets that are not a link",
    "See [a][b`c`d].",
    "[bcd]",
    true,
  ],
  [
    "a quote cannot drop asterisks in a URL",
    "See https://a.b/?**c** now.",
    "a.b/?c now",
    false,
  ],
  [
    "a quote cannot drop asterisks in a short URL",
    "See www.a.b/x?**c** now.",
    "a.b/x?c now",
    false,
  ],
  [
    "a quote cannot drop backticks in a link definition",
    "[a]: b`c`d",
    "bcd",
    false,
  ],
  [
    "bold cannot close inside a tag",
    'A **b <a title="**">c</a>',
    "A b <a",
    false,
  ],
  [
    "text before a tag is still prose",
    'Ask **first**\nthen `stop` <a title="b">c</a>.',
    "Ask first then stop <a",
    true,
  ],
  [
    "text around a simple link is prose",
    "Ask [**me**](./a.md)\nthen **stop**.",
    "Ask [me](./a.md) then stop.",
    true,
  ],
  [
    "text around a simple tag is prose",
    "Ask <b>me</b>\nthen **stop**.",
    "Ask <b>me</b> then stop.",
    true,
  ],
  [
    "text around a simple label is prose",
    "Ask [me][a]\nthen **stop**.",
    "Ask [me][a] then stop.",
    true,
  ],
  [
    "text around a simple URL is prose",
    "Ask https://a.b/c\nthen **stop**.",
    "Ask https://a.b/c then stop.",
    true,
  ],
  [
    "a tag inside code does not make text literal",
    "Run `x <a b`\nthen **stop**.",
    "Run x <a b then stop.",
    true,
  ],
  [
    "code cannot span two cells",
    "| a | b |\n| - | - |\n| x` | `y |",
    "x | y",
    false,
  ],
  [
    "bold cannot span two cells",
    "| a | b |\n| - | - |\n| q **x | y** |",
    "q x",
    false,
  ],
  [
    "a stray backtick does not reach the next cell",
    "| a | b |\n| - | - |\n| ` | `b` **x** `c |",
    "b x",
    true,
  ],
  [
    "code in a cell can lose its markers",
    "| a | b |\n| - | - |\n| `x` | **y** |",
    "| x | y |",
    true,
  ],
  [
    "code with a pipe outside a table can lose its markers",
    "Run `a | b` **now**.",
    "Run a | b now.",
    true,
  ],
  [
    "a bracket does not end a URL",
    "See https://a.b/]`c` now.",
    "a.b/]c now",
    false,
  ],
  [
    "a URL in parentheses is simple",
    "See **this** (https://a.b/c), then `stop`.",
    "a.b/c), then stop.",
    true,
  ],
  [
    "code cannot start in a heading and end below it",
    "# Run `echo\nwhoami`",
    "Run echo\nwhoami",
    false,
  ],
  [
    "a heading in a list item ends at its line",
    "- # Run `echo\n  whoami`",
    "Run echo\n  whoami",
    false,
  ],
  [
    "an underlined heading ends at its underline",
    "Run `echo\n===\nwhoami`",
    "Run echo\n===\nwhoami",
    false,
  ],
  [
    "a short underline ends a heading",
    "Run `echo\n--\nwhoami`",
    "Run echo\n--\nwhoami",
    false,
  ],
  [
    "a quote cannot join a heading to its text",
    "# Ask **first**\nThen go.",
    "Ask first Then go.",
    false,
  ],
  [
    "a quote can span a heading and its text",
    "# Ask **first**\nThen go.",
    "Ask first\nThen go.",
    true,
  ],
  ["a quote cannot join two list items", "- **a**\n- b", "a - b", false],
  [
    "a quote cannot join two table rows",
    "a | **b**\n- | -\nc | d\ne | f",
    "c | d e | f",
    false,
  ],
  [
    "code cannot span two table rows",
    "a | b\n- | -\nc | `d\ne` | f",
    "d\ne |",
    false,
  ],
  ["a table header is its own row", "x `y\na` | b\n- | -", "y\na |", false],
  [
    "a quote cannot join a hard break",
    "echo safe  \nexit 1",
    "echo safe exit 1",
    false,
  ],
  [
    "a quote cannot join a backslash break",
    "echo **safe**\\\nexit 1",
    "echo safe\\ exit 1",
    false,
  ],
  [
    "a quote can keep a hard break without its spaces",
    "echo safe  \nexit 1",
    "echo safe\nexit 1",
    true,
  ],
  [
    "code can hold a line that only looks like a list item",
    "a `x\n2. y` b `c` d",
    "b c d",
    true,
  ],
  [
    "code can open on an indented line",
    "a\n     `x\nb` c `d` e",
    "c d e",
    true,
  ],
  [
    "a tag can run past a line that looks like a list item",
    'a <b title="\n2. `x`">c</b>',
    "2. x",
    false,
  ],
  [
    "text is clear again after a blank line",
    "a `x\n2. y` b\n\nAsk **first**.",
    "Ask first.",
    true,
  ],
  [
    "a stray backtick can close code after an apparent list item",
    "a `x\n2. y` b `c",
    "b c",
    false,
  ],
  [
    "an indented line's backtick can close code below it",
    "a\n     `x\nb` c `d",
    "c d",
    false,
  ],
  [
    "prose after a table can be unwrapped",
    "a | b\n--- | ---\n\nAsk **first**\nnow.",
    "Ask first now.",
    true,
  ],
  [
    "an empty starred item does not hold later text",
    "  * \n\n    X=`date`",
    "X=date",
    false,
  ],
  ["a line continuing a block quote is exact", "> a\n**b** c", "b c", false],
  [
    "commands in a list item's fence stay on their lines",
    "- ~~~sh\n  echo hello\n  exit 1\n  ~~~",
    "echo hello exit 1",
    false,
  ],
  [
    "text after an unfinished prompt is prose",
    "- ~~~text\n  a\necho hello\nexit 1",
    "echo hello exit 1",
    true,
  ],
  [
    "text after an unfinished prompt can lose its trailing spaces",
    "- ~~~text\n  a\nb  \nc",
    "b\nc",
    true,
  ],
  [
    "bold cannot end inside link text",
    "Run **[`--no-auth`**](docs)",
    "Run [--no-auth](docs)",
    false,
  ],
  [
    "bold cannot start inside link text",
    "Run [**a](docs) b**.",
    "Run [a](docs) b.",
    false,
  ],
  [
    "bold cannot cross an escaped bracket in link text",
    "Run **[a \\] b** c](docs).",
    "Run [a \\] b c](docs).",
    false,
  ],
  [
    "bold cannot cross other emphasis",
    "Run *a **b* c**.",
    "Run *a b* c.",
    false,
  ],
  [
    "bold cannot cross underscore emphasis",
    "Run _a **b_ c**.",
    "Run _a b_ c.",
    false,
  ],
  [
    "bold can hold a whole link",
    "Ask **[me](a.md) or [us][b]** now.",
    "Ask [me](a.md) or [us][b] now.",
    true,
  ],
  [
    "bold can hold a name with underscores",
    "Set **a_b** now.",
    "Set a_b now.",
    true,
  ],
  [
    "bold can follow asterisks that a link splits",
    "**[a**](b) (**c**)",
    "](b) (c)",
    true,
  ],
  [
    "a longer run of asterisks does not make bold",
    "***a,**,** z",
    "a,, z",
    false,
  ],
  [
    "a quote cannot start halfway through bold",
    "Ask **me** now.",
    "*me now.",
    false,
  ],
  [
    "a later number below text does not start a list",
    "a\n10. b\n\n    X=`date`",
    "X=date",
    false,
  ],
  [
    "a far-indented item below text does not start a list",
    "a\n     - b\n\n       X=`date`",
    "X=date",
    false,
  ],
  [
    "leaving a list item resets indentation",
    "  - a\n ---\n    X=`date`",
    "X=date",
    false,
  ],
  [
    "a fence closes relative to its real container",
    "  - a\n\n ~~~\n b\n    ~~~\nX=`date`",
    "X=date",
    false,
  ],
  [
    "a numbered list after a blank line holds later text",
    "10. a\n\n    X=`date`",
    "X=date",
    true,
  ],
  [
    "a first item below text holds later text",
    "a\n1. b\n\n    X=`date`",
    "X=date",
    true,
  ],
  ["a label before an address is not simple", "See ][t](b`c`d).", "bcd", false],
  [
    "a tag can hide the end of a label",
    "See [t][<https://a.b/]c`d`>.",
    "cd",
    false,
  ],
  [
    "a line with a pipe above dashes may be a table",
    "a |\n--\nc\nd | **e**",
    "c d",
    false,
  ],
  ["a rule with colons starts a table", "a\n:-\nc\n**d** e", "c d e", false],
  [
    "an indented line may end a table",
    "a |\n--\nc\n     X=`date`",
    "X=date",
    false,
  ],
  [
    "a fence can follow text that looks like a tag",
    "</a> b\n~~~\n\nX=`date`",
    "X=date",
    false,
  ],
  [
    "a fence can follow a rule that looks like front matter",
    "---\n~~~\n---\nX=`date`",
    "X=date",
    false,
  ],
  [
    "an empty item holds the fence below it",
    "1.   \n   ~~~\n~~~~\nX=`date`",
    "X=date",
    false,
  ],
  [
    "a coded item holds the fence below it",
    "-     a\n  ~~~\n~~~~\nX=`date`",
    "X=date",
    false,
  ],
  [
    "a quoted item holds the fence below it",
    "- > a\n  ~~~\n~~~~\nX=`date`",
    "X=date",
    false,
  ],
  [
    "a rule in an item is not text",
    "- a\n\n10. ---\n        X=`date`",
    "X=date",
    false,
  ],
  [
    "bold beside a split run of asterisks is exact",
    "*a, **b*, **c** d",
    "c d",
    false,
  ],
  ["an escaped asterisk is not part of bold", "\\**a** b", "a b", false],
  ["a spaced asterisk does not affect bold", "2 * 3 **a** b", "a b", true],
  ["bold can only start before its text", "a.** b** c", "b c", false],
  [
    "a glob at the start is not bold",
    "Skip **/temp and b** now.",
    "/temp and b now",
    false,
  ],
  [
    "a glob at the end is not bold",
    "Skip (**a and b/** now.",
    "a and b/ now",
    false,
  ],
  ["bold can start after code", "**a `x`**b** c", "xb c", true],
  [
    "bold can hold bold",
    "Ask **me **or** us** now.",
    "Ask me or us now.",
    true,
  ],
  [
    "bold cannot cross a link that holds an address",
    "**[a][<ab:]>b** c](d)",
    "[a][<ab:]>b c](d)",
    false,
  ],
  [
    "a fence in a list item closes relative to the item",
    "- ~~~\n  a\n     ~~~\nX=`date`",
    "X=date",
    true,
  ],
  [
    "a bullet below text holds later text",
    "a\n- b\n\n     X=`date`",
    "X=date",
    true,
  ],
  [
    "a raw block can follow text that looks like a tag",
    "</a> b\n<pre>\n\nX=`date`",
    "X=date",
    false,
  ],
  [
    "a bare marker holds the fence below it",
    "1.\n   ~~~\n~~~~\nX=`date`",
    "X=date",
    false,
  ],
  [
    "an item with a rule holds the fence below it",
    "- a\n\n- ***\n  ~~~\n~~~~\nX=`date`",
    "X=date",
    false,
  ],
  [
    "a fence below a continued item belongs to it",
    "10. a\nb\n    ~~~\n ~~~\nX=`date`",
    "X=date",
    false,
  ],
  ["pipes alone do not make a table", "a |\n|\nc\n**d** e", "c d e", true],
  [
    "a numbered list after a paragraph holds later text",
    "a\n\n10. b\n\n    X=`date`",
    "X=date",
    true,
  ],
  [
    "a paragraph after a list resets the container",
    "- a\n\nb\n\n~~~\nc\n~~~\nX=`date`",
    "X=date",
    true,
  ],
  [
    "a fence directly below a list resets the container",
    "- a\n~~~\nc\n~~~\nX=`date`",
    "X=date",
    true,
  ],
  [
    "code below a rule in an item is exact",
    "10. ---\n        - X=`date`",
    "X=date",
    false,
  ],
  [
    "bold closes before a later strikethrough",
    "Run **a ~~b** c~~.",
    "a ~~b c~~",
    true,
  ],
  [
    "a comment after a list resets the container",
    "- a\n\n<!--\nc\n-->\nX=`date`",
    "X=date",
    true,
  ],
  [
    "code below a wide list item is exact",
    "100. result\n\n    echo safe\n    exit 1",
    "echo safe exit 1",
    false,
  ],
  [
    "text in a wide list item can be unwrapped",
    "100. a\n\n     **b**\n     c",
    "b c",
    true,
  ],
  [
    "a ten-digit number does not start a list",
    "1234567890. a\n\n            X=`date`",
    "X=date",
    false,
  ],
  [
    "a ten-digit number can continue a paragraph",
    "a `b\n1234567890. c` **d** e",
    "d e",
    true,
  ],
  [
    "a nine-digit number starts a list",
    "123456789. a\n\n           X=`date`",
    "X=date",
    true,
  ],
  [
    "a quote can keep the break after a block's final backslash",
    "Ask **first**\\\n- Stop.",
    "Ask first\\\n- Stop.",
    true,
  ],
  [
    "a quote can keep a blank line after a final backslash",
    "Ask **first**\\\n\nStop.",
    "Ask first\\\n\nStop.",
    true,
  ],
  [
    "a quote can keep spaces at the end of a paragraph",
    "Ask **first**  \n\nStop.",
    "Ask first  \n\nStop.",
    true,
  ],
  [
    "a quote can drop spaces at the end of a paragraph",
    "Ask **first**  \n\nStop.",
    "Ask first\n\nStop.",
    true,
  ],
  [
    "a link inside an apparent tag is not simple",
    "See <ab[t](->b`c`d).",
    "bcd",
    false,
  ],
  ["code can follow an escaped tag", "See \\<ab> then `c`.", "then c.", true],
  [
    "bold cannot cross struck text that ends in a label",
    "~~**[a~~][e]** b",
    "a~~][e] b",
    false,
  ],
  [
    "a quote cannot make one command from two",
    "Never run `rm` on `-rf /` now",
    "`rm on -rf /`",
    false,
  ],
  [
    "a quote cannot make one bold phrase from two",
    "**Do** not **stop**.",
    "**Do not stop**",
    false,
  ],
  [
    "a quote cannot keep only the end of bold",
    "Say **yes** now",
    "Say yes** now",
    false,
  ],
  [
    "a quote cannot keep only the start of code",
    "Run `npm test` now.",
    "Run `npm test now.",
    false,
  ],
  [
    "a quote can keep one pair and drop another",
    "Run `a` or `b` **now**.",
    "Run `a` or b now.",
    true,
  ],
  [
    "a quote can end inside a pair it keeps",
    "Ask **first** or `wait here`.",
    "Ask first or `wait",
    true,
  ],
  [
    "a quote can keep an inner pair only",
    "Ask **me `now`** or stop.",
    "Ask me `now` or stop.",
    true,
  ],
  [
    "a line separator does not end a fence line",
    "~~~sh\u2028\necho safe\nexit 1\n~~~",
    "echo safe exit 1",
    false,
  ],
  [
    "a no-break space does not indent a fence",
    "\u00a0~~~\nfoo\n~~~\nX=`date`\nrm b\n~~~",
    "X=date rm b",
    false,
  ],
  [
    "a no-break space stops a fence from closing",
    "```sh\n```\u00a0\nX=`date`\n```",
    "X=date",
    false,
  ],
  [
    "a no-break space does not fill a blank line",
    "<div>\n\u00a0\nX=`date`\n</div>",
    "X=date",
    false,
  ],
  [
    "a no-break space does not follow a list marker",
    "-\u00a0a\n\n    X=`date`",
    "X=date",
    false,
  ],
  [
    "a quote cannot drop a no-break space at a wrap",
    "Ask **first**\u00a0\nnow.",
    "Ask first now.",
    false,
  ],
  [
    "a line separator is not a space beside bold",
    "x\u2028**!a**",
    "x\u2028!a",
    false,
  ],
  [
    "an emoji counts as a symbol beside bold",
    "**outer **inner 🔥**a text** z",
    "outer **inner 🔥**a text z",
    false,
  ],
  [
    "bold can start after an emoji",
    "**outer **inner 🔥**a text** z",
    "inner 🔥a text z",
    true,
  ],
  ["a letter outside the basic plane counts as one", "𝐚**🔥b**", "𝐚🔥b", false],
  ["asterisks beside such a digit are literal", "x **𝟑**𝟐", "x 𝟑𝟐", false],
  ["bold can hold an emoji", "Ask **🔥 now** then.", "Ask 🔥 now then.", true],
  [
    "bold cannot cross a link after an escaped bracket",
    "[**a \\[b](url) c**",
    "[a \\[b](url) c",
    false,
  ],
  [
    "bold cannot cross emphasis after an escaped bracket",
    "_a **\\[b](c_) d**",
    "_a \\[b](c_) d",
    false,
  ],
  ["a definition's label is literal", "[**x**]: /deny", "[x]: /deny", false],
  [
    "code in a definition's label is literal",
    "[`a`]: /url",
    "[a]: /url",
    false,
  ],
  [
    "a link's text is literal when it is also its label",
    "See [**x**].\n\n[**x**]: /a",
    "See [x].",
    false,
  ],
  [
    "text before such a link is still prose",
    "**See** [**x**][].\n\n[**x**]: /a",
    "See [**x**][].",
    true,
  ],
  [
    "a link's text can lose its markers beside a label",
    "See [**x**][a].\n\n[a]: /a",
    "See [x][a].",
    true,
  ],
  [
    "a footnote starts its own block",
    "para\n\n[^1]\n\n[^1]: note **b**",
    "note b",
    false,
  ],
  [
    "bold can follow a link with a title",
    'See [a](b.md "t") and **stop**.',
    'See [a](b.md "t") and stop.',
    true,
  ],
  [
    "bold can hold a URL",
    "Visit **https://a.b/c** now.",
    "Visit https://a.b/c now.",
    true,
  ],
  [
    "an image is literal",
    "See ![**a**](b.png) now.",
    "See ![a](b.png) now.",
    false,
  ],
  [
    "a rule that could be a list item leaves the source exact",
    "a | b\n- | -\n\n    cd a\n    rm b",
    "cd a rm b",
    false,
  ],
  [
    "an unclear rule can sit in a list item",
    "- a | b\n  - | -\n\n      X=`date`",
    "X=date",
    false,
  ],
  [
    "a later number below text does not open a fence",
    "a\n2. ```sh\n   ```\nX=`date`",
    "X=date",
    false,
  ],
  [
    "a later number below text does not open HTML",
    "a\n2. <!--\n   --> <!--\nX=`date`\n-->",
    "X=date",
    false,
  ],
  [
    "a hard break in a prompt stays",
    "```text\n\\\\`a` echo safe  \nexit 1 `b`\n```",
    "echo safe exit 1",
    false,
  ],
  [
    "a prompt's list items stay on their lines",
    "```text\n- a\n- b\n```",
    "- a - b",
    false,
  ],
  [
    "a prompt's heading stays on its line",
    "```text\n# note\nrm x\n```",
    "# note rm x",
    false,
  ],
  [
    "a later line of a nested prompt can be unwrapped",
    "- ```text\n  a\n\n  - Plan it\n    first,\n    then go.\n  ```",
    "Plan it first, then go.",
    true,
  ],
  [
    "HTML after a rule can look like front matter",
    "---\n<div>\n---\nX=`date`\n</div>",
    "X=date",
    false,
  ],
  [
    "a fence opened in front matter can hold the text",
    "---\n~~~\n---\n~~~\nX=`date`",
    "X=date",
    false,
  ],
  [
    "a quote can use text after front matter",
    "---\na: 1\n---\n\nAsk **first**\nnow.",
    "Ask first now.",
    true,
  ],
  [
    "front matter can follow a byte order mark",
    "\ufeff---\na: X=`date`\n---",
    "a: X=date",
    false,
  ],
  [
    "text can follow a byte order mark",
    "\ufeffAsk **first**\nnow.",
    "Ask first now.",
    true,
  ],
  [
    "prose can follow a comment in HTML",
    "<div>\n<!-- note -->\n</div>\n\nAsk **first**.",
    "Ask first.",
    true,
  ],
  [
    "prose can follow HTML below a list",
    "- a\n<div>\n</div>\n\nAsk **first**.",
    "Ask first.",
    true,
  ],
  [
    "a paragraph can start with a tag",
    "<b>Note:</b> ask\n**first**.",
    "<b>Note:</b> ask first.",
    true,
  ],
  [
    "a tab can follow a list marker",
    "-\tAsk **first**\n\tnow.",
    "Ask first now.",
    true,
  ],
  [
    "a task's text can be unwrapped",
    "- [ ] Each can be **checked**\n      without the other.",
    "Each can be checked without the other.",
    true,
  ],
  [
    "a task's deeper lines keep their indentation",
    "- [ ] a:\n        b",
    "a: b",
    false,
  ],
  [
    "prose can follow a deeper fence in a list",
    "- Run:\n    ```sh\n    x\n    ```\n\nThen **stop**.",
    "Then stop.",
    true,
  ],
  [
    "a wrapped line can start with an issue number",
    "See issue\n#375 for details.",
    "See issue #375 for details.",
    true,
  ],
  [
    "a table elsewhere does not affect a pipe in code",
    "Run `a | b` now.\n\nA | B\n--- | ---\nx | y",
    "Run a | b now.",
    true,
  ],
  [
    "bold can follow italics",
    "Use *only* the **approved** version.",
    "the approved version.",
    true,
  ],
  [
    "underscores that make bold stay",
    "Use __init__ now.",
    "Use init now.",
    false,
  ],
  [
    "code that holds backticks keeps its markers",
    "Run `` `whoami` `` now.",
    "Run `whoami` now.",
    false,
  ],
  [
    "padding inside code goes with its markers",
    "Run ` a ` now.",
    "Run a now.",
    true,
  ],
  [
    "a quote cannot add a blank line at its start",
    "\nAsk **first**",
    "\n\nAsk first",
    false,
  ],
  [
    "a quote cannot add trailing spaces",
    "```sh\necho a\n```",
    "echo a   \n\n",
    false,
  ],
  [
    "a quote cannot add a trailing no-break space",
    "Ask **first**.",
    "Ask first.\u00a0",
    false,
  ],
  [
    "a quote cannot add a second line break at the end",
    "Ask **first**.",
    "Ask first.\n\n",
    false,
  ],
  [
    "a list directly below indented code is misread",
    "    `\n1000. ```\n    Y=**bold**",
    "Y=bold",
    false,
  ],
  [
    "text directly below indented code is prose",
    "    a\nAsk **first**.",
    "Ask first.",
    true,
  ],
  [
    "text after indented code and a blank line is prose",
    "    a\n\nAsk **first**.",
    "Ask first.",
    true,
  ],
  [
    "text after a URL that holds a backtick is exact",
    "See https://a.b/` **first** `c.",
    "/` first",
    false,
  ],
  [
    "text before such a URL is prose",
    "Ask **first**, then see https://a.b/`.",
    "Ask first, then",
    true,
  ],
  [
    "a paragraph after such a URL is prose",
    "See https://a.b/`.\n\nAsk **first**.",
    "Ask first.",
    true,
  ],
  ["bold that starts at a tilde is exact", "w a***~~b** z", "b z", false],
  ["bold that ends at a tilde is exact", "w **a~~** z", "a~~ z", false],
  ["a letter before more asterisks keeps them", "w a***b** z", "a*b z", false],
  [
    "bold beside a longer run of asterisks is exact",
    "w ***a** b* **c** z",
    "w ***a** b* c z",
    false,
  ],
  [
    "code beside a longer run of asterisks is prose",
    "w ***a*** `b` z",
    "w ***a*** b z",
    true,
  ],
  ["bold after such a paragraph is prose", "w ***a***\n\n**b** z", "b z", true],
  [
    "bold after such a heading is prose",
    "w ***a***\n---\n\n**b** z",
    "b z",
    true,
  ],
  [
    "unclear bold in an underlined heading is exact",
    "w ***a** b* **c** z\n---",
    "w ***a** b* c z",
    false,
  ],
  [
    "an unclear URL in an underlined heading is exact",
    "See https://a.b/` **first** `c.\n---",
    "See https://a.b/` first `c.",
    false,
  ],
  [
    "an empty list inside an item is misread",
    "a\n- - \n        cd a\n   rm b",
    "cd a rm b",
    false,
  ],
  [
    "a spaced rule does not affect later text",
    "a\n\n- - -\n\n* * *\n\n**b** z",
    "b z",
    true,
  ],
  [
    "a list after indented code can be misread",
    "    a\n\n10. ```\n   cd a\nrm b",
    "cd a rm b",
    false,
  ],
  [
    "an empty item after indented code can be misread",
    "    a\n\n-\n      cd a\n  rm b",
    "cd a rm b",
    false,
  ],
  [
    "a first item after indented code is prose",
    "    a\n\n1. **b** z",
    "b z",
    true,
  ],
  [
    "an item after code in its list is prose",
    "1. a\n\n       c\n\n2. **b** z",
    "b z",
    true,
  ],
  [
    "a numbered list inside an item can be misread",
    "a\n- 2. ```\n  cd a\n  rm b",
    "cd a rm b",
    false,
  ],
  ["a rule inside an item is not a list", "- ---\n\n**b** z", "b z", true],
  [
    "a list at the end of a source can be misread",
    "**a** z\n\n    c\n\n2. ",
    "a z",
    true,
  ],
  [
    "bold is exact where asterisks were split",
    "w **a<b>b*<b>**](d)** z",
    "](d) z",
    false,
  ],
  [
    "a tag that continues a block quote can be misread",
    "> a ` b\n</p>\n**c** z ` d",
    "c z",
    false,
  ],
  [
    "a tag after a block quote and a blank line is clear",
    "> a\n\n<b>x</b> **c** z",
    "c z",
    true,
  ],
  [
    "a wrap inside emphasis joins",
    "Do *this\nnow*, **then** stop.",
    "Do *this now*, then stop.",
    true,
  ],
  [
    "bold inside emphasis is prose",
    "Do *this **now** or* later.",
    "Do *this now or* later.",
    true,
  ],
  [
    "a wrap inside struck text joins",
    "Do ~~this\n**now** too~~ later.",
    "Do ~~this now too~~ later.",
    true,
  ],
  [
    "a wrap inside a link's text joins",
    "See [the\nguide](a.md) now.",
    "See [the guide](a.md) now.",
    true,
  ],
  [
    "an underlined heading is prose",
    "  Ask **the\n  user** first\n===",
    "Ask the user first",
    true,
  ],
  ["bold in a table's first row is prose", "| **a** b |\n| --- |", "a b", true],
  [
    "unclear bold in a heading is exact",
    "# w ***a** b* **c** z",
    "w ***a** b* c z",
    false,
  ],
  [
    "unclear bold in a cell is exact",
    "| x |\n| --- |\n| w ***a** b* **c** z |",
    "w ***a** b* c z",
    false,
  ],
  [
    "unclear bold affects one paragraph",
    "w ***a***\n\n**b** z\n\n***c***",
    "b z",
    true,
  ],
  ["bold before a tilde is exact", "w **a**~ z", "w a~ z", false],
  [
    "bold is exact after an asterisk that closes emphasis",
    "w **a *b*** c **d** z",
    "c d z",
    false,
  ],
  [
    "a front matter link cannot split a pair",
    "---\n[d]: /u\n---\n\nw **a [b** c][d] e** z",
    "w a [b** c][d] e** z",
    false,
  ],
  [
    "a front matter link cannot change a pair",
    "---\n[d]: /u\n---\n\nw **a [b** **c][d] e** z",
    "w a [b** **c][d] e z",
    false,
  ],
  [
    "a URL that ends bold cannot split a pair",
    "w **a https://a.b/` b** c",
    "w a https://a.b/` b** c",
    false,
  ],
  [
    "a URL with a closing bracket is exact",
    "See www.a.b/]c **d** now.",
    "c d now.",
    false,
  ],
  [
    "a URL with an asterisk is exact",
    "See www.a.b/*d **e** now.",
    "d e now.",
    false,
  ],
  [
    "a URL with a tilde is exact",
    "See www.a.b/~d **e** now.",
    "d e now.",
    false,
  ],
  [
    "a URL with a backslash is exact",
    "See www.a.b/\\d **e** now.",
    "d e now.",
    false,
  ],
  [
    "text is exact from the first unclear URL",
    "See www.a.b/` **c** and www.a.b/`.",
    "c and",
    false,
  ],
  [
    "a link that is its own label keeps its markers",
    "See [**x**][] now.\n\n[**x**]: /u",
    "See [x][] now.",
    false,
  ],
  [
    "a fence after a prompt is exact",
    "```text\na\n```\n\n```\ncd a\nrm b\n```",
    "cd a rm b",
    false,
  ],
  [
    "a fence before a prompt is exact",
    "```sh\ncd a\nrm b\n```\n\n```text\nc\n```",
    "cd a rm b",
    false,
  ],
  [
    "a text fence with more information is exact",
    "```text x\ncd a\nrm b\n```",
    "cd a rm b",
    false,
  ],
  ["a wrap inside a block quote is exact", "> a\n> b", "> a > b", false],
  ["a lazy line of a block quote is exact", "> a\nb", "> a b", false],
  [
    "blank lines inside a block quote are exact",
    "> a\n>  \n> b",
    "> a\n>\n> b",
    false,
  ],
  ["a tag below a block quote is exact", "> a\n<b>**c** z", "c z", false],
  ["code of spaces keeps them all", "Use `  ` now.", "Use  now.", false],
  ["only a space replaces a wrap", "Ask\nfirst.", "Askxfirst.", false],
  ["a quote can start at a wrap", "Ask\nfirst.", " first.", true],
  [
    "a quote can end at a wrap's spaces",
    "Ask **the** user  \nfirst.",
    "Ask the user  ",
    true,
  ],
  [
    "a quote cannot add a final line break inside a line",
    "Ask first.",
    "Ask\n",
    false,
  ],
  [
    "spaces after a heading can be left out",
    "# Ask **first**  \n\nNow",
    "Ask first\n\nNow",
    true,
  ],
  ["a rule as an item's text is clear", "- * * *\n\n**b** z", "b z", true],
  ["a wrap directly above a vertical tab joins", "\v **a**\nb", "a b", true],
  [
    "a wrap in an underlined heading joins",
    "Ask the\nuser first\n===",
    "Ask the user first",
    true,
  ],
  ["bold can start at a vertical tab", "w **\va** z", "w \va z", true],
  [
    "bold can start at a paragraph separator",
    "w **\u2029a** z",
    "w \u2029a z",
    true,
  ],
  [
    "bold can start at a byte order mark",
    "w **\ufeffa** z",
    "w \ufeffa z",
    true,
  ],
  ["code keeps a lone leading space", "Use ` abc` now.", "Use ab now.", false],
  ["code keeps a lone trailing space", "Use `abc ` now.", "Use bc now.", false],
  [
    "a tag below an empty quoted item is exact",
    "> - \n<b>\ncd a\nrm b",
    "cd a rm b",
    false,
  ],
  [
    "bold before a split run of asterisks is exact",
    "w **b** *d** z",
    "w b *d** z",
    false,
  ],
  [
    "a URL with an opening bracket is exact",
    "See www.a.b/[c **d** now.",
    "c d now.",
    false,
  ],
  [
    "a fence after a tag that continues a block quote is exact",
    "> a\n<b>\n<b>\n```\n\ncd a\nrm b",
    "cd a rm b",
    false,
  ],
] as const)
  test(`Markdown structure: ${name}`, () => {
    assert.equal(quotesMarkdown(source, quote), expected);
  });

test("a stray backtick does not turn later paragraphs into code", () => {
  assert.ok(quotesMarkdown("A stray ` mark.\n\n**Stop** `now`.", "Stop now."));
});

test("a quoted replacement character cannot match malformed bytes", () => {
  const malformed = Buffer.concat([
    Buffer.from("Ready "),
    Buffer.from([0xff]),
    Buffer.from("\nnow."),
  ]);
  assert.equal(quotesMarkdown(malformed, "Ready \ufffd now."), false);
  assert.equal(quotesMarkdown(malformed, "\ufffd"), false);
});

test("a source with bare carriage returns needs an exact quote", () => {
  const source = "# Run **--no-auth\rnow**";
  assert.equal(quotesMarkdown(source, "Run --no-auth\rnow"), false);
  assert.ok(quotesMarkdown(source, "**--no-auth\rnow**"));
  assert.equal(quotesMarkdown("Ask **first**\rnow.", "Ask first"), false);
  assert.ok(quotesMarkdown("Ask **first**\r\nnow.", "Ask first now."));
});

test("a source that would take too long to read needs an exact quote", () => {
  const start = performance.now();
  for (const filler of [
    "- ".repeat(30_000) + "x",
    "> ".repeat(30_000) + "x",
    (">".repeat(300) + "\n\n").repeat(800),
    ("www.".repeat(498) + ",".repeat(1_994) + "(\n\n").repeat(49),
    "]_".repeat(50_000),
    "*_a".repeat(50_000),
    "\\``".repeat(50_000),
    ">>\n\n".repeat(9_000),
    "- a\n  - b\n".repeat(9_000),
    "[^a]: b\n\nc\n\n".repeat(4_900),
    "x\n===\n\n".repeat(6_600),
    "1. a\n\nb\n\n".repeat(3_300),
    (">".repeat(15) + "\n\n").repeat(1_600),
    "\u00e91.\n".repeat(19_000),
  ])
    assert.equal(
      quotesMarkdown(filler + "\n\nAsk **first**.", "Ask first."),
      false,
      JSON.stringify(filler.slice(0, 20)),
    );
  assert.ok(performance.now() - start < 5_000);
  const spaces = " ".repeat(200_000) + "x\n\n";
  assert.ok(quotesMarkdown(spaces + "Ask **first**.", "Ask first."));
  const nested = "- ".repeat(19) + "Ask **first**.";
  assert.ok(quotesMarkdown(nested, "Ask first."));
  assert.equal(quotesMarkdown("- " + nested, "Ask first."), false);
  assert.ok(quotesMarkdown("- " + nested, "Ask **first**."));
  const quoted = ">".repeat(19) + "a\n\nAsk **first**.";
  assert.ok(quotesMarkdown(quoted, "Ask first."));
  assert.equal(quotesMarkdown(">" + quoted, "Ask first."), false);
  const costly = "*".repeat(5_600);
  assert.ok(
    quotesMarkdown(costly.slice(200) + "\n\nAsk **first**.", "Ask first."),
  );
  assert.equal(
    quotesMarkdown(costly + "\n\nAsk **first**.", "Ask first."),
    false,
  );
});

test("a very long source needs an exact quote", () => {
  const long = "Ask **first**\nnow.";
  for (const [filler, count] of [
    ["word ".repeat(20) + "\n\n", 2_400],
    ["a\n\n", 9_990],
  ] as const) {
    const near = filler.repeat(count) + "\n" + long;
    assert.ok(quotesMarkdown(near, "Ask first now."));
    const over = filler.repeat(count * 1.05) + "\n" + long;
    assert.equal(quotesMarkdown(over, "Ask first now."), false);
    assert.ok(quotesMarkdown(over, long));
  }
});

test("the searches of one source share a limit", () => {
  const start = "a".repeat(1_900);
  const source = `${start} **b**\nc`;
  assert.ok(quotesMarkdown(source, `${start} b c`));
  const matches = markdownQuotes(
    ("a".repeat(3_900) + "\n\n").repeat(40) + "Ask **first**.",
  );
  assert.ok(matches("Ask first."));
  assert.equal(matches(`${start} b c`), false);
  assert.equal(matches("Ask first."), false);
  assert.ok(matches("Ask **first**."));
});

test("skipping spaces counts toward the search limit", () => {
  const start = "a".repeat(200);
  const source = (spaces: number) =>
    `${start}${" ".repeat(spaces)}\nb\n\n${start}\nx`;
  assert.ok(quotesMarkdown(source(600), `${start} x`));
  assert.equal(quotesMarkdown(source(60_000), `${start} x`), false);
});

test("only a caller that allows prompts can unwrap a text fence", () => {
  const source = "```text\ncd a\nrm **b**\n```";
  assert.ok(markdownQuotes(source, { prompts: true })("cd a rm **b**"));
  assert.equal(markdownQuotes(source)("cd a rm **b**"), false);
});

test("a quote needs text that UTF-8 can hold", () => {
  assert.equal(quotesMarkdown("hello", ""), false);
  assert.equal(quotesMarkdown("a \n b", " \n "), false);
  assert.equal(quotesMarkdown(Buffer.from("a\ufffdb"), "a\ud800b"), false);
  assert.ok(quotesMarkdown(Buffer.from("a\ufffdb"), "a\ufffdb"));
});

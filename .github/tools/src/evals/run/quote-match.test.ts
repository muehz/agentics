import assert from "node:assert/strict";
import { test } from "node:test";
import { quotesMarkdown } from "./quote-match.ts";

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
  ["now once.", true],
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
    "an indented prompt fence leaves the rest exact",
    "Run:\n\n    ```text\n\necho hello\nexit 1",
    "echo hello exit 1",
    false,
  ],
  [
    "a prompt closed by its list item's end leaves the rest exact",
    "- ```text\n  a\necho hello\nexit 1",
    "echo hello exit 1",
    false,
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
    "a quote cannot drop backticks after a tag's stray one",
    'See <a title="`">x</a> `y` z.',
    "y z",
    false,
  ],
  [
    "a quote cannot drop backticks in a tag without spaces",
    "See <a`x`> now.",
    "<ax> now",
    false,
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
    "a quote cannot drop backticks in a link label",
    "See [a][b`c`d].",
    "[bcd]",
    false,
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
    "a stray backtick in a cell keeps later ones",
    "| a | b |\n| - | - |\n| ` | `b` **x** `c |",
    "b x",
    false,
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
    "a line that only looks like a list item can end code",
    "a `x\n2. y` b `c` d",
    "b c d",
    false,
  ],
  ["an indented line can open code", "a\n     `x\nb` c `d` e", "c d e", false],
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
    "a | b\n- | -\n\nAsk **first**\nnow.",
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
    "leaving a list item ends its prompt",
    "- ~~~text\n  a\necho hello\nexit 1",
    "echo hello exit 1",
    false,
  ],
  [
    "text after an unfinished prompt keeps its trailing spaces",
    "- ~~~text\n  a\nb  \nc",
    "b\nc",
    false,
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
    "markers after crossed bold are literal",
    "**[a**](b) (**c**)",
    "](b) (c)",
    false,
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
  ["a one-column table has rows", "a |\n--\nc\nd | **e**", "c d", false],
  ["a rule with colons starts a table", "a\n:-\nc\n**d** e", "c d e", false],
  [
    "an indented line ends a table",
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
  ["bold after other emphasis is exact", "*a, **b*, **c** d", "c d", false],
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
  ["bold cannot cross struck text", "Run **a ~~b** c~~.", "a ~~b c~~", false],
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
  ["an escaped tag is not simple", "See \\<ab> then `c`.", "then c.", false],
  [
    "bold cannot cross struck text that ends in a label",
    "~~**[a~~][e]** b",
    "a~~][e] b",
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
  assert.ok(quotesMarkdown("Ask **first**\r\nnow.", "Ask first now."));
});

test("a line with ten or more nested list markers needs an exact quote", () => {
  const item = "- ".repeat(9) + "Ask **first**.";
  assert.ok(quotesMarkdown(item, "Ask first."));
  assert.equal(quotesMarkdown("- " + item, "Ask first."), false);
  assert.ok(quotesMarkdown("- " + item, "Ask **first**."));
});

test("a long run of list markers is read quickly", () => {
  const start = performance.now();
  assert.equal(quotesMarkdown("- ".repeat(30_000) + "x", "Ask first."), false);
  assert.ok(performance.now() - start < 2_000);
});

const long = "Ask **first**\nnow.";

test("a very long source needs an exact quote", () => {
  const filler = "word\n\n".repeat(40_000);
  assert.ok(quotesMarkdown(filler.slice(0, 60_000) + long, "Ask first now."));
  assert.equal(quotesMarkdown(filler + long, "Ask first now."), false);
  assert.ok(quotesMarkdown(filler + long, long));
});

test("a very long paragraph needs an exact quote", () => {
  const filler = "word ".repeat(1_000);
  assert.ok(quotesMarkdown(filler.slice(0, 2_000) + long, "Ask first now."));
  assert.equal(quotesMarkdown(filler + long, "Ask first now."), false);
  assert.ok(quotesMarkdown(filler + "\n" + long, "word \n" + long));
  const windows = `${filler}\n${long}`.replaceAll("\n", "\r\n");
  assert.ok(quotesMarkdown(windows, "word \n" + long));
  assert.ok(quotesMarkdown(filler + "\n\n" + long, "Ask first now."));
});

test("a search through repetitive text stops at its limit", () => {
  const start = "a".repeat(1_900);
  const source = `${start} **b**\nc`;
  const filler = ("a".repeat(3_900) + "\n\n").repeat(40);
  assert.ok(quotesMarkdown(source, `${start} b c`));
  assert.equal(quotesMarkdown(filler + source, `${start} b c`), false);
});

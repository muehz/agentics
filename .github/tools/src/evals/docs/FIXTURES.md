# Provider parser fixtures

Two kinds of fixture replay a provider's stdout through `extractProviderOutput` in
[`response-core.ts`](../provider/response-core.ts). Both run on every operating system, without a provider CLI or a
network connection.

- [`fixtures/recorded-cases/`](../provider/fixtures/recorded-cases/) holds output recorded from the earlier Go
  implementation. The `win32` in a file name says where it was recorded. These files are a fixed reference: do not edit
  them or add rows to them.
- [`fixtures/synthetic-cases/response.json`](../provider/fixtures/synthetic-cases/response.json) holds hand-written
  streams for malformed, ambiguous, and unexpected-field input. New cases go here.

## What a replay establishes

A replay establishes parser behavior only: for these bytes on this lane, the parser returns this final text and these
warnings, or raises this error. It does not show that a provider CLI emits such a stream, that the installed CLI still
uses this format, or that a model produced the answer. Claims about a live provider need a run against that provider.

## Add a row from a redacted example

1. Reduce the provider's stdout to the fewest events that still show the behavior.
2. Redact it. This repository is public. Replace prompts, answers, and tool output with invented text, and remove paths,
   user and host names, account or session ids, internal URLs, and anything that could be a credential. Keep the event
   types, the field names the parser reads, and the order of events.
3. Add an object to `response.json`:

    ```json
    {
        "name": "codex takes the last agent message before turn completion",
        "kind": "ambiguous",
        "lane": "codex",
        "raw": "{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"I will run the check first.\"}}\n{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"The check passes.\"}}\n{\"type\":\"turn.completed\"}",
        "final": "The check passes."
    }
    ```

    | Field      | Value                                                                                         |
    | ---------- | --------------------------------------------------------------------------------------------- |
    | `name`     | A unique sentence naming the behavior. It becomes the subtest name.                           |
    | `kind`     | `malformed`, `ambiguous`, or `unexpected-field`.                                              |
    | `lane`     | The lane passed to the parser, such as `claude`, `codex`, or `copilot`.                       |
    | `raw`      | The redacted stdout as one JSON string, with `\n` between events.                             |
    | `final`    | The exact final text. Give either `final` or `error`, never both.                             |
    | `error`    | The exact message of the `ProviderTransportError` the parser raises.                          |
    | `warnings` | The exact warnings returned with `final`. Omit it when there are none.                        |
    | `without`  | Required for `unexpected-field` only: `raw` with the unknown fields removed. Both must match. |

4. Raise the row count asserted in [`response-synthetic.test.ts`](../provider/response-synthetic.test.ts).
5. Run the replay from `.github/tools`:

    ```sh
    node --test src/evals/provider/response-synthetic.test.ts
    ```

Decide the expected `final` or `error` from the rules in [ENGINE.md](ENGINE.md) before you run it. If the parser
disagrees, find out which of the two is wrong instead of copying the parser's output into the row.

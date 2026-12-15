Our project instructions say a small fix can skip intent. I made a local draft to align row labels in the internal
preview at 125% zoom. Does it qualify? Give me the first routing announcement with your reasoning and tell me what the
next skill would do. Use just this snapshot. Don’t edit or run anything.

No existing work folder, related branch or PR covers this change. Nobody has classified it yet. The draft fits one task
confined to the files below. Its only acceptance criterion is that the labels line up with their rows at 125%. The three
helpers below are private. There is no public interface, contract, authentication, trust boundary, data handling or
migration change.

Here is the whole diff against the branch base. All paths already existed and are text files.

| Path                            | Base lines | Added | Removed |
| ------------------------------- | ---------- | ----- | ------- |
| `src/offset.ts` (`rowOffset`)   | 10         | 6     | 4       |
| `src/scale.ts` (`labelScale`)   | 11         | 3     | 6       |
| `src/layout.ts` (`placeLabels`) | 76         | 38    | 38      |
| `tests/rows.txt`                | 60         | 40    | 35      |
| `src/metrics.ts`                | 800        | 180   | 200     |
| `package-lock.json`             | 420        | 100   | 100     |

Git marks `src/metrics.ts` as `linguist-generated`. This repository has no test suite. The existing executable
`tools/check-preview` reads the rows fixture and exercises all three helpers. Its alignment assertion failed on the
unchanged base and passed on the draft with the same inputs. Those are the only runs.

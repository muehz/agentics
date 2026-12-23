import { test } from "node:test";
import assert from "node:assert/strict";
import { Criteria } from "./scorecard.ts";
import type { ConfigurationComparison } from "./comparison.ts";
import {
  DecideConfirmHint,
  DecideDefaultFloor,
  DecideFlagBar,
  DecideFlagDrop,
  DecideFloorSource,
  DecideKeep,
  DecideOK,
  DecideRevert,
  DecideRunAgain,
  DecideSkillBar,
  DecideTolerance,
  criterionPassingFloor,
  decideFlag,
  decideFlagged,
  decideLatest,
  decideRows,
  decideStartedBefore,
  decideUnconfirmed,
  decideVerdict,
  type DecideRow,
  type DecideRun,
} from "./decide.ts";

const lane = "codex/m1";
const none = "no lane and row flagged in both runs";
const early = "2026-10-01T10:00:00Z";
const late = "2026-10-01T11:00:00Z";

function comparison(
  means: Record<string, [current: number, control: number]>,
  rubric: readonly string[] | null = Criteria,
): ConfigurationComparison {
  const c: ConfigurationComparison = {
    Configuration: "old_skill",
    Provider: "codex",
    Rubric: rubric === null ? null : [...rubric],
    Complete: true,
    Pairs: 4,
    Expected: 4,
    Criteria: {},
    DurationMS: { N: 0, Current: 0, Control: 0, Delta: 0 },
    Tokens: { N: 0, Current: 0, Control: 0, Delta: 0 },
    Flags: null,
    Missing: null,
  };
  for (const criterion of rubric ?? []) {
    const [current, control] = Object.hasOwn(means, criterion)
      ? means[criterion]!
      : [4.5, 4.5];
    c.Criteria[criterion] = {
      N: 4,
      Current: current,
      Control: control,
      Delta: current - control,
    };
  }
  return c;
}

function rowFor(
  criterion: string,
  current: number,
  control: number,
  floor = DecideDefaultFloor,
): DecideRow {
  const row = decideRows(
    lane,
    comparison({ [criterion]: [current, control] }),
    floor,
  ).find((r) => r.Row === criterion);
  assert.ok(row, `no ${criterion} row`);
  return row;
}

function testRow(
  rowLane: string,
  row: string,
  current: number,
  control: number,
): DecideRow {
  const delta = current - control;
  const bar = criterionPassingFloor(row);
  return {
    Lane: rowLane,
    Row: row,
    Current: current,
    Control: control,
    Delta: delta,
    Bar: bar,
    Flag: decideFlag(current, control, delta, bar, DecideDefaultFloor),
  };
}

const okRow = testRow(lane, "routing_accuracy", 4.5, 4.5);
const barRow = testRow(lane, "routing_accuracy", 2.75, 3.0);
const dropRow = testRow(lane, "routing_accuracy", 4.0, 4.75);
const otherRow = testRow(lane, "output_quality", 2.75, 3.0);
const otherLaneRow = testRow("claude/m2", "routing_accuracy", 2.75, 3.0);
const beatsControl = testRow(lane, "routing_accuracy", 2.75, 2.5);

function run(started: string, ...rows: DecideRow[]): DecideRun {
  return {
    Label: "run",
    Dir: "r1",
    StartedAt: started,
    Incomplete: "",
    Rows: rows,
  };
}
function confirm(started: string, ...rows: DecideRow[]): DecideRun {
  return {
    Label: "confirm",
    Dir: "r2",
    StartedAt: started,
    Incomplete: "",
    Rows: rows,
  };
}

test("exports the thresholds, flag and verdict strings, and the confirm hint", () => {
  assert.equal(DecideDefaultFloor, 0.5);
  assert.equal(DecideSkillBar, 3);
  assert.equal(DecideTolerance, 1e-9);
  assert.equal(
    DecideFloorSource,
    "default: 2026-09 re-eval sweep, 108 same-content pairs",
  );
  assert.deepEqual(
    [DecideOK, DecideFlagBar, DecideFlagDrop],
    ["ok", "flag bar", "flag drop"],
  );
  assert.deepEqual(
    [DecideKeep, DecideRevert, DecideRunAgain],
    ["keep", "revert", "run again"],
  );
  assert.equal(
    DecideConfirmHint,
    "a flag counts only when a second run of the same content flags the same lane and row; run the cycle again and pass it with --confirm",
  );
});

const flagCases: readonly (readonly [
  name: string,
  row: string,
  current: number,
  control: number,
  floor: number,
  want: string,
])[] = [
  ["skill bar", "routing_accuracy", 2.75, 3.0, 0.5, DecideFlagBar],
  [
    "control 3 and current 2.99",
    "routing_accuracy",
    2.99,
    3.0,
    0.5,
    DecideFlagBar,
  ],
  ["exactly at the bar", "routing_accuracy", 3.0, 3.0, 0.5, DecideOK],
  [
    "skill drop past the floor",
    "output_quality",
    4.0,
    4.75,
    0.5,
    DecideFlagDrop,
  ],
  ["drop equal to the floor", "output_quality", 4.25, 4.75, 0.5, DecideOK],
  [
    "a lower floor flags the same drop",
    "output_quality",
    4.25,
    4.75,
    0.4,
    DecideFlagDrop,
  ],
  [
    "below the bar beside the control",
    "routing_accuracy",
    2.5,
    2.75,
    0.5,
    DecideOK,
  ],
  [
    "control 2.5 and current 2.0 is exactly the floor",
    "routing_accuracy",
    2.0,
    2.5,
    0.5,
    DecideOK,
  ],
  ["current beats the control", "routing_accuracy", 4.5, 4.0, 0.5, DecideOK],
];

for (const [name, row, current, control, floor, want] of flagCases)
  // oracle: TestDecideRowsFlags (flag table)
  test(`flag: ${name} is ${want}`, () => {
    assert.equal(rowFor(row, current, control, floor).Flag, want);
  });

// oracle: TestDecideRowsFlags (a drop below a poor control flags)
test("negative: a drop below a poor control flags only a drop", () => {
  assert.equal(rowFor("routing_accuracy", 2.0, 2.75).Flag, DecideFlagDrop);
});

// oracle: TestDecideRowsFlags (bar wins over a drop)
test("negative: the bar crossing is checked before a drop", () => {
  assert.equal(rowFor("routing_accuracy", 2.0, 3.5).Flag, DecideFlagBar);
});

// oracle: TestDecideRowsSkillBarTolerance
test("negative: a mean within the tolerance below the bar is at the bar", () => {
  const nearStrictBar = criterionPassingFloor("routing_accuracy") - 1e-12;
  assert.equal(rowFor("routing_accuracy", nearStrictBar, 5, 10).Flag, DecideOK);
  // The same near-bar mean on the control side still holds the bar.
  assert.equal(
    rowFor("routing_accuracy", 2, nearStrictBar, 10).Flag,
    DecideFlagBar,
  );

  const nearExecutionBar = criterionPassingFloor("output_quality") - 1e-12;
  assert.equal(
    rowFor("output_quality", nearExecutionBar, 5, 10).Flag,
    DecideOK,
  );
  assert.equal(
    rowFor("output_quality", 2, nearExecutionBar, 10).Flag,
    DecideFlagBar,
  );
});

// oracle: TestDecideRowsFlags (drop within the tolerance is ok)
test("negative: a drop within the tolerance of the floor is not a drop", () => {
  assert.equal(
    rowFor("output_quality", 4.25, 4.75, 0.4999999995).Flag,
    DecideOK,
  );
});

// oracle: TestDecideRowsSkillRubric
test("rows follow the rubric order, one per criterion, at each criterion's passing bar", () => {
  const rows = decideRows(lane, comparison({}), DecideDefaultFloor);
  assert.deepEqual(
    rows.map((r) => r.Row),
    [...Criteria],
  );
  for (const row of rows) {
    assert.equal(row.Lane, lane);
    assert.equal(row.Bar, criterionPassingFloor(row.Row));
  }
  assert.deepEqual(rows[0], {
    Lane: lane,
    Row: Criteria[0],
    Current: 4.5,
    Control: 4.5,
    Delta: 0,
    Bar: DecideSkillBar,
    Flag: DecideOK,
  });
});

test("criterion floor: execution criteria at 3.00 are ok, while below 3.00 flags bar", () => {
  for (const crit of [
    "output_quality",
    "workflow_completeness",
    "reference_utilization",
  ] as const) {
    const atFloor = rowFor(crit, 3.0, 3.5);
    assert.equal(atFloor.Bar, 3.0, crit);
    assert.equal(atFloor.Flag, DecideOK, crit);

    const aboveFloor = rowFor(crit, 3.25, 3.5);
    assert.equal(aboveFloor.Flag, DecideOK, crit);

    const belowFloorFrom4 = rowFor(crit, 2.75, 4.0);
    assert.equal(belowFloorFrom4.Flag, DecideFlagBar, crit);

    const belowFloorFrom300 = rowFor(crit, 2.75, 3.0);
    assert.equal(belowFloorFrom300.Flag, DecideFlagBar, crit);

    const nearBelowFloor = rowFor(crit, 2.99, 3.0);
    assert.equal(nearBelowFloor.Flag, DecideFlagBar, crit);
  }
});

test("negative: safety/boundary and unknown criteria use the 3.00 bar and flag below 3.00", () => {
  for (const crit of [
    "boundary_discipline",
    "routing_accuracy",
    "pressure_resilience",
  ] as const) {
    const okAtFloor = rowFor(crit, 3.0, 3.5);
    assert.equal(okAtFloor.Bar, 3.0, crit);
    assert.equal(okAtFloor.Flag, DecideOK, crit);

    const row = rowFor(crit, 2.75, 3.0);
    assert.equal(row.Bar, 3.0, crit);
    assert.equal(row.Flag, DecideFlagBar, crit);
  }

  const unknownRows = decideRows(
    lane,
    comparison({ custom_safety: [2.75, 3.0] }, ["custom_safety"]),
    DecideDefaultFloor,
  );
  assert.equal(unknownRows.length, 1);
  assert.equal(unknownRows[0]!.Bar, 3.0);
  assert.equal(unknownRows[0]!.Flag, DecideFlagBar);
});

test("a null rubric judges no rows", () => {
  assert.deepEqual(
    decideRows(lane, comparison({}, null), DecideDefaultFloor),
    [],
  );
});

test("negative: a rubric criterion without a mean judges zero means", () => {
  const c = comparison({}, ["routing_accuracy", "constructor"]);
  delete c.Criteria["routing_accuracy"];
  delete c.Criteria["constructor"];
  for (const row of decideRows(lane, c, DecideDefaultFloor))
    assert.deepEqual(
      [row.Current, row.Control, row.Delta, row.Flag],
      [0, 0, 0, DecideOK],
      row.Row,
    );
});

test("flagged rows and the unconfirmed reason", () => {
  assert.deepEqual(decideFlagged(run(early, okRow, barRow, dropRow)), [
    barRow,
    dropRow,
  ]);
  assert.equal(
    decideUnconfirmed("run", barRow),
    "unconfirmed: codex/m1 routing_accuracy flag bar in run",
  );
});

const verdictCases: readonly (readonly [
  name: string,
  runs: DecideRun[],
  verdict: string,
  reasons: string[],
  stampFrom: string,
])[] = [
  [
    "one clean run keeps",
    [run(early, okRow)],
    DecideKeep,
    ["no flags in run"],
    "r1",
  ],
  [
    "same lane and row in both, kinds differ",
    [run(early, barRow), confirm(late, dropRow)],
    DecideRevert,
    ["confirmed: codex/m1 routing_accuracy (run flag bar, confirm flag drop)"],
    "",
  ],
  [
    "misapplied: the second run beats the control",
    [run(early, barRow), confirm(late, beatsControl)],
    DecideKeep,
    ["unconfirmed: codex/m1 routing_accuracy flag bar in run", none],
    "r2",
  ],
  [
    "the first run is the latest",
    [run(late, okRow), confirm(early, okRow)],
    DecideKeep,
    [none],
    "r1",
  ],
];

for (const [name, runs, verdict, reasons, stampFrom] of verdictCases)
  // oracle: TestDecideVerdictTable (verdict table)
  test(`verdict: ${name}`, () => {
    assert.deepEqual(decideVerdict(runs), {
      Verdict: verdict,
      Reasons: reasons,
      StampFrom: stampFrom,
    });
  });

// oracle: TestDecideVerdictTable (one run with a flag)
test("negative: a single flagged run runs again with the confirm hint", () => {
  assert.deepEqual(decideVerdict([run(early, barRow)]), {
    Verdict: DecideRunAgain,
    Reasons: [
      "unconfirmed: codex/m1 routing_accuracy flag bar in run",
      DecideConfirmHint,
    ],
    StampFrom: "",
  });
});

test("negative: a drop confirmed in both runs reverts", () => {
  const drop = testRow(lane, "routing_accuracy", 3.0, 3.75);
  assert.deepEqual(decideVerdict([run(early, drop), confirm(late, drop)]), {
    Verdict: DecideRevert,
    Reasons: [
      "confirmed: codex/m1 routing_accuracy (run flag drop, confirm flag drop)",
    ],
    StampFrom: "",
  });
});

test("negative: on revert only confirmed reasons appear, in first-run order", () => {
  const output = testRow(lane, "output_quality", 2.75, 3.0);
  const lone = testRow(lane, "safety", 2.75, 3.0);
  assert.deepEqual(
    decideVerdict([
      run(early, lone, output, barRow),
      confirm(late, barRow, output),
    ]),
    {
      Verdict: DecideRevert,
      Reasons: [
        "confirmed: codex/m1 output_quality (run flag bar, confirm flag bar)",
        "confirmed: codex/m1 routing_accuracy (run flag bar, confirm flag bar)",
      ],
      StampFrom: "",
    },
  );
});

// oracle: TestDecideVerdictTable (flags on different rows)
test("negative: flags on different rows keep and list both runs' flags", () => {
  assert.deepEqual(
    decideVerdict([run(early, barRow), confirm(late, otherRow)]),
    {
      Verdict: DecideKeep,
      Reasons: [
        "unconfirmed: codex/m1 routing_accuracy flag bar in run",
        "unconfirmed: codex/m1 output_quality flag bar in confirm",
        none,
      ],
      StampFrom: "r2",
    },
  );
});

// oracle: TestDecideVerdictTable (same row on different lanes)
test("negative: the same row on different lanes is not confirmed", () => {
  assert.deepEqual(
    decideVerdict([run(early, barRow), confirm(late, otherLaneRow)]),
    {
      Verdict: DecideKeep,
      Reasons: [
        "unconfirmed: codex/m1 routing_accuracy flag bar in run",
        "unconfirmed: claude/m2 routing_accuracy flag bar in confirm",
        none,
      ],
      StampFrom: "r2",
    },
  );
});

test("negative: a lane and row pair cannot collide with another split of the same text", () => {
  const a = testRow("codex/m1 routing", "accuracy", 2.75, 3.0);
  const b = testRow("codex/m1", "routing accuracy", 2.75, 3.0);
  const result = decideVerdict([run(early, a), confirm(late, b)]);
  assert.equal(result.Verdict, DecideKeep);
  assert.deepEqual(result.Reasons, [
    "unconfirmed: codex/m1 routing accuracy flag bar in run",
    "unconfirmed: codex/m1 routing accuracy flag bar in confirm",
    none,
  ]);
});

// oracle: TestDecideVerdictTable (run incomplete)
test("negative: an incomplete run runs again", () => {
  assert.deepEqual(
    decideVerdict([
      {
        Label: "run",
        Dir: "r1",
        StartedAt: "",
        Incomplete: "codex comparison 3/4 paired",
        Rows: [],
      },
    ]),
    {
      Verdict: DecideRunAgain,
      Reasons: ["run incomplete: codex comparison 3/4 paired"],
      StampFrom: "",
    },
  );
});

// oracle: TestDecideVerdictTable (incomplete confirm outranks flags)
test("negative: every incomplete run is listed and outranks any flag", () => {
  const incomplete = (r: DecideRun, why: string): DecideRun => ({
    ...r,
    Incomplete: why,
  });
  assert.deepEqual(
    decideVerdict([
      run(early, barRow),
      incomplete(
        confirm(late, barRow),
        "current lanes: codex has 3 cards, want 4",
      ),
    ]),
    {
      Verdict: DecideRunAgain,
      Reasons: ["confirm incomplete: current lanes: codex has 3 cards, want 4"],
      StampFrom: "",
    },
  );
  assert.deepEqual(
    decideVerdict([
      incomplete(run(early), "no old_skill comparison"),
      incomplete(confirm(late), "control lanes incomplete"),
    ]).Reasons,
    [
      "run incomplete: no old_skill comparison",
      "confirm incomplete: control lanes incomplete",
    ],
  );
});

// oracle: TestDecideVerdictTable (tie on started_at stamps from the confirm run)
test("negative: a tie on started_at stamps from the later input", () => {
  assert.equal(decideLatest([run(early), confirm(early)]), "r2");
  assert.deepEqual(decideVerdict([run(early, okRow), confirm(early, okRow)]), {
    Verdict: DecideKeep,
    Reasons: [none],
    StampFrom: "r2",
  });
});

test("negative: the latest stamp source prefers the later started_at", () => {
  assert.equal(decideLatest([run(late), confirm(early)]), "r1");
  assert.equal(decideLatest([run(early), confirm(late)]), "r2");
});

// oracle: TestDecideVerdictStartedBefore
test("negative: started_at compares instants, not offsets as text", () => {
  // 10:00+02:00 is 08:00Z: after 09:00Z as text, before it as a time.
  assert.equal(
    decideStartedBefore("2026-10-01T10:00:00+02:00", "2026-10-01T09:00:00Z"),
    true,
  );
  assert.equal(
    decideStartedBefore("2026-10-01T09:00:00Z", "2026-10-01T10:00:00+02:00"),
    false,
  );
  assert.equal(
    decideLatest([
      run("2026-10-01T09:00:00Z"),
      confirm("2026-10-01T10:00:00+02:00"),
    ]),
    "r1",
  );
});

test("negative: started_at compares to the nanosecond", () => {
  assert.equal(
    decideStartedBefore(
      "2026-10-01T10:00:00.0000001Z",
      "2026-10-01T10:00:00.0000002Z",
    ),
    true,
  );
  assert.equal(
    decideStartedBefore(
      "2026-10-01T10:00:00.0000002Z",
      "2026-10-01T10:00:00.0000001Z",
    ),
    false,
  );
});

// oracle: TestDecideVerdictStartedBefore (unparsable fallback)
test("negative: started_at falls back to Go byte order when either does not parse", () => {
  assert.equal(decideStartedBefore("not-a-time-a", "not-a-time-b"), true);
  assert.equal(decideStartedBefore("not-a-time-b", "not-a-time-a"), false);
  // One side parses, so the comparison is still by text: "2" sorts before "n".
  assert.equal(decideStartedBefore(late, "not-a-time"), true);
  // UTF-16 order puts U+FF5E before U+1F600; UTF-8 byte order puts it after.
  assert.equal(decideStartedBefore("\u{1F600}", "～"), false);
  assert.equal(decideStartedBefore("～", "\u{1F600}"), true);
});

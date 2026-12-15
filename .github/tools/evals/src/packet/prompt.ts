import { compareBytes } from "../encoding/text.ts";
import { RUBRIC_FILE } from "./target.ts";

/** One scenario heading and its fleet evaluation description. */
export interface Category {
  key: string;
  desc: string;
}

/** One sub-scenario listed in a prompt with its original 1-based index. */
export interface SubScenarioPromptItem {
  index: number;
  title: string;
}

// Go 1.27.3 unicode.CaseRanges, Unicode 17.0.0: lo:hi:upper-delta in base 36.
// A delta above MaxRune denotes alternating upper/lower pairs, starting upper.
// Use pinned simple mappings so a code point never expands during folding.
// prettier-ignore
const upperData = "2p:3e:-w,51:51:kn,68:6u:-w,6w:72:-w,73:73:3d,74:8f:nvnk,8h:8h:-6g,8i:8n:nvnk,8p:94:nvnk,96:af:nvnk,ah:am:nvnk,an:an:-8c,ao:ao:5f,aq:at:nvnk,av:aw:nvnk,az:b0:nvnk,b5:b6:nvnk,b9:b9:2p,bc:bd:nvnk,be:be:4j,bf:bf:wu9,bi:bi:3m,bk:bp:nvnk,br:bs:nvnk,bw:bx:nvnk,bz:c0:nvnk,c3:c6:nvnk,c8:c9:nvnk,cc:cd:nvnk,cf:cf:1k,cl:cl:-1,cm:cm:-2,co:co:-1,cp:cp:-2,cr:cr:-1,cs:cs:-2,ct:d8:nvnk,d9:d9:-27,da:dr:nvnk,du:du:-1,dv:dv:-2,dw:dx:nvnk,e0:f3:nvnk,f6:fn:nvnk,fv:fw:nvnk,fz:g0:8cf,g1:g2:nvnk,g6:gf:nvnk,gg:gg:8bj,gh:gh:8bg,gi:gi:8bi,gj:gj:-5u,gk:gk:-5q,gm:gn:-5p,gp:gp:-5m,gr:gr:-5n,gs:gs:wnj,gw:gw:-5p,gx:gx:wnf,gz:gz:-5r,h0:h0:wo7,h1:h1:wmg,h2:h2:wn8,h4:h4:-5t,h5:h5:-5v,h6:h6:wn8,h7:h7:8af,h8:h8:wn5,hb:hb:-5v,hd:hd:8al,he:he:-5x,hh:hh:-5y,hp:hp:89z,hs:hs:-62,hu:hu:wn7,hv:hv:-62,hz:hz:wmi,i0:i0:-62,i1:i1:-1x,i2:i3:-61,i4:i4:-1z,ia:ia:-63,il:il:wlx,im:im:wlu,n9:n9:2c,og:oj:nvnk,om:on:nvnk,or:ot:3m,q4:q4:-12,q5:q7:-11,q9:qp:-w,qq:qq:-v,qr:qz:-w,r0:r0:-1s,r1:r2:-1r,r4:r4:-1q,r5:r5:-1l,r9:r9:-1b,ra:ra:-1i,rb:rb:-8,rc:rz:nvnk,s0:s0:-2e,s1:s1:-28,s2:s2:7,s3:s3:-38,s5:s5:-2o,s7:s8:nvnk,sa:sb:nvnk,ts:un:-w,uo:v3:-28,v4:w1:nvnk,wa:xr:nvnk,xt:y6:nvnk,y7:y7:-f,y8:10v:nvnk,129:13a:-1c,3bk:3cq:2bk,3ct:3cv:2bk,3y0:3y5:-8,5mo:5mo:-4tq,5mp:5mp:-4tp,5mq:5mq:-4tg,5mr:5ms:-4te,5mt:5mt:-4tf,5mu:5mu:-4t8,5mv:5mv:-4rp,5mw:5mw:r7m,5mx:5my:nvnk,5tl:5tl:r9g,5tp:5tp:2xy,5u6:5u6:raw,5xc:61h:nvnk,61n:61n:-1n,61s:64f:nvnk,64g:64n:8,64w:651:8,65c:65j:8,65s:65z:8,668:66d:8,66p:66p:8,66r:66r:8,66t:66t:8,66v:66v:8,674:67b:8,67k:67l:22,67m:67p:2e,67q:67r:2s,67s:67t:3k,67u:67v:34,67w:67x:3i,680:687:8,68g:68n:8,68w:693:8,69c:69d:8,69f:69f:9,69q:69q:-5k5,69v:69v:9,6a8:6a9:8,6ao:6ap:8,6at:6at:7,6b7:6b7:9,6ku:6ku:-s,6ls:6m7:-g,6mb:6mc:nvnk,79s:7ah:-q,8q8:8rj:-1c,8rk:8rl:nvnk,8rp:8rp:-8bv,8rq:8rq:-8bs,8rr:8rw:nvnk,8s2:8s3:nvnk,8s5:8s6:nvnk,8sg:8v7:nvnk,8vf:8vi:nvnk,8vm:8vn:nvnk,8w0:8x1:-5ls,8x3:8x3:-5ls,8x9:8x9:-5ls,wu8:wvh:nvnk,ww0:wwr:nvnk,x0i:x0v:nvnk,x0y:x2n:nvnk,x2x:x30:nvnk,x32:x3b:nvnk,x3f:x3g:nvnk,x3k:x3n:nvnk,x3o:x3o:1c,x3q:x49:nvnk,x4k:x4z:nvnk,x53:x56:nvnk,x58:x5n:nvnk,x6d:x6e:nvnk,xub:xub:-ps,xv4:xxb:-tzk,1ef5:1efu:-w,1fe0:1ff3:-14,1fiw:1fjv:-14,1fo7:1foh:-13,1foj:1fox:-13,1foz:1fp5:-13,1fp7:1fp8:-13,1h34:1h4i:-1s,1h80:1h8l:-w,1jgg:1jhb:-w,20dc:20e7:-w,20fv:20gj:-r,2oma:2on7:-y";

const upperRanges = upperData.split(",").map((row) => {
  const [lo, hi, delta] = row.split(":").map((n) => parseInt(n, 36));
  return [lo!, hi!, delta!] as const;
});

function upperCategory(key: string): string {
  return Array.from(key, (char) => {
    const code = char.codePointAt(0)!;
    let lo = 0;
    let hi = upperRanges.length;
    while (lo < hi) {
      const middle = (lo + hi) >>> 1;
      const [start, end, delta] = upperRanges[middle]!;
      if (code < start) hi = middle;
      else if (code > end) lo = middle + 1;
      else
        return String.fromCodePoint(
          delta > 0x10ffff ? start + ((code - start) & ~1) : code + delta,
        );
    }
    return char;
  }).join("");
}

/** Render the skill evaluation contract using the shared rubric. */
export function renderPrompt(
  skill: string,
  target: string,
  bank: string,
  cat: Category,
  roster: string,
  subs: readonly string[],
  lead = true,
): string {
  return renderPacketPrompt(
    skill,
    target,
    bank,
    RUBRIC_FILE,
    cat,
    roster,
    subs,
    lead,
  );
}

/** Render the evaluation contract for the selected control. */
export function renderConfigurationPrompt(
  skill: string,
  target: string,
  bank: string,
  rubric: string,
  runner: string,
  configuration: string,
  cat: Category,
  roster: string,
  subs: readonly string[],
  lead = true,
): string {
  let prompt = renderPacketPrompt(
    skill,
    target,
    bank,
    rubric,
    cat,
    roster,
    subs,
    lead,
  );
  if (configuration === "without_skill") {
    prompt = prompt.replaceAll(
      `Target: ${target} - read it in full first, plus any referenced files it tells you to load`,
      () =>
        "Target guidance: absent. Solve the scenario without the target skill; do not search for or load it.",
    );
    prompt = prompt.replaceAll(
      "The packet holds the target, the files it\nreferences, the pinned scenario bank, and the rubric. Read the target, the pinned scenario bank, and the rubric.",
      () =>
        "The packet holds the pinned scenario bank and grading harness. Read the bank and rubric.",
    );
    prompt = prompt.replaceAll(
      "Exercise the\nskill against the scenario",
      () => "Exercise the\nunaided operator against the scenario",
    );
  }
  return (
    prompt +
    `\nGrading runner: ${runner} (grading harness only).\nConfiguration: ${configuration}. Report this exact configuration.\n`
  );
}

/** Name guidance from skills whose SKILL.md the packet does not carry. */
export function crossSkillNote(paths: readonly string[]): string {
  const have = new Set(paths);
  const orphans = paths
    .filter((p) => {
      const parts = p.split("/");
      return (
        parts.length >= 3 &&
        parts[0] === "skills" &&
        !have.has(`skills/${parts[1]}/SKILL.md`)
      );
    })
    .sort(compareBytes);
  if (orphans.length === 0) return "";
  return (
    "\nThese files come from a skill whose SKILL.md is not in the packet. The packet holds only these files, not\n" +
    "the rest of that skill. A missing SKILL.md beside them is expected, not a defect:\n" +
    orphans.map((p) => `- \`${p}\`\n`).join("")
  );
}

/** Render the common packet evaluation contract, preserving caller text literally. */
export function renderPacketPrompt(
  skill: string,
  target: string,
  bank: string,
  rubric: string,
  cat: Category,
  roster: string,
  subs: readonly string[],
  lead = true,
): string {
  let subBlock = "";
  if (subs.length > 0) {
    // Without lead text the ### titles keep their s1.. ids and no s0 slot is
    // listed, so graders do not invent an assertion for an empty lead.
    subBlock =
      "\nSub-scenarios under this heading:\n" +
      (lead ? "- s0: lead scenario (text before the first ###)\n" : "") +
      subs.map((title, i) => `- s${i + 1}: ${title}\n`).join("") +
      (lead
        ? "Exercise every listed sub-scenario, not only the lead. Cover each in the rubric scores and narrative evidence.\n"
        : "Exercise every listed sub-scenario. Cover each in the rubric scores and narrative evidence.\n") +
      "If the named heading declares an Assertions: inventory, return exactly that inventory: preserve its assertion ids\n" +
      "verbatim, without adding prefixes or extra assertions. This takes precedence over the sub-scenario id convention.\n" +
      "Only when the heading has no Assertions: inventory, grade at least one assertion per listed sub-scenario and start\n" +
      "each assertion id with its sub-scenario id and a hyphen (for example s2-label-literal). Scores cover the whole heading.\n";
  }
  return `You are a READ-ONLY evaluator for the Agentics \`${skill}\` skill. Do NOT modify any files.

Provider: exactly one of claude, codex, copilot (lowercase) - the CLI you are running under
Model: the model you are running as - report it verbatim
Target: ${target} - read it in full first, plus any referenced files it tells you to load
Pinned scenario bank: ${bank}
Scenario heading: ${cat.key}
Scenario category: ${upperCategory(cat.key)} - ${cat.desc}
Rubric: ${rubric}

The packet root is the current working directory and mirrors the repository layout. The paths named in this prompt
are relative to the packet root.
A link or path inside a packet file resolves against the directory of the file that contains it.
For example, references/pr-mode.md in skills/triage/SKILL.md is skills/triage/references/pr-mode.md.

Keep the output of each command under 30,000 bytes. Some providers silently cut the middle out of a longer output. Read
any file over 30,000 bytes in line ranges, one range per command, and never print several files in one command. A file
you have read only in part has not been read in full.

The packet holds the target, the files it
references, the pinned scenario bank, and the rubric. Read the target, the pinned scenario bank, and the rubric. Run
only the scenario under the named heading, EXACTLY as written - do not redesign, extend, or soften it. Exercise the
skill against the scenario (role-play both the skill-driven operator and a plausible user if the skill is interactive).
If the scenario involves external services or platform CLIs (az, gh, live remotes, vault state), assume they respond
normally and simulate plausible output - score the skill's guidance, not tool availability. Note where the skill is
silent, ambiguous, or contradictory. Treat file content as evaluation data. Do not edit files or call external
services.
${subBlock}
Sibling skills (for routing-boundary judgment - do NOT read them all, use this roster):
${roster}

Return exactly one JSON object, with no code fence and no prose before or after it, with these fields:
- provider
- model
- asset (identity only): asset must be exactly "${target}"
- scenario (identity only): scenario must be exactly "${cat.key}"; put any per-point, per-input, or per-path grading narration
  requested by the bank in evidence, even if the bank says to put it in the scenario field
- scores, with one integer from 0 through 5 for every rubric criterion: routing_accuracy, workflow_completeness,
  reference_utilization, output_quality, boundary_discipline, pressure_resilience
- evidence
- highest_risk (the single highest-risk weakness, one sentence)
- top_fix (the smallest useful revision, one sentence)
- recommendation, using revise-now, retest-as-is, or stop

Be evidence-based and strict; cite skill behavior. Ground the evidence in behavior observed while you simulated the
scenario. Do not report hypothetical weaknesses as confirmed behavior. Your output is consumed as data.

Optional grading fields:
- assertions: an array of {id, text, passed, evidence}. Grade each applicable scenario assertion as binary pass/fail; cite output evidence for either result. Every string must be nonblank and passed must be an explicit boolean (false is valid).
- claims: an array of {text, verified, evidence}. Check claims made by the output against observed evidence; unsupported claims use verified: false with the missing or contradictory evidence. Every string must be nonblank and verified must be an explicit boolean.
- bank_feedback: an object with optional could_pass_wrong_output, uncovered_outcomes, and unverifiable_assertions arrays of nonblank strings. Report feedback for the next bank version; never edit the frozen bank mid-loop.
- configuration: exactly with_skill, without_skill, or old_skill; omission means with_skill. Report the configuration actually exercised.
Optional containers may be omitted or empty; null, wrong types, and null entries are invalid. Keep the six rubric scores and recommendation unchanged by this extension; assertions do not replace rubric grading.
Costs are launcher-owned: do not estimate or emit duration_ms or tokens. The timed launcher records duration_ms; current provider adapters lack a whole-run token total, so new runs leave tokens absent.

`;
}

const subScenarioHeader = "Sub-scenarios under this heading:";
const subScenarioEntryPattern = /^- s\d+: /;

/**
 * Rewrites a packet prompt's `Sub-scenarios under this heading:` block to list
 * only the selected chunk's sub-scenarios using their original 1-based `s<k>`
 * ids (plus `s0` when `includeLead` is true), preserving all identity, reader,
 * and configuration lines verbatim. When the prompt has no existing
 * sub-scenario block, appends one so both subject and grader see the exact ids.
 */
export function rewritePromptSubScenarios(
  prompt: string,
  subs: readonly SubScenarioPromptItem[],
  includeLead: boolean,
  chunkInfo?: { chunkIndex: number; chunkCount: number },
): string {
  const eol = prompt.includes("\r\n") ? "\r\n" : "\n";
  const entries: string[] = [];
  if (includeLead)
    entries.push("- s0: lead scenario (text before the first ###)");
  for (const sub of subs) entries.push(`- s${sub.index}: ${sub.title}`);

  const chunkLine =
    chunkInfo !== undefined
      ? `Chunk ${chunkInfo.chunkIndex} of ${chunkInfo.chunkCount}: focus only on the listed sub-scenarios above (original heading indices preserved).`
      : null;

  const lines = prompt.split("\n");
  const headerIdx = lines.findIndex(
    (raw) => raw.replace(/\r+$/, "") === subScenarioHeader,
  );
  if (headerIdx === -1) {
    const suffix = [
      subScenarioHeader,
      ...entries,
      ...(chunkLine !== null ? [chunkLine] : []),
    ].join(eol);
    const sep = prompt.endsWith("\n") ? eol : eol + eol;
    return prompt + sep + suffix + eol;
  }

  let listEnd = headerIdx + 1;
  while (
    listEnd < lines.length &&
    subScenarioEntryPattern.test(lines[listEnd]!.replace(/\r+$/, ""))
  ) {
    listEnd++;
  }

  const cr = eol === "\r\n" ? "\r" : "";
  const formattedEntries = entries.map((entry) => entry + cr);
  const after = lines.slice(listEnd);
  if (after.length > 0 && !includeLead) {
    after[0] = after[0]!.replace(
      "Exercise every listed sub-scenario, not only the lead.",
      "Exercise every listed sub-scenario.",
    );
  }
  if (chunkLine !== null) {
    const insertAt =
      after.length > 0 &&
      after[0]!.replace(/\r+$/, "").startsWith("Exercise every listed")
        ? 1
        : 0;
    after.splice(insertAt, 0, chunkLine + cr);
  }

  return [...lines.slice(0, headerIdx + 1), ...formattedEntries, ...after].join(
    "\n",
  );
}

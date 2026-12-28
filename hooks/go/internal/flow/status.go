package flow

import (
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
)

func (p *program) status(args []string) int {
	if code := p.checkStorage(); code != 0 {
		return code
	}
	folder := ""
	metrics := false
	orders := false
	unavailableOrders := func() int {
		fmt.Fprintln(p.stderr, "flow: cannot read plan.md for --orders")
		return 1
	}
	usageError := func() int { fmt.Fprint(p.stderr, usage); return 1 }
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "--folder":
			if i+1 >= len(args) {
				return usageError()
			}
			i++
			folder = args[i]
		case "--metrics":
			metrics = true
		case "--orders":
			orders = true
		default:
			return usageError()
		}
	}
	top := p.repo.top()
	if folder == "" {
		found := p.lookupFlow()
		switch found.outcome {
		case lookupSmallFix:
			if orders {
				return unavailableOrders()
			}
			fmt.Fprintln(p.stdout, "small fix: "+found.branch)
			return 0
		case lookupAmbiguous:
			return 4
		case lookupNone:
			fmt.Fprintln(p.stderr, "flow: no flow found; ask which flow, or pass --folder")
			return 3
		}
		// The logical folder, so that locateFlow finds the flow in whichever
		// store holds it.
		folder = found.folder
	}
	loc, t, code := p.openTrail(folder)
	if code != 0 {
		return code
	}
	stored := loc.stored
	logical := loc.logical
	var preview []string
	if orders {
		var ok bool
		preview, ok = t.artifactCache().orderPreview()
		if !ok {
			return unavailableOrders()
		}
	}
	report := p.statusDetails(top, loc, t, metrics)
	invalid := t.invalidLines()
	sessions := make(map[string]bool)
	for _, tr := range t.rows {
		sessions[tr.stateRow[1]] = true
	}
	approvals, revoked := t.approvalRows()
	var targets []string
	for target := range approvals {
		targets = append(targets, target)
	}
	sort.Strings(targets)
	checked := make(map[string]approvalCheck, len(targets))
	for _, target := range targets {
		row := t.rows[approvals[target]].stateRow
		fields := statusFields(target, row[0], row[7])
		a := approvalCheck{target: fields[0]}
		a.date, _, _ = strings.Cut(fields[1], "T")
		a.key, a.want = evidenceOf("approve", a.target, fields[2]).approved()
		a.state, a.current, a.body = t.checkApproval(p.dir, a.target, a.key, a.want, revoked[a.target])
		if a.state == "stale" {
			pointer, prior := approvedPointer(p.repo, loc, a.target, a.key, a.want)
			a.pointer = pointer
			if target == "plan.md" {
				a.prior = prior
			}
		}
		if target != "plan.md" && target != "intent.md" && target != "spec.md" {
			a.body = nil
		}
		checked[target] = a
	}
	readiness, planAdvice := t.planReadiness(p.repo, approvals, revoked, checked)
	var approvalLines, staleLines, unconfirmedLines []string
	for _, target := range targets {
		a := checked[target]
		target, date := a.target, a.date
		key, want, state, current := a.key, a.want, a.state, a.current
		if state == "unconfirmed here" {
			unconfirmedLines = append(unconfirmedLines, "unconfirmed: "+logical+"/"+target+" was approved "+date+", and this clone has no record of it. Present it and ask once; a yes writes a new row.")
		}
		approvalLines = append(approvalLines, "approvals: "+target+" approved "+date+" "+state)
		if state != "stale" {
			continue
		}
		approved := "blob=unrecorded"
		if want != "" {
			approved = key + "=" + want
		}
		pointer := a.pointer
		next := "Review it, then approve it again; a phase that needs this approval will not start until you do."
		if target == "plan.md" {
			next = planAdvice
		}
		if current == "" {
			current = "unavailable"
		}
		staleLines = append(staleLines, "stale: "+logical+"/"+target+" differs from the content approved "+date+" (approved "+approved+", current "+key+"="+current+"). "+pointer+". "+next)
	}
	fmt.Fprintln(p.stdout, "flow: "+logical)
	// The line names the store that holds this flow, not the setting, which
	// decides only where a new flow goes.
	fmt.Fprintln(p.stdout, "storage: "+stored.store)
	if len(t.rows) == 0 {
		fmt.Fprint(p.stdout, "phase: none (no rows)\nnext: none\n")
	} else {
		last := t.rows[len(t.rows)-1].stateRow
		fields := statusFields(last[2], last[3], last[5], last[8])
		fmt.Fprintf(p.stdout, "phase: %s (%s, %s)\nnext: %s\n", fields[0], fields[1], fields[2], fields[3])
	}
	for _, artifact := range textArtifacts {
		if hash, _ := t.artifactCache().textHashAndBytes(artifact); hash != "" {
			fmt.Fprintln(p.stdout, "hashes: "+artifact+" text="+hash)
		}
	}
	if len(approvalLines) == 0 {
		fmt.Fprintln(p.stdout, "approvals: none")
	} else {
		fmt.Fprintln(p.stdout, strings.Join(approvalLines, "\n"))
	}
	for _, line := range staleLines {
		fmt.Fprintln(p.stdout, line)
	}
	for _, line := range unconfirmedLines {
		fmt.Fprintln(p.stdout, line)
	}
	if readiness != "" {
		fmt.Fprintln(p.stdout, "readiness: plan.md "+readiness)
	}
	for _, line := range t.entryStatusLines() {
		fmt.Fprintln(p.stdout, line)
	}
	if len(report.blocks) == 0 {
		fmt.Fprintln(p.stdout, "blocks: none")
	} else {
		fmt.Fprintln(p.stdout, strings.Join(report.blocks, "\n"))
	}
	if report.mode != "" {
		fmt.Fprintln(p.stdout, report.mode)
	}
	fmt.Fprintln(p.stdout, report.slice)
	fmt.Fprintln(p.stdout, report.unaccounted)
	for _, line := range invalid {
		fmt.Fprintln(p.stdout, line)
	}
	for _, line := range t.waiverLines() {
		fmt.Fprintln(p.stdout, line)
	}
	fmt.Fprintf(p.stdout, "sessions: %d\n", len(sessions))
	if len(t.rows) > 0 {
		last := t.rows[len(t.rows)-1].stateRow
		fields := statusFields(last[0], last[1])
		fmt.Fprintf(p.stdout, "last: %s %s\n", fields[0], fields[1])
	}
	if metrics {
		fmt.Fprintln(p.stdout, strings.Join(report.measures, "\n"))
	}
	for _, mismatch := range report.mismatches {
		fmt.Fprintln(p.stdout, mismatch)
	}
	if t.header != stateHeaderRow {
		fmt.Fprintf(p.stdout, "mismatch: header row is '%s', expected '%s'\n", t.header, stateHeaderRow)
	}
	for _, order := range preview {
		fmt.Fprintln(p.stdout, order)
	}
	return 0
}

// headerLine returns the first line of a state.tsv body that does not start
// with "#", which names the columns: comment lines, such as the version line
// an older file starts with, come before it. It is empty when no such line
// exists.
func headerLine(body []byte) string {
	for _, line := range strings.Split(string(body), "\n") {
		if !strings.HasPrefix(line, "#") {
			return line
		}
	}
	return ""
}

// divergeRow is a diverge row that names a divergence entry by its hash.
type divergeRow struct{ target, hash string }

// rule reports whether the row records a rule divergence, whose target is a
// task or the run followed by "rule".
func (d divergeRow) rule() bool {
	target := strings.Fields(d.target)
	return len(target) == 2 && target[1] == "rule"
}

// The reference reads aggregate records with tab as shell IFS whitespace,
// collapsing empty fields. The read path checks only the evidence of verify
// rows and the targets of waive and demote rows, which the trail's
// invalid: lines report; every other cell is shown as written.
func statusFields(values ...string) []string {
	fields := make([]string, len(values))
	n := 0
	for _, value := range values {
		if value != "" {
			fields[n] = value
			n++
		}
	}
	return fields
}

// patchIDsIn returns a patch-id lookup for commits in dir that runs Git once
// per commit (or reuses preloaded SHAs), and returns "" for a commit Git
// cannot read, so a row whose commit is gone stays unattested.
func patchIDsIn(dir string, preloaded map[string]string) func(string) string {
	known := make(map[string]string, len(preloaded))
	for k, v := range preloaded {
		known[k] = v
	}
	return func(sha string) string {
		id, seen := known[sha]
		if !seen {
			id = strings.ToLower(patchIDOf(dir, sha))
			known[sha] = id
		}
		return id
	}
}

// statusReport holds the lines status prints from a flow's rows beyond the
// approvals and entries: the blocks: lines, the mode: line or "", the slice:
// and unaccounted: lines, the mismatch: lines, and the measures --metrics
// prints.
type statusReport struct {
	blocks      []string
	mode        string
	slice       string
	unaccounted string
	mismatches  []string
	measures    []string
}

// statusDetails reads the trail t of the located flow loc, checking a row's
// commit by running Git in the trail's Git directory. A row with a reason is
// no evidence, so it names no commit for unaccounted: and is never the row the
// commit check reads. The ledger attests the commit rows unaccounted: reads;
// the commit check, blocks and verdicts read commit rows whatever the ledger
// holds. loc.rel is the work folder's repository-relative path, empty outside
// the repository.
func (p *program) statusDetails(top string, loc locatedFlow, t *trail, metrics bool) (report statusReport) {
	// The bind readers take plain rows, built once.
	rows := t.stateRows()
	blocked := make(map[string]string)
	var ci, ai, as, cp, ap, gb string
	branch := ""
	if top != "" {
		branch = p.repo.branch()
	}
	var reworks []string
	reviews := make(map[string]int)
	var latency, blockedSeconds float64
	escapes := 0
	for _, tr := range t.rows {
		r := tr.stateRow
		event, target := r[3], r[4]
		ok := r[5] == "ok"
		switch event {
		case "block":
			blocked[target] = r[0]
		case "unblock":
			delete(blocked, target)
		}
		if event == "create" && target == "intent.md" && ci == "" {
			ci = r[0]
		}
		if event == "approve" && ok && target == "intent.md" && ai == "" {
			ai = r[0]
		}
		if event == "approve" && ok && target == "spec.md" && as == "" {
			as = r[0]
		}
		if event == "create" && target == "plan.md" && cp == "" {
			cp = r[0]
		}
		if event == "approve" && ok && target == "plan.md" && ap == "" {
			ap = r[0]
		}
		if event == "branch" && gb == "" {
			gb = r[0]
		}
		if ((event == "approve" && ok) || event == "revoke") && target == "spec.md" {
			reworks = append(reworks, r[0])
		}
		if event == "review" && metrics {
			metric := func(key string) string {
				value, changed := tr.cell.metric(key)
				if changed {
					p.ignoredField(tr, key)
				}
				return value
			}
			if kind := metric("kind"); kind != "" {
				reviews[kind]++
			}
			latency += p.reviewLatency(tr, metric("dispatched"), metric("returned"))
			if seconds := metric("blocked"); seconds != "" {
				blockedSeconds += statusNumber(seconds)
			}
		}
		if event == "escape" {
			escapes++
		}
	}
	var targets []string
	for target := range blocked {
		targets = append(targets, target)
	}
	sort.Strings(targets)
	for _, target := range targets {
		f := statusFields(target, blocked[target])
		date, _, _ := strings.Cut(f[1], "T")
		report.blocks = append(report.blocks, "blocks: "+f[0]+" blocked since "+date)
	}
	if name := p.runMode(t.rows, branch); name != "" {
		report.mode = "mode: " + name + " (" + branch + ")"
	}
	// The default ref and the branch's commits are read at most once, and only
	// when a check below needs them; patch-ids for the range are computed
	// lazily only when a commit or mismatch check actually needs them.
	var tip string
	tipRead := false
	defaultTip := func() string {
		if !tipRead && top != "" {
			tip = p.repo.defaultRef()
		}
		tipRead = true
		return tip
	}
	var branchBase string
	var branchCommits []rangeCommit
	var branchAll []string
	branchRead, branchPatchIDsRead := false, false
	commitsOnBranch := func() []rangeCommit {
		if !branchRead && defaultTip() != "" {
			base := gitText(top, "merge-base", tip, "HEAD")
			if base == "" {
				// Without a common commit every commit of HEAD is on the branch.
				base = tip
			}
			branchBase = base
			if scan, err := scanRangeCommits(top, "HEAD", base); err == nil {
				branchCommits = scan.commits
				branchAll = scan.all
			}
		}
		branchRead = true
		return branchCommits
	}
	ensureBranchPatchIDs := func() {
		if branchPatchIDsRead {
			return
		}
		commitsOnBranch()
		branchPatchIDsRead = true
		if len(branchCommits) > 0 {
			_ = populateRangePatchIDs(top, "HEAD", branchBase, branchCommits)
		}
	}
	// The default branch reads as not bound even when a hand-written bind row
	// names it, since bind never binds it and no slice work lands there.
	report.slice = "slice: not bound"
	if ids, bound := bindSlice(rows, branch); bound && branch != "" && !isDefaultBranch(branch, defaultTip()) {
		if ids == "" {
			ids = "all"
		}
		report.slice = "slice: " + ids + " (" + branch + ")"
	}
	report.unaccounted = "unaccounted: not computed (this branch is not bound to the flow)"
	ignored := p.commitNotices()
	if branch != "" && latestBind(rows, branch) != nil {
		// A bind row for the default branch, which only a hand-written row can
		// make, is computed too: the branch is bound, and its range from the
		// merge base holds no commit unless HEAD is ahead of the default ref.
		if defaultTip() == "" {
			report.unaccounted = "unaccounted: not computed (no default branch)"
		} else {
			report.unaccounted = "unaccounted: none"
			commits := commitsOnBranch()
			preloaded := batchPatchIDsOf(t.gitDir, t.attestedCommitSHAs())
			evidence := t.accounting(patchIDsIn(t.gitDir, preloaded))
			open := unnamedCommitsLazy(commits, evidence, func(commit rangeCommit) bool {
				return len(commit.paths) > 0 && !onlyUnder(commit.paths, loc.rel)
			}, rangeLister(top), ensureBranchPatchIDs)
			if len(open) > 0 {
				unaccounted := make(map[string]bool, len(open))
				for _, sha := range open {
					unaccounted[sha] = true
				}
				explainUnaccounted(evidence, commits, unaccounted, rangeLister(top), ensureBranchPatchIDs, ignored)
				line := "unaccounted: " + strconv.Itoa(len(open))
				for _, sha := range open[:min(len(open), 20)] {
					line += " " + sha[:min(len(sha), 7)]
				}
				report.unaccounted = line
			}
		}
	}
	checks := t.commitChecks(ignored)
	report.mismatches = mismatchLines(checks, t.gitDir, p.knownAncestors(branchAll, checks, t.gitDir), func() map[string]bool {
		ensureBranchPatchIDs()
		return patchIDSet(branchCommits)
	}, nil)
	rework := "n/a"
	if cp != "" {
		count := 0
		for _, ts := range reworks {
			if ts > cp {
				count++
			}
		}
		rework = strconv.Itoa(count)
	}
	var reviewCounts []string
	for _, kind := range strings.Fields(reviewKinds) {
		if reviews[kind] != 0 {
			reviewCounts = append(reviewCounts, kind+"="+strconv.Itoa(reviews[kind]))
		}
	}
	reviewLine := strings.Join(reviewCounts, " ")
	if reviewLine == "" {
		reviewLine = "none"
	}
	report.measures = []string{
		"time-to-intent: " + statusInterval(ci, ai), "intent-to-spec: " + statusInterval(ai, as), "spec-rework: " + rework, "plan-to-verdict: " + statusInterval(ap, gb),
		"reviews: " + reviewLine, "review-time: latency=" + statusNumericText(latency) + "s blocked=" + statusNumericText(blockedSeconds) + "s", "escapes: " + strconv.Itoa(escapes),
	}
	return report
}

// bindSlice returns the slice ids the latest bind row of branch carries, ""
// when it carries none, and whether branch has a bind row at all.
func bindSlice(rows []stateRow, branch string) (ids string, bound bool) {
	if latestBind(rows, branch) == nil {
		return "", false
	}
	return boundSlices(rows, branch), true
}

// runMode returns the mode= value of the last enter run row whose branch= is
// branch, "unknown" when that row holds none, and "" when no row names branch
// or branch is "". Each branch records its own run mode, so another branch's
// row says nothing about this one.
func (p *program) runMode(rows []trailRow, branch string) string {
	if branch == "" {
		return ""
	}
	for i := len(rows) - 1; i >= 0; i-- {
		r := rows[i]
		if r.stateRow[3] != "enter" || r.stateRow[4] != "run" {
			continue
		}
		matches := r.cell.last("branch") == branch
		if matches != (r.cell.textLast("branch") == branch) {
			p.ignoredField(r, "branch")
		}
		if !matches {
			continue
		}
		name := r.cell.last("mode")
		if r.cell.textLast("mode") != name {
			p.ignoredField(r, "mode")
		}
		if name == "" {
			return "unknown"
		}
		return name
	}
	return ""
}

// knownAncestors returns the set of shas, commits HEAD of the current checkout
// reaches, when it spares the commit check of rows in gitDir from asking Git: nil
// unless Git run in gitDir reads that same HEAD.
func (p *program) knownAncestors(shas []string, rows []trailRow, gitDir string) map[string]bool {
	if len(shas) == 0 || len(rows) == 0 || !p.repo.holds(gitDir) {
		return nil
	}
	known := make(map[string]bool, len(shas))
	for _, sha := range shas {
		known[sha] = true
	}
	return known
}

// mismatchLines returns a mismatch: line for each of selected whose commit is
// not an ancestor of HEAD and whose patch-id, when it has one, is not in the
// set patchIDs returns: the patch-ids of the range being measured. patchIDs is
// called at most once, and only when a row needs it. A row lowerLayer reports,
// when lowerLayer is not nil, belongs to a layer below the measured range and
// prints nothing. Git runs in gitDir. The cell is read again from the fields
// as the shell reading assigns them, which shift when the event or target is
// empty, so a row's parsed cell is not used here.
func mismatchLines(selected []trailRow, gitDir string, knownAncestors map[string]bool, patchIDs func() map[string]bool, lowerLayer func(row trailRow, resolved map[string]string, pending []trailRow) bool) []string {
	if len(selected) == 0 {
		return nil
	}
	type parsedRow struct {
		row  trailRow
		f    []string
		cell evidenceCell
		sha  string
	}
	items := make([]parsedRow, len(selected))
	var toResolve []string
	for i, row := range selected {
		r := row.stateRow
		f := statusFields(r[3], r[4], r[7])
		cell := evidenceOf(f[0], f[1], f[2])
		sha := cell.last("commit")
		items[i] = parsedRow{row: row, f: f, cell: cell, sha: sha}
		if !knownAncestors[sha] {
			toResolve = append(toResolve, sha)
			if lowerLayer != nil {
				if rowSHA := row.cell.last("commit"); rowSHA != sha {
					toResolve = append(toResolve, rowSHA)
				}
			}
		}
	}
	var resolved map[string]string
	var headAncestors map[string]bool
	if len(toResolve) > 0 {
		if headSHA, res, ok := batchResolveCommits(gitDir, toResolve); ok {
			resolved = res
			resolvedList := make([]string, 0, len(res))
			for _, full := range res {
				resolvedList = append(resolvedList, full)
			}
			headAncestors = batchIsAncestor(gitDir, resolvedList, headSHA)
		}
	}

	var ids map[string]bool
	var needLower []int
	type candidate struct {
		idx        int
		hasPatchID bool
		id         string
	}
	var unresolved []candidate
	for i, item := range items {
		if knownAncestors[item.sha] {
			continue
		}
		if full := resolved[item.sha]; full != "" && headAncestors[full] {
			continue
		}
		hasPatchID := item.cell.hasValue("patch-id")
		id := ""
		if hasPatchID {
			id = item.cell.last("patch-id")
			if ids == nil {
				ids = patchIDs()
			}
			if ids[id] {
				continue
			}
		}
		unresolved = append(unresolved, candidate{idx: i, hasPatchID: hasPatchID, id: id})
		if lowerLayer != nil {
			needLower = append(needLower, i)
		}
	}
	var pending []trailRow
	if len(needLower) > 0 {
		pending = make([]trailRow, len(needLower))
		for j, idx := range needLower {
			pending[j] = items[idx].row
		}
	}
	var lines []string
	for _, cand := range unresolved {
		item := items[cand.idx]
		if lowerLayer != nil && lowerLayer(item.row, resolved, pending) {
			continue
		}
		// A row without a patch-id, such as one for a merge commit or a
		// hand-written wave or final row, is checked by ancestry alone.
		line := "mismatch: " + item.f[0] + " " + item.f[1] + " commit " + item.sha + " is not an ancestor of HEAD"
		if cand.hasPatchID {
			line += " and patch-id " + cand.id + " matches no commit on this branch"
		}
		lines = append(lines, line)
	}
	return lines
}

// patchIDSet returns the patch-ids of commits, leaving out the empty id of a
// commit that changes nothing. It is never nil.
func patchIDSet(commits []rangeCommit) map[string]bool {
	ids := make(map[string]bool)
	for _, commit := range commits {
		if commit.patchID != "" {
			ids[commit.patchID] = true
		}
	}
	return ids
}

// rangeLister returns a function that lists the commits of base..head, run in
// top, for the ranges a row's base= and head= pair records.
func rangeLister(top string) func(base, head string) map[string]bool {
	return func(base, head string) map[string]bool {
		held := make(map[string]bool)
		for _, sha := range strings.Fields(gitText(top, "rev-list", head, "^"+base, "--")) {
			held[sha] = true
		}
		return held
	}
}

func asciiLower(b byte) bool { return b >= 'a' && b <= 'z' }
func asciiDigit(b byte) bool { return b >= '0' && b <= '9' }

func statusNumber(text string) float64 {
	text = strings.TrimLeft(text, " \t\r\n\v\f")
	if text == "" {
		return 0
	}
	first := text[0]
	if first == '+' || first == '-' {
		if len(text) == 1 {
			return 0
		}
		first = text[1]
	}
	if !asciiDigit(first) && first != '.' {
		return 0
	}
	for end := len(text); end > 0; end-- {
		value, err := strconv.ParseFloat(text[:end], 64)
		if err == nil || math.IsInf(value, 0) {
			return value
		}
	}
	return 0
}

// Only a complete historical review can use the write time as its endpoint.
// A malformed or repeated return is evidence of an invalid interval.
func (p *program) reviewLatency(row trailRow, dispatched, returned string) float64 {
	cell, r := row.cell, row.stateRow
	legacy := !cell.has("returned")
	if legacy {
		returned = r[0]
	}
	start, validStart := reviewTime(dispatched)
	end, validEnd := reviewTime(returned)
	valid := validStart && validEnd && !end.Before(start) &&
		len(cell.values("dispatched")) == 1 && len(cell.values("returned")) <= 1
	if legacy {
		// After validating a commit-bearing review, sliceTagged appends the
		// bound IDs. Only that trailing metadata lies outside the input grammar.
		evidence := cell.text
		if input, ids, tagged := strings.Cut(evidence, " slice="); tagged && cell.has("commit") && validSlices(ids) {
			evidence = input
		}
		valid = valid && validateEvidence("review", r[4], r[5], evidence+" returned="+returned) == nil
	}
	if !valid {
		fmt.Fprintf(p.stderr, "flow: row %d: invalid review interval, omitted from latency\n", row.number)
		return 0
	}
	if legacy {
		fmt.Fprintf(p.stderr, "flow: row %d: historical review latency estimated from write time\n", row.number)
	}
	return end.Sub(start).Seconds()
}

// Preserve the reference's arithmetic for phase metrics.
func statusEpoch(text string) float64 {
	part := func(start, length int) float64 {
		if start >= len(text) {
			return 0
		}
		end := start + length
		if end > len(text) {
			end = len(text)
		}
		return statusNumber(text[start:end])
	}
	y, m, d := part(0, 4), part(5, 2), part(8, 2)
	h, minute, second := part(11, 2), part(14, 2), part(17, 2)
	if m <= 2 {
		y--
	}
	era := math.Trunc(y / 400)
	yoe := y - era*400
	mm := m + 9
	if m > 2 {
		mm = m - 3
	}
	doy := math.Trunc((153*mm+2)/5) + d - 1
	doe := yoe*365 + math.Trunc(yoe/4) - math.Trunc(yoe/100) + doy
	return (era*146097+doe-719468)*86400 + h*3600 + minute*60 + second
}

// Aggregates follow 64-bit Linux mawk's integer printing range. The unsigned
// maximum rounds up in float64, but mawk clamps its rendering to that maximum.
func statusNumericText(value float64) string {
	const unsignedLimit = 18446744073709551616.0
	if value == unsignedLimit {
		return "18446744073709551615"
	}
	if value >= -9223372036854775808 && value < unsignedLimit && value == math.Trunc(value) {
		return strconv.FormatFloat(value, 'f', 0, 64)
	}
	if math.IsInf(value, 1) {
		return "inf"
	}
	if math.IsInf(value, -1) {
		return "-inf"
	}
	if math.IsNaN(value) {
		return "-nan"
	}
	return strconv.FormatFloat(value, 'g', 6, 64)
}

func statusInterval(start, end string) string {
	if start == "" || end == "" {
		return "n/a"
	}
	return statusNumericText(statusEpoch(end)-statusEpoch(start)) + "s"
}

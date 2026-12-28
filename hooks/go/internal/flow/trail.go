package flow

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
)

// trailRow is one state row with its evidence cell, read once, and the reason
// it fits no documented form, or "" when it fits one or is not a verify, waive,
// or demote row.
type trailRow struct {
	stateRow
	cell   evidenceCell
	reason string
	number int // one-based position before filtering a shared trail
}

// trail is a flow's rows as status and audit read them: each row with its cell
// and validity, plus this clone's ledger, which attests the rows written here.
//
// flow is the located flow with stored set to the store the rows were read
// from, which for the unassigned folder may differ from the store a write
// goes to. The flow's files are read in flow.stored.dir and Git runs in
// gitDir. The ledger of the common directory common is read at most once, and
// only when a method needs it, through load, so that a test can count the
// reads or give the ledger as a map. A trail is not safe for concurrent use.
type trail struct {
	flow   locatedFlow
	header string
	rows   []trailRow
	gitDir string
	common string

	load    func() map[ledgerEntry]string
	entries map[ledgerEntry]string
	loaded  bool
	events  approvalEvents

	artifacts    *artifactCache
	supersededBy []int
}

func (t *trail) artifactCache() *artifactCache {
	if t.artifacts == nil {
		t.artifacts = newArtifactCache(t.flow.stored.dir)
	}
	return t.artifacts
}

// newTrail reads rows into a trail of flow. Each row's reason comes from
// invalidRowReasons, whose merge test of every bare commit value runs in one
// Git call in gitDir, and each row's cell is parsed once.
func newTrail(flow locatedFlow, header string, rows []stateRow, gitDir, common string) *trail {
	reasons := invalidRowReasons(gitDir, rows)
	t := &trail{flow: flow, header: header, gitDir: gitDir, common: common, rows: make([]trailRow, len(rows))}
	for i, r := range rows {
		t.rows[i] = trailRow{stateRow: r, cell: reportCell(r), reason: reasons[i], number: i + 1}
	}
	t.load = func() map[ledgerEntry]string {
		return readLedger(common, flow.ledgerKey, t.events)
	}
	return t
}

// newApprovalTrail constructs a trail for approval-only checks without
// validating verify/waive/demote rows or spawning git cat-file for bare
// commit rows.
func newApprovalTrail(flow locatedFlow, rows []stateRow, gitDir, common string) *trail {
	t := &trail{flow: flow, gitDir: gitDir, common: common, rows: make([]trailRow, len(rows))}
	for i, r := range rows {
		t.rows[i] = trailRow{stateRow: r, cell: cellOf(r)}
	}
	t.load = func() map[ledgerEntry]string {
		return readLedger(common, flow.ledgerKey, t.events)
	}
	return t
}

// invalidRowReasons returns, by index, why each of rows fits no form, or ""
// for a row that fits one or is not a verify, waive, or demote row. The
// invalid: lines and the evidence that status counts read this one slice, so a row
// that a line names is exactly a row the evidence skips. Git runs in gitDir,
// as for the ancestry check. The merge test of every bare commit= value runs
// in one Git call, so the cost of status does not grow with those rows.
func invalidRowReasons(gitDir string, rows []stateRow) []string {
	reasons := make([]string, len(rows))
	var bareRows []int
	var bareValues []string
	for i, r := range rows {
		reason, bare := invalidRowReason(r)
		reasons[i] = reason
		if bare != "" {
			bareRows = append(bareRows, i)
			bareValues = append(bareValues, bare)
		}
	}
	for k, reason := range bareCommitReasons(gitDir, "commit", bareValues) {
		reasons[bareRows[k]] = reason
	}
	return reasons
}

// invalidRowReason returns why row r fits no form, or "" when it fits one or
// is not a verify, waive, or demote row. A commit-form value without a
// patch-id fits only when it names a merge, which the shape cannot show, so
// that value is returned as bare for the caller's merge test. A snapshot hash
// written with a patch-id is not resolved: the commit check reports it as a
// mismatch.
func invalidRowReason(r stateRow) (reason, bare string) {
	var err error
	switch r[3] {
	case "verify":
		var parsed verifyEvidence
		if parsed, err = parseVerify(r[4], r[5], r[7]); err == nil && parsed.form == formCommit && parsed.patchID == "" {
			return "", parsed.commit
		}
		var cell *cellError
		if errors.As(err, &cell) {
			return cell.reason, ""
		}
	case "waive":
		err = parseWaive(r[4])
	case "demote":
		err = parseDemote(r[4])
	}
	if err != nil {
		return err.Error(), ""
	}
	return "", ""
}

// openTrail locates folder and reads its state.tsv into a trail. When it
// cannot, it prints why and returns the exit code status gives for that
// failure: 2 or 4 from locateFlow, 3 for no state.tsv, 1 for one it cannot
// read. The unassigned folder is a log each clone may keep in either store, so
// its rows are read from both files and its store is the local one whenever
// that holds a file; the located flow it returns carries that store and the
// Git directory that follows from it.
func (p *program) openTrail(folder string) (locatedFlow, *trail, int) {
	loc, err := p.locateFlow(folder)
	if err != nil {
		return locatedFlow{}, nil, p.locateFailed(err)
	}
	var rows []stateRow
	events := make(approvalEvents)
	if loc.unassigned {
		var local string
		rows, local = p.unassignedRows(loc.dir, events.count)
		loc.stored, loc.gitDir = storedFolder{loc.dir, storageCommitted}, loc.dir
		if local != "" && holdsFlow(local) {
			// Git never runs in the local store, where it would answer for the
			// main checkout's HEAD.
			loc.stored, loc.gitDir = storedFolder{local, storageLocal}, p.repo.top()
		}
	}
	file := filepath.Join(loc.stored.dir, "state.tsv")
	var body []byte
	if !loc.unassigned && p.stateCache != nil {
		if cached, ok := p.stateCache[filepath.Clean(file)]; ok {
			body = cached.body
		}
	}
	if body == nil {
		if info, err := os.Stat(file); err != nil || !info.Mode().IsRegular() {
			fmt.Fprintln(p.stderr, "flow: no state.tsv in "+loc.logical)
			return locatedFlow{}, nil, 3
		}
		countStateRead(file)
		var readErr error
		body, readErr = os.ReadFile(file)
		if readErr != nil {
			fmt.Fprintf(p.stderr, "flow: cannot read %s/state.tsv: %v\n", loc.logical, readErr)
			return locatedFlow{}, nil, 1
		}
	}
	if !loc.unassigned {
		rows = parseRows(body, events.count)
	}
	t := newTrail(loc, headerLine(body), rows, loc.gitDir, p.repo.common())
	t.events = events
	return loc, t, 0
}

// smallFixTrail reads the unassigned folder's rows from both stores, as the
// lookup that found a small fix read them, into a trail whose Git runs in the
// repository root. A refusal of the folder does not stop the read: the small
// fix's audit refuses nothing, and the located flow still gives its ledger key.
func (p *program) smallFixTrail() *trail {
	top := p.repo.top()
	rows, _ := p.unassignedRows(filepath.Join(p.rootPath(top), "unassigned"), nil)
	loc, _ := p.locateFlow(p.unassignedName())
	return newTrail(loc, "", rows, top, p.repo.common())
}

// within returns a trail of the same flow that holds only rows, which are rows
// of t, with their cells and reasons as t read them, so a small fix's record
// is checked as if its rows were the whole trail. It runs no Git, and it reads
// the ledger through t, so the two read it at most once between them.
func (t *trail) within(rows []trailRow) *trail {
	return &trail{flow: t.flow, header: t.header, rows: rows, gitDir: t.gitDir, common: t.common, load: t.ledger}
}

// stateRows returns the trail's rows without their cells, for the readers
// that take plain rows.
func (t *trail) stateRows() []stateRow {
	rows := make([]stateRow, len(t.rows))
	for i, r := range t.rows {
		rows[i] = r.stateRow
	}
	return rows
}

// ledger returns the ledger's entries, read on the first call. An empty
// ledger is an answer too, so it is not read again.
func (t *trail) ledger() map[ledgerEntry]string {
	if !t.loaded {
		t.entries, t.loaded = t.load(), true
	}
	return t.entries
}

// recorded returns the latest timestamp of the ledger line of kind, target,
// and hash under the flow's ledger key, or "" when this clone holds none.
func (t *trail) recorded(kind, target, hash string) string {
	return t.ledger()[ledgerEntry{kind, t.flow.ledgerKey, target, hash}]
}

// verifySupersessions computes in one O(N) reverse pass, for each row index,
// the index of the first later valid verify row with the same target (or -1).
func (t *trail) verifySupersessions() []int {
	if t.supersededBy != nil {
		return t.supersededBy
	}
	sup := make([]int, len(t.rows))
	nextValid := make(map[string]int)
	for i := len(t.rows) - 1; i >= 0; i-- {
		sup[i] = -1
		r := t.rows[i]
		if r.stateRow[3] != "verify" {
			continue
		}
		target := r.stateRow[4]
		if r.reason == "" {
			nextValid[target] = i
		} else if idx, ok := nextValid[target]; ok {
			sup[i] = idx
		}
	}
	t.supersededBy = sup
	return sup
}

// invalidLines returns an invalid: line for each verify, waive, and demote row
// that fits no documented form, in row order and without a cap, so that every
// row a reader must skip is named.
func (t *trail) invalidLines() []string {
	var lines []string
	for i := range t.rows {
		if t.rows[i].reason != "" {
			line, _ := t.invalidLine(i)
			lines = append(lines, line)
		}
	}
	return lines
}

// invalidLine returns the invalid: line of row i, which has a reason, and
// whether a later valid row replaced it. Only a verify row can be replaced, by
// the first later valid row for the same target; a waive or demote row's
// target is what is wrong, so a corrected row names a different target.
func (t *trail) invalidLine(i int) (string, bool) {
	r := t.rows[i]
	session := r.stateRow[1]
	if session == "" {
		session = "-"
	}
	line := "invalid: " + r.stateRow[0] + " " + session + " " + r.stateRow[3] + " " + r.stateRow[4] + ": " + r.reason
	if r.stateRow[3] == "verify" {
		if idx := t.verifySupersessions()[i]; idx >= 0 {
			return line + " (superseded " + t.rows[idx].stateRow[0] + ")", true
		}
	}
	return line, false
}

// valid returns the rows that fit a form, in row order: the rows that may name
// a commit, whether or not they count for it.
func (t *trail) valid() []trailRow {
	var rows []trailRow
	for _, r := range t.rows {
		if r.reason == "" {
			rows = append(rows, r)
		}
	}
	return rows
}

// commitAttested reports whether commit row r holds the evidence flow log
// writes for a commit this clone's ledger records: one commit= value, a full
// sha a commit line of the ledger records for r's target, at most one
// patch-id=, which must be that commit's own, and slice= tags. The ledger
// records the sha alone, so a row that paired an attested sha with another
// commit's patch-id= or with a base= and head= range would otherwise account
// for commits the ledger never saw. The ledger holds full shas, so an
// abbreviated value stays unattested without a Git call; patchID runs only for
// a row the ledger already records.
func (t *trail) commitAttested(r trailRow, patchID func(string) string) bool {
	var sha, id string
	shas, ids := 0, 0
	// A bare slice, commit, or patch-id word counts as a key, so every token is read.
	for _, token := range r.cell.pairs() {
		switch token.key {
		case "commit":
			sha, shas = strings.ToLower(token.value), shas+1
		case "patch-id":
			id, ids = strings.ToLower(token.value), ids+1
		case "slice":
		default:
			return false
		}
	}
	if shas != 1 || ids > 1 || t.recorded("commit", r.stateRow[4], sha) == "" {
		return false
	}
	return id == "" || id == patchID(sha)
}

// attestedCommitSHAs returns the unique full commit SHAs that commitAttested
// would look up patch-ids for across t.rows, checking the ledger first so no
// unrecorded commit row ever triggers a Git patch-id lookup.
func (t *trail) attestedCommitSHAs() []string {
	var shas []string
	seen := make(map[string]bool)
	for _, r := range t.rows {
		if r.reason != "" || r.stateRow[3] != "commit" {
			continue
		}
		var sha, id string
		shaCount, idCount := 0, 0
		valid := true
		for _, token := range r.cell.pairs() {
			switch token.key {
			case "commit":
				sha, shaCount = strings.ToLower(token.value), shaCount+1
			case "patch-id":
				id, idCount = strings.ToLower(token.value), idCount+1
			case "slice":
			default:
				valid = false
			}
		}
		if !valid || shaCount != 1 || idCount != 1 || id == "" || seen[sha] {
			continue
		}
		if t.recorded("commit", r.stateRow[4], sha) != "" {
			seen[sha] = true
			shas = append(shas, sha)
		}
	}
	return shas
}

// accounting returns the rows that may account for a commit: those that fit a
// form and, of commit rows, only those commitAttested attests. A commit row
// exists to account for a commit, so one that arrived by merge or was written
// by hand would otherwise clear any commit it names. Such a row is dropped
// whole, so its patch-id= and ranges account for nothing either.
func (t *trail) accounting(patchID func(string) string) []trailRow {
	var rows []trailRow
	for _, r := range t.rows {
		if r.reason != "" {
			continue
		}
		if r.stateRow[3] == "commit" && !t.commitAttested(r, patchID) {
			continue
		}
		rows = append(rows, r)
	}
	return rows
}

// ignoredField names the logical row without disclosing any of its contents.
func (p *program) ignoredField(row trailRow, key string) {
	reason := "expected a whole field with an exact key and complete value"
	switch row.stateRow[3] {
	case "approve", "note", "order":
		reason = "the field is outside this event's evidence form"
	}
	fmt.Fprintf(p.stderr, "flow: row %d: ignored %s substring (%s)\n", row.number, key, reason)
}

// commitNotices shares one report's notices between accounting and mismatch
// checks. The same ignored commit can affect both.
func (p *program) commitNotices() func(trailRow, string) {
	type field struct {
		row int
		key string
	}
	seen := make(map[field]bool)
	return func(row trailRow, key string) {
		f := field{row.number, key}
		if !seen[f] {
			p.ignoredField(row, key)
			seen[f] = true
		}
	}
}

// explainUnaccounted checks the old all-value interpretation only for rows
// that now have a separate grammar. Reuse the full range for prefix uniqueness
// but report only fields that used to account for a currently open change.
// Unlike mismatch selection this includes earlier rows of the same target.
func explainUnaccounted(rows []trailRow, commits []rangeCommit, open map[string]bool, inRange func(string, string) map[string]bool, ensurePatchIDs func(), ignored func(trailRow, string)) {
	// Each row needs its own notices, but identical ranges share one Git lookup.
	ranges := make(map[[2]string]map[string]bool)
	cachedRange := func(base, head string) map[string]bool {
		key := [2]string{base, head}
		if held, ok := ranges[key]; ok {
			return held
		}
		ranges[key] = inRange(base, head)
		return ranges[key]
	}
	for _, row := range rows {
		switch row.stateRow[3] {
		case "approve", "note", "order":
		default:
			continue
		}
		old := cellOf(row.stateRow)
		for _, keys := range [][]string{{"commit"}, {"integrated"}, {"patch-id"}, {"base", "head"}} {
			if !old.hasValue(keys[0]) {
				continue
			}
			var probe trailRow
			for _, token := range old.pairs() {
				if slices.Contains(keys, token.key) {
					probe.cell.tokens = append(probe.cell.tokens, token)
				}
			}
			remaining := unnamedCommitsLazy(commits, []trailRow{probe}, func(c rangeCommit) bool {
				return open[c.sha]
			}, cachedRange, ensurePatchIDs)
			if len(remaining) < len(open) {
				for _, key := range keys {
					ignored(row, key)
				}
			}
		}
	}
}

// commitChecks returns the rows whose commit the commit check reads, in the
// order of their event and target: the latest valid row of each event and
// target whose evidence holds commit=, unless a later verdict retired it. An
// invalid row leaves the latest valid row for its target in place. The commit
// check reads these whatever the ledger holds.
func (t *trail) commitChecks(ignored func(trailRow, string)) []trailRow {
	type commitRecord struct {
		row   trailRow
		index int
	}
	// verdict is a row that turns earlier commit rows into history: every one
	// when all is set, and otherwise those that share one of its slice ids.
	type verdict struct {
		index int
		all   bool
		ids   []string
	}
	commits := make(map[string]commitRecord)
	var verdicts []verdict
	for i, r := range t.rows {
		switch r.stateRow[3] {
		case "branch":
			// A failed verdict proves nothing about the commits before it, and a
			// slice verdict speaks only for the commits of its slices.
			if r.stateRow[5] == "ok" {
				verdicts = append(verdicts, verdict{i + 1, !r.cell.has("slice"), r.cell.list("slice")})
			}
		case "release", "change":
			verdicts = append(verdicts, verdict{index: i + 1, all: true})
		}
		if r.reason == "" {
			commits[r.stateRow[3]+"\t"+r.stateRow[4]] = commitRecord{r, i + 1}
		}
	}
	// Walk the latest rows in trail order for stable diagnostics. The mismatch
	// report below retains its independent event and target ordering.
	var keys []string
	for i, row := range t.rows {
		key := row.stateRow[3] + "\t" + row.stateRow[4]
		rec := commits[key]
		if rec.index != i+1 {
			continue
		}
		// A review row's commit= pair names what the review covered, and a no-commit
		// cell quotes a command; neither claims a commit of this branch.
		if rec.row.stateRow[3] == "review" || rec.row.cell.quoted {
			continue
		}
		retired := false
		for _, v := range verdicts {
			retired = retired || v.index >= rec.index && (v.all || sharesSliceID(v.ids, rec.row.cell))
		}
		if retired {
			continue
		}
		cell := rec.row.cell
		present := cell.hasValue("commit")
		if cell.textHasValue("commit") != present || present && cell.textLast("commit") != cell.last("commit") {
			ignored(rec.row, "commit")
		}
		if present {
			if cell.textHasValue("patch-id") != cell.hasValue("patch-id") || cell.textLast("patch-id") != cell.last("patch-id") {
				ignored(rec.row, "patch-id")
			}
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	selected := make([]trailRow, len(keys))
	for i, key := range keys {
		selected[i] = commits[key].row
	}
	return selected
}

// sharesSliceID reports whether the slice= pair of cell lists one of ids.
func sharesSliceID(ids []string, cell evidenceCell) bool {
	for _, id := range cell.list("slice") {
		for _, want := range ids {
			if id == want {
				return true
			}
		}
	}
	return false
}

// waiverLines returns a waivers: line for each finding waiver that fits its
// form, in row order, saying whether this clone's ledger holds the record flow
// log writes for it. A row copied or committed in from another clone reads as
// unattested, because the ledger never leaves the clone that wrote it. The
// head is cut at an ASCII space, which agrees with the writer's split on every
// valid row.
func (t *trail) waiverLines() []string {
	var lines []string
	for _, r := range t.rows {
		if r.stateRow[3] != "waive" || r.reason != "" {
			continue
		}
		if head, _, _ := strings.Cut(r.stateRow[4], " "); head != "finding" {
			continue
		}
		state := "unattested"
		if t.recorded("waive", r.stateRow[4], "-") != "" {
			state = "attested"
		}
		date, _, _ := strings.Cut(r.stateRow[0], "T")
		lines = append(lines, "waivers: "+r.stateRow[4]+" "+date+" "+state)
	}
	return lines
}

// divergeRecords returns, in row order, every diverge row that names an entry.
func (t *trail) divergeRecords() []divergeRow {
	var found []divergeRow
	for _, r := range t.rows {
		if hash := r.cell.first("entry"); r.stateRow[3] == "diverge" && hash != "" {
			found = append(found, divergeRow{r.stateRow[4], hash})
		}
	}
	return found
}

// entryStatusLines returns the orders:, divergences: and unrecorded: lines of
// the flow. Rows name their entry by the hash of its text without the list
// marker, so an entry keeps its record when the list is renumbered or its
// marker changes, and loses it when its text changes.
func (t *trail) entryStatusLines() []string {
	cache := t.artifactCache()
	orderTargets := make(map[string][]string)
	for _, r := range t.rows {
		if hash := r.cell.first("entry"); r.stateRow[3] == "order" && hash != "" {
			orderTargets[hash] = append(orderTargets[hash], r.stateRow[4])
		}
	}
	diverged := make(map[string]bool)
	var rules []divergeRow
	for _, d := range t.divergeRecords() {
		diverged[d.hash] = true
		if d.rule() {
			rules = append(rules, d)
		}
	}
	var unrecorded []string
	// A standing order binds work only in a clone that holds its own record of
	// it, as an approval does, so the row alone does not record it.
	orders, _ := artifactEntriesCached(cache, "plan.md", standingOrdersHeading)
	ordersRecorded := 0
	for _, entry := range orders {
		recorded := false
		for _, target := range orderTargets[entry.hash] {
			recorded = recorded || t.recorded("order", target, entry.hash) != ""
		}
		if recorded {
			ordersRecorded++
		} else {
			unrecorded = append(unrecorded, "unrecorded: plan.md standing order "+strconv.Itoa(entry.number))
		}
	}
	divergencesRecorded, divergencesUnrecorded := 0, 0
	for _, artifact := range textArtifacts {
		entries, _ := artifactEntriesCached(cache, artifact, divergencesHeading)
		for _, entry := range entries {
			switch {
			case entry.reconciled:
			case diverged[entry.hash]:
				divergencesRecorded++
			default:
				divergencesUnrecorded++
				unrecorded = append(unrecorded, "unrecorded: "+artifact+" divergence "+strconv.Itoa(entry.number))
			}
		}
	}
	// A rule divergence changes how later work is checked, so it needs this
	// clone's record even after its entry is reconciled.
	for _, rule := range rules {
		if t.recorded("rule", rule.target, rule.hash) == "" {
			divergencesUnrecorded++
			unrecorded = append(unrecorded, "unrecorded: "+divergeArtifactCached(cache, rule.target)+" rule divergence "+rule.target)
		}
	}
	lines := []string{"orders: none", "divergences: none"}
	if len(orders) > 0 {
		lines[0] = "orders: " + strconv.Itoa(ordersRecorded) + " recorded, " + strconv.Itoa(len(orders)-ordersRecorded) + " unrecorded"
	}
	if divergencesRecorded+divergencesUnrecorded > 0 {
		lines[1] = "divergences: " + strconv.Itoa(divergencesRecorded) + " recorded, " + strconv.Itoa(divergencesUnrecorded) + " unrecorded"
	}
	return append(lines, unrecorded...)
}

// divergenceRecorded returns whether a row records the divergence entry of
// artifact whose hash is hash: a diverge row names that hash and targets that
// artifact. A rule divergence changes how later work is checked, so its row
// also needs this clone's ledger record, as entryStatusLines requires before
// it stops listing the rule as unrecorded.
func (t *trail) divergenceRecorded() func(artifact, hash string) bool {
	cache := t.artifactCache()
	records := t.divergeRecords()
	return func(artifact, hash string) bool {
		for _, d := range records {
			if d.hash != hash || divergeArtifactCached(cache, d.target) != artifact {
				continue
			}
			if !d.rule() || t.recorded("rule", d.target, d.hash) != "" {
				return true
			}
		}
		return false
	}
}

package flow

import (
	"os"
	"path/filepath"
)

// approvalRows indexes the latest approvals in trail order, including file
// order within a second.
// A revoke drops the approval and invalidates earlier local attestations.
func (t *trail) approvalRows() (map[string]int, map[string]string) {
	approvals := make(map[string]int)
	revoked := make(map[string]string)
	for i, tr := range t.rows {
		row := tr.stateRow
		target := row[4]
		if row[3] == "approve" && row[5] == "ok" {
			approvals[target] = i
		}
		if row[3] == "revoke" {
			delete(approvals, target)
			revoked[target] = max(revoked[target], row[0])
		}
	}
	return approvals, revoked
}

// checkApproval checks the file under the row's original hash rule. A
// matching record in the revoke's own second is not after it.
func (t *trail) checkApproval(dir, target, key, want, revoked string) (state, current string, body []byte) {
	if key == "text" {
		current, body = t.artifactCache().textHashAndBytes(target)
	} else {
		current, body = blobAndBytes(dir, t.flow.stored.dir, t.flow.dir, target)
	}
	if current == "" || current != want {
		return "stale", current, body
	}
	if t.recorded("approve", target, want) <= revoked {
		return "unconfirmed here", current, body
	}
	return "current", current, body
}

// Matching content alone cannot establish when an approval occurred.
// A historical source may have been renewed since the plan was approved.
// For the plan itself only the latest local receipt can set the cutoff.
func (t *trail) approvalConfirmed(index int, revoked string) bool {
	tr := t.rows[index]
	_, hash := tr.cell.approved()
	r := tr.stateRow
	if hash == "" || r[0] <= revoked {
		return false
	}
	latest := t.recorded("approve", r[4], hash)
	counts := t.events[approvalEvent{r[4], hash, r[0]}]
	return counts.writes > 0 && counts.receipts == counts.writes &&
		(r[4] != "plan.md" || r[0] == latest)
}

// derivedFrom reads only the single-field opening header. A valid source-free
// document returns an empty name with ok true. A legacy design is a source
// for an existing spec or plan, never a link in the full approval chain.
func derivedFrom(artifact string, body []byte) (source string, ok bool) {
	return derivedFromLines(artifact, artifactLines(body))
}

func derivedFromLines(artifact string, lines []artifactLine) (source string, ok bool) {
	if len(lines) == 0 || string(lines[0].text) != "---" {
		return "", artifact == "intent.md"
	}
	if len(lines) < 3 || string(lines[2].text) != "---" {
		return "", false
	}
	switch string(lines[1].text) {
	case "derived-from: none":
		return "", true
	case "derived-from: [intent.md]":
		return "intent.md", artifact == "spec.md" || artifact == "plan.md"
	case "derived-from: [spec.md]":
		return "spec.md", artifact == "plan.md"
	case "derived-from: [design.md]":
		return "design.md", artifact == "spec.md" || artifact == "plan.md"
	}
	return "", false
}

func regularSibling(dir, target string) bool {
	info, err := os.Lstat(filepath.Join(dir, target))
	return err == nil && info.Mode().IsRegular()
}

// approvalCheck keeps status and readiness on the same file revision.
type approvalCheck struct {
	target, date              string
	key, want, state, current string
	body                      []byte
	pointer                   string
	prior                     []byte // Verified history behind a stale plan's pointer.
}

// An approval or revocation survives removal of the plan itself.
func (t *trail) hasPlanHistory() bool {
	for _, tr := range t.rows {
		r := tr.stateRow
		if r[4] == "plan.md" && (r[3] == "approve" || r[3] == "revoke") {
			return true
		}
	}
	return false
}

// planReadiness reports evidence only. A comparison still needs a scope
// review. Its second result supplies the action on a stale plan diagnostic.
func (t *trail) planReadiness(repo *repoView, approvals map[string]int, revoked map[string]string, checked map[string]approvalCheck) (state, advice string) {
	const plan = "plan.md"
	const exact = "Review it, then approve it again; execute will not start until you do."
	dir := t.flow.stored.dir
	index, approved := approvals[plan]
	if !approved {
		if _, err := os.Lstat(filepath.Join(dir, plan)); os.IsNotExist(err) && !t.hasPlanHistory() {
			return "", ""
		}
		return "blocked", ""
	}
	p := checked[plan]
	if p.current == "" || !regularSibling(dir, plan) {
		return "blocked", "Restore a readable plan.md first."
	}
	// An older receipt for the same hash can confirm the text for status.
	// Only a confirmed event can set the cutoff for governing source changes.
	if !t.approvalConfirmed(index, revoked[plan]) {
		return "blocked", exact
	}
	derivedOf := func(artifact string, a approvalCheck) (string, bool) {
		if a.key == "text" {
			if lines, ok := t.artifactCache().linesOf(artifact); ok {
				return derivedFromLines(artifact, lines)
			}
		}
		return derivedFrom(artifact, a.body)
	}
	source, ok := derivedOf(plan, p)
	if !ok {
		return "blocked", exact
	}
	later, full := false, false
	for source != "" {
		if !regularSibling(dir, source) {
			return "blocked", "Resolve " + source + " first."
		}
		if source == "design.md" {
			// A legacy design is a sibling input without an approval gate.
			break
		}
		if source == "intent.md" && !full {
			// A direct link predates the intent approval gate. A spec's
			// governing intent must still carry a current approval.
			if !fiveSectionIntent(t.artifactCache()) {
				return "blocked", "Resolve intent.md first."
			}
			break
		}
		a := checked[source]
		if a.state != "current" || !t.approvalConfirmed(approvals[source], revoked[source]) {
			return "blocked", "Resolve " + source + " first."
		}
		next, valid := derivedOf(source, a)
		if !valid {
			return "blocked", "Resolve " + source + " first."
		}
		later = later || approvals[source] > index
		full = full || source == "spec.md" && next == "intent.md"
		source = next
	}
	if p.state == "current" && !later {
		return "current", ""
	}
	if full && t.originalPlanSources(repo, index, revoked[plan], p, checked["spec.md"]) {
		return "compare", "Compare the plan with the approved scope before proceeding."
	}
	return "blocked", exact
}

func fiveSectionIntent(cache *artifactCache) bool {
	lines, ok := cache.linesOf("intent.md")
	if !ok {
		return false
	}
	if _, ok := derivedFromLines("intent.md", lines); !ok {
		return false
	}
	sections := []string{"## Problem", "## Outcome", "## Constraints", "## Decisions", "## Open questions"}
	for _, line := range lines {
		if !line.section || string(line.text) == divergencesHeading {
			continue
		}
		if len(sections) == 0 || string(line.text) != sections[0] {
			return false
		}
		sections = sections[1:]
	}
	return len(sections) == 0
}

// Older approvals and interrupted ledger writes can lack a plan-source
// record. In that case both links must come from verified original copies.
func (t *trail) originalPlanSources(repo *repoView, index int, revoked string, plan, spec approvalCheck) bool {
	if plan.key == "text" && t.recorded("plan-source", "plan.md", plan.want) > revoked {
		return true
	}
	body := plan.prior
	if plan.state == "current" {
		body = plan.body
	}
	if source, ok := derivedFrom("plan.md", body); !ok || source != "spec.md" {
		return false
	}

	// The governing spec is the last unrevoked approval before this plan,
	// even when a replacement shares its timestamp.
	before := trail{rows: t.rows[:index]}
	approvals, revocations := before.approvalRows()
	i, found := approvals["spec.md"]
	if !found {
		return false
	}
	key, want := t.rows[i].cell.approved()
	if !t.approvalConfirmed(i, revocations["spec.md"]) {
		return false
	}
	body = spec.body
	match := key == spec.key && want == spec.current
	if key != spec.key {
		match = matchesApproval(repo.dir, t.flow.dir, "spec.md", key, want, body)
	}
	if !match {
		_, body = approvedPointer(repo, t.flow, "spec.md", key, want)
	}
	source, ok := derivedFrom("spec.md", body)
	return ok && source == "intent.md"
}

// hasPlanSources checks the guarded plan bytes, not a later copy. Require
// the ordinary approval to be readable in this clone before adding proof of
// its source chain, even when the ledger append reported success.
func (p *program) hasPlanSources(loc locatedFlow, plan []byte, hash string) bool {
	source, ok := derivedFrom("plan.md", plan)
	dir := loc.stored.dir
	if !ok || source != "spec.md" || !regularSibling(dir, "plan.md") {
		return false
	}
	events := make(approvalEvents)
	rows := readRows(filepath.Join(dir, "state.tsv"), events.count)
	t := newApprovalTrail(loc, rows, loc.gitDir, p.repo.common())
	t.events = events
	approvals, revoked := t.approvalRows()
	planIndex, found := approvals["plan.md"]
	if !found || t.rows[planIndex].stateRow[7] != "text="+hash || !t.approvalConfirmed(planIndex, revoked["plan.md"]) {
		return false
	}
	for _, target := range []string{"spec.md", "intent.md"} {
		index, found := approvals[target]
		if !found || index >= planIndex || !regularSibling(dir, target) {
			return false
		}
		key, want := t.rows[index].cell.approved()
		state, _, body := t.checkApproval(p.dir, target, key, want, revoked[target])
		if state != "current" || !t.approvalConfirmed(index, revoked[target]) {
			return false
		}
		source, ok = derivedFrom(target, body)
		if !ok || (target == "spec.md" && source != "intent.md") {
			return false
		}
	}
	return true
}

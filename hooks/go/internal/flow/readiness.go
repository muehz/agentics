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
		current, body = textHashAndBytes(t.flow.stored.dir, target)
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

// derivedFrom reads only the single-field opening header. A valid source-free
// document returns an empty name with ok true. A legacy design is a source
// for an existing spec or plan, never a link in the full approval chain.
func derivedFrom(artifact string, body []byte) (source string, ok bool) {
	lines := artifactLines(body)
	if string(lines[0].text) != "---" {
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

// hasPlanSources checks the guarded plan bytes, not a later copy. Require
// the ordinary approval to be readable in this clone before adding proof of
// its source chain, even when the ledger append reported success.
func (p *program) hasPlanSources(loc locatedFlow, plan []byte, hash string) bool {
	source, ok := derivedFrom("plan.md", plan)
	dir := loc.stored.dir
	if !ok || source != "spec.md" || !regularSibling(dir, "plan.md") {
		return false
	}
	rows := rowsOf(filepath.Join(dir, "state.tsv"))
	t := newTrail(loc, "", rows, loc.gitDir, p.repo.common())
	approvals, revoked := t.approvalRows()
	planIndex, found := approvals["plan.md"]
	if !found || t.rows[planIndex].stateRow[7] != "text="+hash || t.recorded("approve", "plan.md", hash) <= revoked["plan.md"] {
		return false
	}
	for _, target := range []string{"spec.md", "intent.md"} {
		index, found := approvals[target]
		if !found || index >= planIndex || !regularSibling(dir, target) {
			return false
		}
		key, want := t.rows[index].cell.approved()
		state, _, body := t.checkApproval(p.dir, target, key, want, revoked[target])
		if state != "current" {
			return false
		}
		source, ok = derivedFrom(target, body)
		if !ok || (target == "spec.md" && source != "intent.md") {
			return false
		}
	}
	return true
}

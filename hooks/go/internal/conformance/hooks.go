// Package conformance audits agentics's hook engine: the dispatcher's ASCII-only
// requirement, the provider hook configs (RunSchema), the hooks/go module's
// hygiene gates (RunModuleGates), and the committed-binary staleness guard
// (RunFreshness). The committed agx launcher bin/agx.exe goes through the
// same reproducibility gates as the hook binaries, and the freshness area
// also enforces the bin-launchers rule on bin/.
//
// Audit composes those areas and returns a versioned per-area inventory that
// keeps the findings gathered before an operational error. When every area
// completes, it drops the rebuild findings that a stale embedded source digest
// already explains; after an operational error it returns the raw findings.
// Probing live provider CLIs is not done here.
package conformance

import (
	"path/filepath"
	"slices"
	"sync"

	"github.com/muehz/agentics/hooks/go/internal/hookbuild"
	"github.com/muehz/agentics/hooks/go/internal/hookprovenance"
)

// AuditArea is one ordered part of a hook audit.
type AuditArea struct {
	Name     string    `json:"name"`
	Failures []Failure `json:"failures"`
	Error    *string   `json:"error"`
}

// Failure is one rule violation found in the audited checkout. An audit area
// reports two different things, and the split between them is load-bearing:
// the failures it returns mean the checkout violates rules, and an error means
// the area could not audit at all (I/O failure, missing toolchain, malformed
// input it cannot classify). Never fold an audit error into a failure or the
// reverse: a guard that errors instead of failing can be silently skipped, and
// one that fails instead of erroring blames the checkout for the auditor's own
// problems. Rule identifiers are stable kebab-case strings, unique within an
// area. The JSON tags are the keys the TypeScript conformance reads.
type Failure struct {
	// Rule is the stable kebab-case identifier of the rule that fired.
	Rule string `json:"rule"`
	// Path is the repo-relative file or directory the violation is in; empty
	// for repo-level rules.
	Path string `json:"path"`
	// Message says what is wrong and, where knowable, how to fix it.
	Message string `json:"message"`

	// Only a successful pinned comparison can populate this. A read
	// error has the same rule and path but proves no digest difference.
	mismatch *SourceMismatch
}

// SourceMismatch records a pinned runtime build that differs from the audited build record.
type SourceMismatch struct {
	Asset    string `json:"asset"`
	Expected string `json:"expected"`
	Observed string `json:"observed"`
}

// AuditResult is the versioned hook audit inventory.
type AuditResult struct {
	Version int         `json:"version"`
	Areas   []AuditArea `json:"areas"`
	// Mismatch survives diagnostic deduplication, even if all binaries are stale.
	Mismatch *SourceMismatch `json:"mismatch,omitempty"`
}

// AuditOptions adjusts which gates Audit runs.
type AuditOptions struct {
	// SkipTests leaves the module-test and module-coverage-floor gates out of
	// the module area. Every other gate still runs, and the result keeps
	// version 1.
	SkipTests bool
	// SourceOnly rejects staged native executables and verifies the artifacts
	// built in scratch storage independently of local build outputs.
	SourceOnly bool
}

// auditShared computes the digest, toolchain pin and build record findings
// once per audit. Only freshness reads the shipped record.
type auditShared struct {
	hooksDir string

	digestOnce sync.Once
	digest     string
	digestErr  error

	pinOnce sync.Once
	pin     string
	pinErr  error

	manifestOnce     sync.Once
	manifest         hookprovenance.Manifest
	manifestFailures []Failure
}

func newAuditShared(repoRoot string) *auditShared {
	return &auditShared{hooksDir: filepath.Join(repoRoot, engineRel)}
}

func (s *auditShared) sourceDigest() (string, error) {
	s.digestOnce.Do(func() {
		s.digest, s.digestErr = hookprovenance.SourceDigest(s.hooksDir)
	})
	return s.digest, s.digestErr
}

func (s *auditShared) pinnedToolchain() (string, error) {
	s.pinOnce.Do(func() {
		s.pin, s.pinErr = hookprovenance.PinnedToolchain(s.hooksDir)
	})
	return s.pin, s.pinErr
}

// buildManifest shares one snapshot of the source checksums and their
// findings. Standalone gates read the same record without a cache.
func buildManifest(repoRoot string, shared *auditShared) ([]Failure, hookprovenance.Manifest) {
	if shared == nil {
		return manifestFindings(repoRoot, buildManifestRel)
	}
	shared.manifestOnce.Do(func() {
		shared.manifestFailures, shared.manifest = manifestFindings(repoRoot, buildManifestRel)
	})
	return shared.manifestFailures, shared.manifest
}

const notRunPriorError = "not-run: prior operational error"

// Audit runs the ordered areas, retaining findings even if an area errors.
func Audit(repoRoot string, options AuditOptions) (AuditResult, error) {
	run := auditSequential
	if usingDefaultHookAreas() {
		run = auditDefault
	}
	result, err := run(repoRoot, options)
	all := collectAreaFailures(result.Areas)
	// checkBuildContract assembles findings in contract order regardless
	// of which cross-compile finishes first. Capture before filtering.
	for _, f := range all {
		if f.mismatch != nil {
			result.Mismatch = f.mismatch
			break
		}
	}
	if err == nil {
		applyDedupeStaleRebuild(&result, all)
	}
	return result, err
}

func usingDefaultHookAreas() bool {
	if len(hookAreas) != 4 {
		return false
	}
	for _, area := range hookAreas {
		if !area.builtin {
			return false
		}
	}
	return true
}

func auditSequential(repoRoot string, options AuditOptions) (AuditResult, error) {
	result := AuditResult{Version: 1}
	var auditErr error
	for _, area := range hookAreas {
		entry := AuditArea{Name: area.name, Failures: []Failure{}}
		if auditErr != nil {
			message := notRunPriorError
			entry.Error = &message
		} else {
			found, err := area.run(repoRoot, options)
			entry.Failures = append(entry.Failures, found...)
			if err != nil {
				auditErr = err
				message := err.Error()
				entry.Error = &message
			}
		}
		result.Areas = append(result.Areas, entry)
	}
	return result, auditErr
}

// auditDefault executes the four built-in areas concurrently while preserving
// the security pre-gate (checkTrackedNative before any Go command under
// SourceOnly), exact area/failure ordering, and prior-operational-error
// short-circuiting.
func auditDefault(repoRoot string, options AuditOptions) (AuditResult, error) {
	result := AuditResult{
		Version: 1,
		Areas: []AuditArea{
			{Name: "ascii", Failures: []Failure{}},
			{Name: "schema", Failures: []Failure{}},
			{Name: "module", Failures: []Failure{}},
			{Name: "freshness", Failures: []Failure{}},
		},
	}
	markNotRun := func(from int) {
		for i := from; i < len(result.Areas); i++ {
			msg := notRunPriorError
			result.Areas[i].Error = &msg
		}
	}

	// Phase 1: read-only file checks and (when SourceOnly) the Git index scan.
	// No command from the audited module runs until checkTrackedNative clears.
	var asciiFound, schemaFound, trackedFound []Failure
	var asciiErr, schemaErr, trackedErr error
	var phase1 sync.WaitGroup
	phase1.Add(2)
	go func() {
		defer phase1.Done()
		asciiFound, asciiErr = runASCII(repoRoot)
	}()
	go func() {
		defer phase1.Done()
		schemaFound, schemaErr = RunSchema(repoRoot)
	}()
	if options.SourceOnly {
		phase1.Add(1)
		go func() {
			defer phase1.Done()
			trackedFound, trackedErr = checkTrackedNative(repoRoot)
		}()
	}
	phase1.Wait()

	result.Areas[0].Failures = append(result.Areas[0].Failures, asciiFound...)
	if asciiErr != nil {
		msg := asciiErr.Error()
		result.Areas[0].Error = &msg
		markNotRun(1)
		return result, asciiErr
	}
	result.Areas[1].Failures = append(result.Areas[1].Failures, schemaFound...)
	if schemaErr != nil {
		msg := schemaErr.Error()
		result.Areas[1].Error = &msg
		markNotRun(2)
		return result, schemaErr
	}

	shared := newAuditShared(repoRoot)
	if options.SourceOnly && (trackedErr != nil || len(trackedFound) != 0) {
		result.Areas[2].Failures = append(result.Areas[2].Failures, trackedFound...)
		if trackedErr != nil {
			msg := trackedErr.Error()
			result.Areas[2].Error = &msg
			markNotRun(3)
			return result, trackedErr
		}
		// Module gates stopped cleanly on tracked-native findings; freshness
		// still runs with SourceOnly=true (which never returns an error) and
		// reads no Go module files.
		freshFound, _ := runFreshnessWithShared(repoRoot, true, shared)
		result.Areas[3].Failures = append(result.Areas[3].Failures, freshFound...)
		return result, nil
	}

	// Validate module preconditions before launching freshness so a missing
	// hooks/go directory or toolchain short-circuits freshness cleanly.
	hooksDir, goBin, gofmtBin, preErr := resolveModuleTools(repoRoot)
	if preErr != nil {
		msg := preErr.Error()
		result.Areas[2].Error = &msg
		markNotRun(3)
		return result, preErr
	}

	// Phase 2: run module gates and freshness concurrently, sharing one
	// SourceDigest, PinnedToolchain, and Manifest.
	var modFound, freshFound []Failure
	var modErr, freshErr error
	var phase2 sync.WaitGroup
	phase2.Add(2)
	go func() {
		defer phase2.Done()
		modFound, modErr = runModuleGatesResolved(repoRoot, hooksDir, goBin, gofmtBin, options, shared)
	}()
	go func() {
		defer phase2.Done()
		freshFound, freshErr = runFreshnessWithShared(repoRoot, options.SourceOnly, shared)
	}()
	phase2.Wait()

	result.Areas[2].Failures = append(result.Areas[2].Failures, modFound...)
	if modErr != nil {
		msg := modErr.Error()
		result.Areas[2].Error = &msg
		markNotRun(3)
		return result, modErr
	}
	result.Areas[3].Failures = append(result.Areas[3].Failures, freshFound...)
	if freshErr != nil {
		msg := freshErr.Error()
		result.Areas[3].Error = &msg
		return result, freshErr
	}
	return result, nil
}

func collectAreaFailures(areas []AuditArea) []Failure {
	var all []Failure
	for _, a := range areas {
		all = append(all, a.Failures...)
	}
	return all
}

func applyDedupeStaleRebuild(result *AuditResult, all []Failure) {
	kept := dedupeStaleRebuild(all, hookbuild.ContractBinaries)
	counts := make(map[Failure]int, len(kept))
	for _, f := range kept {
		counts[f]++
	}
	for i := range result.Areas {
		result.Areas[i].Failures = slices.DeleteFunc(result.Areas[i].Failures, func(f Failure) bool {
			if counts[f] == 0 {
				return true
			}
			counts[f]--
			return false
		})
	}
}

// runFunc is one audit area. It returns the rule violations found in the
// checkout at repoRoot, or an error when the area could not audit it; see
// Failure for why the two are never interchangeable. options is the audit's
// own, so each area decides which of its gates to leave out.
type runFunc func(repoRoot string, options AuditOptions) ([]Failure, error)

type hookArea struct {
	name    string
	run     runFunc
	builtin bool
}

// hookAreas is the audit's order: ASCII text, config schema, module gates,
// then freshness. Freshness must see the committed hooks/bin and bin/agx.exe
// before any rebuild overwrites them, and that holds structurally:
// RunModuleGates builds into a temp dir and never touches either. Module gates
// also compare every fresh build against the hooks/BUILD-SHA256SUMS manifest entry,
// the same artifact RunFreshness checks, so a source/manifest disagreement is
// caught even when hooks/bin holds no committed binary. So the order matters
// only for cheap-first reporting, not for correctness.
var hookAreas = []hookArea{
	{name: "ascii", builtin: true, run: func(root string, _ AuditOptions) ([]Failure, error) { return runASCII(root) }},
	{name: "schema", builtin: true, run: func(root string, _ AuditOptions) ([]Failure, error) { return RunSchema(root) }},
	{name: "module", builtin: true, run: func(root string, options AuditOptions) ([]Failure, error) {
		return runModuleGates(root, options)
	}},
	{name: "freshness", builtin: true, run: func(root string, options AuditOptions) ([]Failure, error) {
		return runFreshness(root, options.SourceOnly)
	}},
}

// dedupeStaleRebuild drops the rebuild-comparison findings a stale embedded
// source digest already explains, per binary — not per rule. A stale digest
// on binary X makes checkBuildContract's rebuild comparison for X fail for
// the identical reason RunFreshness already reported
// (module-rebuild-mismatch, Path "hooks/bin/X"): both point at the same fix
// (make -C hooks/go build-all), so the redundant one is dropped. A finding on
// a binary whose digest is FRESH always stands: the digest cannot explain
// it, so it may be a genuine tamper the maintainer must see before a rebuild
// silently overwrites the evidence. The launcher follows the same rule: both
// findings on it carry Path bin/agx.exe, so its stale stamp drops its own
// rebuild mismatch and nothing else.
//
// module-rebuild-manifest is not per-binary — its Path is always
// hooks/BUILD-SHA256SUMS — so it is dropped only when EVERY contract binary's
// digest is stale. With even one binary fresh, that binary's own mismatch
// could be the sole cause of the manifest disagreement, so the manifest
// finding stays until every stale binary is accounted for.
func dedupeStaleRebuild(failures []Failure, binaries []string) []Failure {
	stale := make(map[string]bool, len(binaries))
	for _, f := range failures {
		if f.Rule == "freshness-stale-digest" {
			stale[f.Path] = true
		}
	}
	if len(stale) == 0 {
		return failures
	}
	allStale := true
	for _, name := range binaries {
		if !stale["hooks/bin/"+name] {
			allStale = false
			break
		}
	}
	return slices.DeleteFunc(failures, func(f Failure) bool {
		switch f.Rule {
		case "module-rebuild-mismatch":
			return stale[f.Path]
		case "module-rebuild-manifest":
			return allStale
		default:
			return false
		}
	})
}

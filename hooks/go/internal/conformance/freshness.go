package conformance

import (
	"bytes"
	"crypto/sha256"
	"debug/buildinfo"
	"encoding/hex"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"sync"

	"github.com/muehz/agentics/hooks/go/internal/hookbuild"
	"github.com/muehz/agentics/hooks/go/internal/hookprovenance"
)

var digestStampPrefix = []byte("agentics-src-")

const (
	digestHexLen   = 64
	digestStampLen = len("agentics-src-") + digestHexLen
)

// findDigestStamp locates the first "agentics-src-<64 lowercase hex>" stamp
// in data and returns its [start, end] offsets, or (0, 0, false) when absent.
// Scanning with bytes.Index leverages Go's SIMD substring search while keeping
// the exact semantics of `agentics-src-[0-9a-f]{64}`.
func findDigestStamp(data []byte) (start, end int, ok bool) {
	offset := 0
	for len(data)-offset >= digestStampLen {
		idx := bytes.Index(data[offset:], digestStampPrefix)
		if idx < 0 {
			return 0, 0, false
		}
		pos := offset + idx
		hexStart := pos + len(digestStampPrefix)
		hexEnd := hexStart + digestHexLen
		if hexEnd > len(data) {
			return 0, 0, false
		}
		if isLowerHex64(data[hexStart:hexEnd]) {
			return pos, hexEnd, true
		}
		// "agentics-src-" has no non-trivial prefix/suffix overlap, so no
		// valid stamp can begin inside [pos+1, pos+len(digestStampPrefix)-1].
		offset = hexStart
	}
	return 0, 0, false
}

func isLowerHex64(b []byte) bool {
	if len(b) != digestHexLen {
		return false
	}
	for _, c := range b {
		if !('0' <= c && c <= '9' || 'a' <= c && c <= 'f') {
			return false
		}
	}
	return true
}

// RunFreshness is the staleness guard for the committed hook binaries in
// hooks/bin/ and the committed agx launcher bin/agx.exe. It is a PROVENANCE
// check: it reads bytes and executes nothing, so it covers all six platform
// binaries equally — including the five this host cannot run, and on a host
// with no contract target at all.
//
// It first applies the bin-launchers rule (checkBinLaunchers): bin/ holds
// exactly agx and agx.exe, bin/agx has no CR byte, and .gitattributes marks
// bin/agx.exe binary. Those findings are returned even when the source
// digest later cannot be computed.
//
// Three verdicts per committed hook binary; the launcher gets the first two
// with Path bin/agx.exe, and no manifest verdict because nothing downloads it:
//
//   - source — the binary must embed the digest of the checked-out source the
//     binaries are built from (stamped at link time by hooks/go/Makefile from
//     cmd/sourcedigest, which prints hookprovenance.SourceDigest). The digest
//     skips _test.go files and the directories hooks/go/digest-exclude names,
//     whose code ships in no hook binary, so an edit confined to them leaves
//     the binaries current. A binary built from any other revision of the
//     covered source cannot carry the current digest.
//
//   - toolchain — the Go version the linker recorded in the binary's build
//     info must satisfy the version hooks/go/go.mod pins. This is the one
//     drift the digest cannot see: identical source built by a different
//     toolchain digests identically, and could still behave differently.
//
//   - manifest — hooks/SHA256SUMS must record the binary's SHA-256.
//     run-hook.cmd checks a downloaded binary against that file before it
//     runs one, so a stale entry makes the dispatcher discard the very
//     bytes the release ships.
//
// A binary that is not committed is not a finding; the manifest is checked
// either way.
func RunFreshness(repoRoot string) ([]Failure, error) {
	return runFreshness(repoRoot, false)
}

func runFreshness(repoRoot string, sourceOnly bool) ([]Failure, error) {
	return runFreshnessWithShared(repoRoot, sourceOnly, nil)
}

func runFreshnessWithShared(repoRoot string, sourceOnly bool, shared *auditShared) ([]Failure, error) {
	// The bin-launchers checks read only files, so they run first and their
	// findings survive a source digest that cannot be computed.
	failures := checkBinLaunchers(repoRoot, sourceOnly)
	// Two directories, two audiences: the Go module that BUILDS the binary is
	// maintainer-facing and lives at the repo root, while the binaries it
	// produces are part of the plugin a consumer installs and stay in hooks/.
	hooksDir := filepath.Join(repoRoot, engineRel)
	binDir := filepath.Join(repoRoot, "hooks", "bin")

	// The manifest is the anchor whether or not binaries are committed:
	// run-hook.cmd verifies every download against it.
	manifestFailures, manifest := manifestFindingsWithShared(filepath.Join(repoRoot, "hooks", "SHA256SUMS"), shared)
	failures = append(failures, manifestFailures...)

	if sourceOnly {
		return failures, nil
	}

	// Read committed hook binaries and the launcher once each in parallel so
	// stamp, buildinfo, and manifest hashing never reopen the same artifact.
	type committedFile struct {
		data []byte
		err  error
	}
	nBin := len(hookbuild.ContractBinaries)
	files := make([]committedFile, nBin+1)
	var readWG sync.WaitGroup
	for i, name := range hookbuild.ContractBinaries {
		readWG.Add(1)
		go func(i int, path string) {
			defer readWG.Done()
			data, err := os.ReadFile(path)
			files[i] = committedFile{data: data, err: err}
		}(i, filepath.Join(binDir, name))
	}
	launcherPath := filepath.Join(repoRoot, filepath.FromSlash(hookbuild.LauncherOutput))
	readWG.Add(1)
	go func() {
		defer readWG.Done()
		data, err := os.ReadFile(launcherPath)
		files[nBin] = committedFile{data: data, err: err}
	}()
	readWG.Wait()

	// The digest is computed once, on the first committed binary, so a
	// checkout with none never needs a readable module. Preserve the exact
	// pre-provenance unreadable findings in contract order before returning
	// any provenance error.
	var digest, pin string
	provenance := func() error {
		if digest != "" {
			return nil
		}
		var d, p string
		var err error
		if shared != nil {
			d, err = shared.sourceDigest()
		} else {
			d, err = hookprovenance.SourceDigest(hooksDir)
		}
		if err != nil {
			return fmt.Errorf("freshness: could not compute the source digest: %w", err)
		}
		if shared != nil {
			p, err = shared.pinnedToolchain()
		} else {
			p, err = hookprovenance.PinnedToolchain(hooksDir)
		}
		if err != nil {
			return fmt.Errorf("freshness: %w", err)
		}
		digest, pin = d, p
		return nil
	}

	perSlot := make([][]Failure, nBin+1)
	var readable []int
	for i, name := range hookbuild.ContractBinaries {
		f := files[i]
		if os.IsNotExist(f.err) {
			// Not committed: the dispatcher fetches it and checks it against
			// the manifest above.
			continue
		}
		if f.err != nil {
			perSlot[i] = []Failure{{Rule: "freshness-manifest", Path: "hooks/bin/" + name, Message: fmt.Sprintf("unreadable: %v", f.err)}}
			continue
		}
		if err := provenance(); err != nil {
			for j := range i {
				failures = append(failures, perSlot[j]...)
			}
			return failures, err
		}
		readable = append(readable, i)
	}
	// The launcher gets the source and toolchain verdicts but no manifest
	// verdict: nothing downloads it, so hooks/SHA256SUMS does not list it. A
	// missing or unreadable launcher is bin-launchers' finding.
	launcherReadable := files[nBin].err == nil
	if launcherReadable {
		if err := provenance(); err != nil {
			for j := range nBin {
				failures = append(failures, perSlot[j]...)
			}
			return failures, err
		}
	}

	var checkWG sync.WaitGroup
	for _, i := range readable {
		checkWG.Add(1)
		go func(i int) {
			defer checkWG.Done()
			name := hookbuild.ContractBinaries[i]
			rel := "hooks/bin/" + name
			data := files[i].data
			var found []Failure
			found = append(found, checkSourceStamp(rel, data, digest)...)
			found = append(found, checkToolchainStamp(rel, data, pin)...)
			// A missing entry is checkManifestRoster's finding; report it once.
			if _, ok := manifest.Hash("bin/" + name); ok {
				found = append(found, checkManifestEntry(name, data, manifest)...)
			}
			perSlot[i] = found
		}(i)
	}
	if launcherReadable {
		checkWG.Add(1)
		go func() {
			defer checkWG.Done()
			data := files[nBin].data
			var found []Failure
			found = append(found, checkSourceStamp(hookbuild.LauncherOutput, data, digest)...)
			found = append(found, checkToolchainStamp(hookbuild.LauncherOutput, data, pin)...)
			perSlot[nBin] = found
		}()
	}
	checkWG.Wait()

	for _, slot := range perSlot {
		failures = append(failures, slot...)
	}
	return failures, nil
}

// manifestFindings reads the manifest once and returns its findings with the
// Manifest the per-binary hash checks use. A manifest that cannot be read, or
// that vouches for nothing, yields the single failure and the zero Manifest,
// so no binary is checked against hashes the dispatcher would not trust.
// Otherwise the roster findings come first, then one per faulted line in line
// order, as the legacy reading reports them.
func manifestFindings(path string) ([]Failure, hookprovenance.Manifest) {
	return manifestFindingsWithShared(path, nil)
}

func manifestFindingsWithShared(path string, shared *auditShared) ([]Failure, hookprovenance.Manifest) {
	var manifest hookprovenance.Manifest
	var err error
	if shared != nil {
		manifest, err = shared.loadManifest()
	} else {
		manifest, err = hookprovenance.LoadManifest(path)
	}
	if err == nil {
		err = manifest.Unusable()
	}
	if err != nil {
		return []Failure{{Rule: "freshness-manifest", Path: manifestRel,
			Message: fmt.Sprintf("%v — run-hook.cmd cannot verify a downloaded binary without it (make -C hooks/go build-all)", err)}}, hookprovenance.Manifest{}
	}
	entries := make(map[string]string, len(manifest.Paths()))
	for _, p := range manifest.Paths() {
		entries[p], _ = manifest.Hash(p)
	}
	failures := checkManifestRoster(entries)
	for _, fault := range manifest.Faults() {
		var message string
		switch fault.Kind {
		case hookprovenance.FaultBlank, hookprovenance.FaultFieldCount:
			message = fmt.Sprintf("malformed line %d — each line is \"<sha256>  bin/<name>\" (make -C hooks/go build-all)", fault.Line)
		case hookprovenance.FaultHashNotHex, hookprovenance.FaultHashNotLower:
			message = fmt.Sprintf("bad hash on line %d — each hash is 64 lowercase hex characters (make -C hooks/go build-all)", fault.Line)
		case hookprovenance.FaultDuplicate:
			message = fmt.Sprintf("duplicate entry %s — run-hook.cmd reads only the first (make -C hooks/go build-all)", fault.Path)
		default:
			continue
		}
		failures = append(failures, Failure{Rule: "freshness-manifest", Path: manifestRel, Message: message})
	}
	return failures, manifest
}

// checkManifestRoster requires exactly the six contract entries: a missing
// one leaves run-hook.cmd unable to verify that platform's download, and an
// extra one is a hand edit build-all never writes.
func checkManifestRoster(manifest map[string]string) []Failure {
	var failures []Failure
	contract := make(map[string]struct{}, len(hookbuild.ContractBinaries))
	for _, name := range hookbuild.ContractBinaries {
		contract["bin/"+name] = struct{}{}
		if _, ok := manifest["bin/"+name]; !ok {
			failures = append(failures, Failure{
				Rule: "freshness-manifest", Path: manifestRel,
				Message: fmt.Sprintf("no entry for bin/%s — run-hook.cmd cannot verify a downloaded %s (make -C hooks/go build-all)", name, name),
			})
		}
	}
	var extra []string
	for key := range manifest {
		if _, ok := contract[key]; !ok {
			extra = append(extra, key)
		}
	}
	sort.Strings(extra)
	for _, key := range extra {
		failures = append(failures, Failure{
			Rule: "freshness-manifest", Path: manifestRel,
			Message: fmt.Sprintf("unexpected entry %s — the manifest lists only the six contract binaries (make -C hooks/go build-all)", key),
		})
	}
	return failures
}

// manifestRel is the repo-relative checksum manifest run-hook.cmd reads. It
// sits beside the dispatcher rather than in bin/ so a checkout that ships no
// binaries still carries it.
const manifestRel = "hooks/SHA256SUMS"

// checkManifestEntry compares a committed binary's SHA-256 with the manifest
// entry the dispatcher would check a download against.
func checkManifestEntry(name string, data []byte, manifest hookprovenance.Manifest) []Failure {
	key := "bin/" + name
	want, ok := manifest.Hash(key)
	if !ok {
		return []Failure{{
			Rule: "freshness-manifest", Path: manifestRel,
			Message: fmt.Sprintf("no entry for %s — run-hook.cmd would refuse to download it (make -C hooks/go build-all)", key),
		}}
	}
	sum := sha256.Sum256(data)
	if got := hex.EncodeToString(sum[:]); got != want {
		return []Failure{{
			Rule: "freshness-manifest", Path: manifestRel,
			Message: fmt.Sprintf("STALE: records %s for %s, but the committed binary hashes to %s — run-hook.cmd would discard the release's copy (make -C hooks/go build-all)", want, key, got),
		}}
	}
	return nil
}

// checkSourceStamp scans a committed binary's BYTES for the
// "agentics-src-<digest>" stamp the Makefile links in. Reading rather than
// executing is what lets the guard verify the three platforms this host
// cannot run.
func checkSourceStamp(rel string, data []byte, digest string) []Failure {
	start, end, ok := findDigestStamp(data)
	if !ok {
		return []Failure{{
			Rule: "freshness-no-digest", Path: rel,
			Message: "embeds no source digest — it predates digest stamping; rebuild and commit the rebuilt binaries and manifest (make -C hooks/go build-all)",
		}}
	}
	hexPart := data[start+len(digestStampPrefix) : end]
	if len(hexPart) != len(digest) || string(hexPart) != digest {
		return []Failure{{
			Rule: "freshness-stale-digest", Path: rel,
			Message: fmt.Sprintf("STALE: embedded source digest %s does not match the checkout's %s — rebuild and commit the rebuilt binaries and manifest (make -C hooks/go build-all)", string(hexPart), digest),
		}}
	}
	return nil
}

// checkToolchainStamp compares the Go version the LINKER recorded against the
// go.mod pin. The recorded version is read from the binary's build info, not
// from an -X stamp: the linker writes it itself, for every GOOS/GOARCH, and a
// build flag cannot forge it.
func checkToolchainStamp(rel string, data []byte, pin string) []Failure {
	info, err := buildinfo.Read(bytes.NewReader(data))
	if err != nil {
		return []Failure{{
			Rule: "freshness-no-toolchain", Path: rel,
			Message: fmt.Sprintf("carries no Go build information (%v) — `go build` writes it into every artifact, so this file did not come from one; rebuild and commit the rebuilt binaries and manifest (make -C hooks/go build-all)", err),
		}}
	}
	if hookprovenance.ToolchainSatisfiesPin(info.GoVersion, pin) {
		return nil
	}
	return []Failure{{
		Rule: "freshness-toolchain-drift", Path: rel,
		Message: fmt.Sprintf("built by %s, but hooks/go/go.mod pins %s — identical source built by a different toolchain carries the SAME source digest, so this is the only signal of that drift; rebuild with the pinned toolchain and commit the rebuilt binaries and manifest (make -C hooks/go clean build-all)", info.GoVersion, pin),
	}}
}

// copyTree copies a file or directory tree preserving file modes.
func copyTree(src, dst string) error {
	info, err := os.Stat(src)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return copyFile(src, dst, info.Mode())
	}
	return filepath.WalkDir(src, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		info, err := d.Info()
		if err != nil {
			return err
		}
		return copyFile(path, target, info.Mode())
	})
}

func copyFile(src, dst string, mode fs.FileMode) error {
	data, err := os.ReadFile(src)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	return os.WriteFile(dst, data, mode.Perm())
}

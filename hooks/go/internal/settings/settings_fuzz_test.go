package settings

import (
	"encoding/json"
	"errors"
	"maps"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"
)

const (
	draftOff       = `{"version":1,"policy":{"draft_prs":false}}`
	draftOn        = `{"version":1,"policy":{"draft_prs":true}}`
	publishOff     = `{"version":1,"policy":{"block_package_publish":false}}`
	settingsMarker = "AGX_SYNTH_SECRET_MARKER_7F3A9C"
	markedPolicy   = `{"version":1,"policy":{"` + settingsMarker + `":false}}`
)

var (
	errAmbientDraftPolicy       = errors.New("ambient sentinel changed policy.draft_prs")
	errSettingsNoteMarker       = errors.New("marker in settings note")
	errSettingsDiagnosticMarker = errors.New("marker in invalid settings diagnostic")
)

// Even a mistaken fallback to the process home or working directory
// must stay inside a synthetic fixture with its own repository boundary.
func isolatedSettings(t *testing.T) (fixture, fixture) {
	t.Helper()
	intended, ambient := newFixture(t), newFixture(t)
	t.Setenv("HOME", ambient.home)
	t.Setenv("USERPROFILE", ambient.home)
	t.Chdir(ambient.cwd)
	write(t, ambient.repo, publishOff)
	write(t, ambient.home, draftOff)
	return intended, ambient
}

func settingsDrift(before, after Result) error {
	if before.Policy.Enabled(DraftPRs) != after.Policy.Enabled(DraftPRs) {
		return errAmbientDraftPolicy
	}
	if !reflect.DeepEqual(before, after) {
		return errors.New("isolated settings changed")
	}
	return nil
}

// TestSettingsResolutionIsolation checks that only the supplied home and repository affect policy.
func TestSettingsResolutionIsolation(t *testing.T) {
	f, ambient := isolatedSettings(t)
	homePath := write(t, f.home, draftOff)
	baseline := ResolveIn(f.cwd, f.home)
	if len(baseline.Invalid) != 0 || baseline.UserPath != homePath || baseline.RepoPath != filepath.Join(f.repo, dirName, fileName) {
		t.Fatal("expected valid settings from the synthetic home and workspace")
	}
	wantOnly(t, baseline, DraftPRs)

	write(t, ambient.home, draftOn)
	current := ResolveIn(f.cwd, f.home)
	if err := settingsDrift(baseline, current); err != nil {
		t.Fatal(err)
	}
	// A substituted home must fail on the decision, even before checking paths.
	broken := ResolveIn(f.cwd, ambient.home)
	if err := settingsDrift(baseline, broken); !errors.Is(err, errAmbientDraftPolicy) {
		t.Fatalf("substituted home: got %v, want %v", err, errAmbientDraftPolicy)
	}

	write(t, f.home, `{"version":1,"policy":{"draft_prs":true,"block_package_publish":false}}`)
	changed := ResolveIn(f.cwd, f.home)
	if len(changed.Invalid) != 0 || !changed.Policy.Enabled(DraftPRs) {
		t.Fatal("changing the synthetic home did not enable draft PRs")
	}
	wantOnly(t, changed, BlockPackagePublish)

	write(t, f.repo, draftOff)
	overridden := ResolveIn(f.cwd, f.home)
	if len(overridden.Invalid) != 0 {
		t.Fatal("synthetic repository override was rejected")
	}
	wantOnly(t, overridden, DraftPRs, BlockPackagePublish)
}

// TestSettingsEmptyHomeIsolation checks that an empty home disables ambient user settings.
func TestSettingsEmptyHomeIsolation(t *testing.T) {
	f, _ := isolatedSettings(t)
	got := ResolveIn(f.cwd, "")
	if got.UserPath != "" || len(got.Invalid) != 0 {
		t.Fatal("empty home picked up an ambient file")
	}
	wantOnly(t, got)
	// Confirm the ambient fixture really would change the decision via Resolve.
	fallback := Resolve(f.cwd)
	if len(fallback.Invalid) != 0 || fallback.Policy.Enabled(DraftPRs) {
		t.Fatal("ambient fallback did not load the conflicting setting")
	}
}

func settingsLeak(res Result, note string) error {
	if strings.Contains(note, settingsMarker) {
		return errSettingsNoteMarker
	}
	for _, bad := range res.Invalid {
		if strings.Contains(bad.Path, settingsMarker) || strings.Contains(bad.Class, settingsMarker) {
			return errSettingsDiagnosticMarker
		}
	}
	return nil
}

// TestSettingsMarkerControlRedactsRawInput checks that invalid keys stay out of notes and diagnostics.
func TestSettingsMarkerControlRedactsRawInput(t *testing.T) {
	f, _ := isolatedSettings(t)
	write(t, f.home, draftOff)
	path := write(t, f.repo, markedPolicy)
	for range 2 {
		got := ResolveIn(f.cwd, f.home)
		if !slices.Equal(got.Invalid, []Invalid{{Path: path, Class: ClassUnknownKey}}) {
			t.Fatal("expected an unknown policy key in the repository file")
		}
		wantOnly(t, got)
		note := Note(got, Keys)
		if err := settingsLeak(got, note); err != nil {
			t.Fatal(err)
		}
		if err := settingsLeak(got, note+settingsMarker); !errors.Is(err, errSettingsNoteMarker) {
			t.Fatalf("tainted note: got %v, want %v", err, errSettingsNoteMarker)
		}
		got.Invalid = []Invalid{{Path: path, Class: settingsMarker}}
		if err := settingsLeak(got, note); !errors.Is(err, errSettingsDiagnosticMarker) {
			t.Fatalf("tainted diagnostic: got %v, want %v", err, errSettingsDiagnosticMarker)
		}
	}
}

// TestSettingsSizeBoundary checks that one byte above the inclusive file limit discards all overrides.
func TestSettingsSizeBoundary(t *testing.T) {
	f, _ := isolatedSettings(t)
	write(t, f.home, publishOff)
	exact := draftOff + strings.Repeat(" ", maxFileBytes-len(draftOff))
	path := write(t, f.repo, exact)
	accepted := ResolveIn(f.cwd, f.home)
	if len(accepted.Invalid) != 0 {
		t.Fatal("valid settings at the file size limit were rejected")
	}
	wantOnly(t, accepted, DraftPRs, BlockPackagePublish)

	write(t, f.repo, exact+" ")
	rejected := ResolveIn(f.cwd, f.home)
	if !slices.Equal(rejected.Invalid, []Invalid{{Path: path, Class: ClassTooLarge}}) {
		t.Fatal("one byte above the limit must reject the repository file")
	}
	wantOnly(t, rejected)
}

// FuzzSettings checks isolated replay, marker redaction and default policy on invalid input.
func FuzzSettings(f *testing.F) {
	valid := `{"version":1}`
	f.Add("", "")
	f.Add(valid, draftOff)
	f.Add(draftOff, draftOn)
	f.Add(publishOff, draftOff)
	f.Add(draftOff, "{")
	f.Add(markedPolicy, draftOff)
	f.Add(draftOff, markedPolicy)
	f.Add(`{"version":1,"policy":{"draft_prs":"`+settingsMarker+`"}}`, valid+settingsMarker)
	f.Add(`{"version":1,"version":1}`, `{"version":2}`)
	f.Add("\xff", `{"version":1,"policy":null}`)
	f.Add(draftOff, valid+strings.Repeat(" ", maxFileBytes-len(valid)))
	f.Add(draftOff, valid+strings.Repeat(" ", maxFileBytes-len(valid)+1))

	f.Fuzz(func(t *testing.T, user, repo string) {
		// ResolveIn reads at most one byte past the limit. Fuzz bytes
		// control only the file contents, never a path or environment value.
		user = user[:min(len(user), maxFileBytes+1)]
		repo = repo[:min(len(repo), maxFileBytes+1)]
		fix, ambient := isolatedSettings(t)
		userPath := write(t, fix.home, user)
		repoPath := write(t, fix.repo, repo)

		first := ResolveIn(fix.cwd, fix.home)
		note := Note(first, Keys)
		same := ResolveIn(fix.cwd, fix.home)
		if !reflect.DeepEqual(first, same) || note != Note(same, Keys) {
			t.Fatal("settings changed on identical replay")
		}

		write(t, ambient.home, markedPolicy)
		second := ResolveIn(fix.cwd, fix.home)
		if err := settingsDrift(first, second); err != nil {
			t.Fatal(err)
		}
		if note != Note(second, Keys) {
			t.Fatal("isolated settings note changed")
		}
		if err := settingsLeak(first, note); err != nil {
			t.Fatal(err)
		}
		if first.UserPath != userPath || first.RepoPath != repoPath {
			t.Fatal("settings paths escaped the isolated fixture")
		}
		if len(first.Invalid) > 0 && !maps.Equal(first.Policy, Defaults()) {
			t.Fatal("invalid settings did not discard all overrides")
		}
		for path, body := range map[string]string{userPath: user, repoPath: repo} {
			invalid := slices.ContainsFunc(first.Invalid, func(bad Invalid) bool { return bad.Path == path })
			if !invalid && (len(body) > maxFileBytes || !utf8.ValidString(body) || !json.Valid([]byte(body))) {
				t.Fatal("settings accepted an oversized or malformed file")
			}
		}
	})
}

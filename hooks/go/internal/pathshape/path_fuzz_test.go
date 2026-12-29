package pathshape

import (
	"fmt"
	"testing"
)

type pathClassification struct {
	windows                bool
	foldsCase              bool
	native                 string
	changedByCleaning      bool
	mayNameAnotherFile     bool
	drivePathOffHost       bool
	parentAfterNameOffHost bool
	localFileProblem       Problem
	hasDrive               bool
	reservedDeviceName     bool
}

type pathShapeSeed struct {
	goos string
	path string
	want pathClassification
}

// A missing native label means the spelling must stay unchanged.
func labeledPathShapeSeeds() []pathShapeSeed {
	return []pathShapeSeed{
		// Empty paths.
		{"linux", "", pathClassification{}},
		{"darwin", "", pathClassification{foldsCase: true}},
		{"windows", "", pathClassification{windows: true, foldsCase: true}},
		{"freebsd", "", pathClassification{}},

		// Native separators.
		{"linux", "scripts/deploy.sh", pathClassification{}},
		{"darwin", "/workspace/scripts/deploy.sh", pathClassification{foldsCase: true}},
		{"freebsd", "/workspace/scripts/deploy.sh", pathClassification{}},
		{"linux", "/", pathClassification{}},
		{"linux", "../scripts/deploy.sh", pathClassification{}},
		{"linux", "/c/Users/dev/deploy.sh", pathClassification{}},
		{"linux", "//srv/share/a.sh", pathClassification{changedByCleaning: true, mayNameAnotherFile: true, localFileProblem: ProblemNamespace}},
		{"linux", "/proc/self/environ", pathClassification{localFileProblem: ProblemProcessOrDevice}},
		{"darwin", "/dev/./stdin", pathClassification{foldsCase: true, localFileProblem: ProblemProcessOrDevice}},
		{"linux", "dir/a/../b.sh", pathClassification{changedByCleaning: true, mayNameAnotherFile: true, parentAfterNameOffHost: true}},
		{"darwin", "dir/a/../b.sh", pathClassification{foldsCase: true, changedByCleaning: true, mayNameAnotherFile: true, parentAfterNameOffHost: true}},
		{"windows", `dir\sub\deploy.sh`, pathClassification{windows: true, foldsCase: true}},
		{"windows", `C:\Users\dev\deploy.sh`, pathClassification{windows: true, foldsCase: true, hasDrive: true}},
		{"windows", `C:\`, pathClassification{windows: true, foldsCase: true, hasDrive: true}},
		{"windows", `\\srv\share\a.sh`, pathClassification{windows: true, foldsCase: true, changedByCleaning: true, mayNameAnotherFile: true, localFileProblem: ProblemNamespace}},
		{"windows", `\srv\share\a.sh`, pathClassification{windows: true, foldsCase: true, changedByCleaning: true, mayNameAnotherFile: true}},
		{"windows", `\??\UNC\srv\share\a.sh`, pathClassification{windows: true, foldsCase: true, changedByCleaning: true, mayNameAnotherFile: true, localFileProblem: ProblemNamespace}},
		{"windows", `C:\Users\dev\a.sh::$DATA`, pathClassification{windows: true, foldsCase: true, mayNameAnotherFile: true, localFileProblem: ProblemStream, hasDrive: true}},
		{"windows", `C:\PROGRA~1\a.sh`, pathClassification{windows: true, foldsCase: true, mayNameAnotherFile: true, hasDrive: true}},
		{"windows", `C:a.sh`, pathClassification{windows: true, foldsCase: true, localFileProblem: ProblemDriveRelative, hasDrive: true}},
		{"windows", `CON`, pathClassification{windows: true, foldsCase: true, localFileProblem: ProblemReservedName, reservedDeviceName: true}},
		{"windows", "COM\u00b9.sh", pathClassification{windows: true, foldsCase: true, localFileProblem: ProblemReservedName, reservedDeviceName: true}},
		{"windows", `dir\a.sh.`, pathClassification{windows: true, foldsCase: true, mayNameAnotherFile: true, localFileProblem: ProblemTrailingDotOrSpace}},

		// Foreign separators.
		{"linux", `dir\sub\deploy.sh`, pathClassification{changedByCleaning: true, mayNameAnotherFile: true}},
		{"darwin", `dir\sub\deploy.sh`, pathClassification{foldsCase: true, changedByCleaning: true, mayNameAnotherFile: true}},
		{"freebsd", `dir\sub\deploy.sh`, pathClassification{changedByCleaning: true, mayNameAnotherFile: true}},
		{"linux", `C:\Users\dev\deploy.sh`, pathClassification{changedByCleaning: true, mayNameAnotherFile: true, drivePathOffHost: true, hasDrive: true}},
		{"linux", `\`, pathClassification{changedByCleaning: true, mayNameAnotherFile: true}},
		{"linux", `\proc\self\environ`, pathClassification{changedByCleaning: true, mayNameAnotherFile: true, localFileProblem: ProblemProcessOrDevice}},
		{"windows", "/c/Users/dev/deploy.sh", pathClassification{windows: true, foldsCase: true, native: "c:/Users/dev/deploy.sh"}},
		{"windows", "C:/Users/dev/deploy.sh", pathClassification{windows: true, foldsCase: true, hasDrive: true}},
		{"linux", "C:/Users/dev/deploy.sh", pathClassification{drivePathOffHost: true, hasDrive: true}},
		{"windows", "dir/a/../b.sh", pathClassification{windows: true, foldsCase: true}},
		{"windows", "PROGRA~1/a.sh", pathClassification{windows: true, foldsCase: true, mayNameAnotherFile: true}},
		{"linux", "/??", pathClassification{localFileProblem: ProblemNamespace}},
		{"windows", "/??/C:/a.sh", pathClassification{windows: true, foldsCase: true, mayNameAnotherFile: true, localFileProblem: ProblemNamespace}},

		// Mixed separators.
		{"windows", `dir/sub\deploy.sh`, pathClassification{windows: true, foldsCase: true}},
		{"linux", `dir/sub\deploy.sh`, pathClassification{changedByCleaning: true, mayNameAnotherFile: true}},
		{"darwin", `dir/sub\deploy.sh`, pathClassification{foldsCase: true, changedByCleaning: true, mayNameAnotherFile: true}},
		{"windows", `C:/Users\dev/deploy.sh`, pathClassification{windows: true, foldsCase: true, hasDrive: true}},
		{"linux", `C:/Users\dev/deploy.sh`, pathClassification{changedByCleaning: true, mayNameAnotherFile: true, drivePathOffHost: true, hasDrive: true}},
		{"linux", `/\srv/share\a.sh`, pathClassification{changedByCleaning: true, mayNameAnotherFile: true, localFileProblem: ProblemNamespace}},
		{"windows", `/\srv/share\a.sh`, pathClassification{windows: true, foldsCase: true, changedByCleaning: true, mayNameAnotherFile: true, localFileProblem: ProblemNamespace}},
		{"windows", `\/srv\share/a.sh`, pathClassification{windows: true, foldsCase: true, changedByCleaning: true, mayNameAnotherFile: true, localFileProblem: ProblemNamespace}},
		{"linux", `/\`, pathClassification{changedByCleaning: true, mayNameAnotherFile: true, localFileProblem: ProblemNamespace}},
		{"windows", `\/`, pathClassification{windows: true, foldsCase: true, changedByCleaning: true, mayNameAnotherFile: true, localFileProblem: ProblemNamespace}},
		{"windows", `/c/Users\dev/a.sh`, pathClassification{windows: true, foldsCase: true, native: `c:/Users\dev/a.sh`}},
		{"windows", `/c\Users/a.sh`, pathClassification{windows: true, foldsCase: true}},
		{"linux", `a/..\b.sh`, pathClassification{changedByCleaning: true, mayNameAnotherFile: true}},
		{"linux", `a/../b\c.sh`, pathClassification{changedByCleaning: true, mayNameAnotherFile: true, parentAfterNameOffHost: true}},
		{"windows", `a/../b\c.sh`, pathClassification{windows: true, foldsCase: true}},
		{"linux", `/a/../proc\self`, pathClassification{changedByCleaning: true, mayNameAnotherFile: true, parentAfterNameOffHost: true, localFileProblem: ProblemProcessOrDevice}},
		{"windows", `/a/../proc\self`, pathClassification{native: `a:/../proc\self`, windows: true, foldsCase: true, localFileProblem: ProblemProcessOrDevice}},
		{"windows", `dir/sub\CON.sh`, pathClassification{windows: true, foldsCase: true, localFileProblem: ProblemReservedName}},
		{"windows", `dir/sub\a.sh.`, pathClassification{windows: true, foldsCase: true, mayNameAnotherFile: true, localFileProblem: ProblemTrailingDotOrSpace}},
		{"windows", `dir/sub\a.sh:stream`, pathClassification{windows: true, foldsCase: true, mayNameAnotherFile: true, localFileProblem: ProblemStream}},
		{"windows", `dir/PROGRA~1\a.sh`, pathClassification{windows: true, foldsCase: true, mayNameAnotherFile: true}},
		{"linux", `dir/PROGRA~1\a.sh`, pathClassification{changedByCleaning: true, mayNameAnotherFile: true}},
	}
}

// classifyPath evaluates every exported pathshape rule on an explicit host
// without reading the filesystem or ambient process state.
func classifyPath(h Host, p string) pathClassification {
	return pathClassification{
		windows:                h.Windows(),
		foldsCase:              h.FoldsCase(),
		native:                 h.Native(p),
		changedByCleaning:      h.ChangedByCleaning(p),
		mayNameAnotherFile:     h.MayNameAnotherFile(p),
		drivePathOffHost:       h.DrivePathOffHost(p),
		parentAfterNameOffHost: h.ParentAfterNameOffHost(p),
		localFileProblem:       LocalFileProblem(p),
		hasDrive:               HasDrive(p),
		reservedDeviceName:     ReservedDeviceName(p),
	}
}

func checkPathShape(index int, seed pathShapeSeed, got pathClassification) error {
	want := seed.want
	if want.native == "" {
		want.native = seed.path
	}
	if got.changedByCleaning != want.changedByCleaning {
		return fmt.Errorf("seed %d (%s): ChangedByCleaning mismatch", index, seed.goos)
	}
	if got.native != want.native {
		return fmt.Errorf("seed %d (%s): Native mismatch", index, seed.goos)
	}
	if got != want {
		return fmt.Errorf("seed %d (%s): classification mismatch", index, seed.goos)
	}
	return nil
}

// TestPathShapeSeedClassifications checks the labels and proves that a
// mistaken Linux label for a backslash is rejected at the right index.
func TestPathShapeSeedClassifications(t *testing.T) {
	seeds := labeledPathShapeSeeds()
	for i, seed := range seeds {
		if err := checkPathShape(i, seed, classifyPath(For(seed.goos), seed.path)); err != nil {
			t.Fatal(err)
		}
	}
	seed := seeds[27]
	seed.want.changedByCleaning = false
	err := checkPathShape(27, seed, classifyPath(For(seed.goos), seed.path))
	if err == nil || err.Error() != "seed 27 (linux): ChangedByCleaning mismatch" {
		t.Fatalf("wrong cleaning label: got %v, want indexed ChangedByCleaning mismatch", err)
	}
}

// FuzzPathShape checks repeatability on explicit hosts and compares known
// spellings with independent labels, without consulting the filesystem.
func FuzzPathShape(f *testing.F) {
	seeds := labeledPathShapeSeeds()
	byPath := make(map[string][]int)
	for i, seed := range seeds {
		if _, ok := byPath[seed.path]; !ok {
			f.Add(seed.path)
		}
		byPath[seed.path] = append(byPath[seed.path], i)
	}
	f.Fuzz(func(t *testing.T, p string) {
		for _, goos := range []string{"linux", "darwin", "windows", "freebsd"} {
			h := For(goos)
			got := classifyPath(h, p)
			if got != classifyPath(h, p) {
				t.Fatalf("host %s: inconsistent path classification", goos)
			}
			for _, i := range byPath[p] {
				if seeds[i].goos == goos {
					if err := checkPathShape(i, seeds[i], got); err != nil {
						t.Fatal(err)
					}
				}
			}
		}
	})
}

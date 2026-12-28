package contract

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// Field discovery is independent of the vocabulary under review. Even a new
// decision called "value" must have an entry before it can pass.
type domainInventory struct {
	fields map[string]string
	sites  map[string]int
}

// Keep these requirements independent of the document. Relabelling a
// decision as data must not remove either its type check or its sites.
var decisionFields = map[string]string{
	"contract.Outcome.kind":               "outcomeKind",
	"checkrun.cell.kind":                  "faultKind",
	"provider.codexPatchWriteState.kind":  "codexPatchOperation",
	"commandguard.rule.severity":          "commandSeverity",
	"commandguard.threatPattern.severity": "commandSeverity",
	"commandguard.rule.policy":            "commandPolicy",
	"commandguard.mcpRule.gate":           "mcpGate",
	"secretsguard.credential.severity":    "readSeverity",
	"secretsguard.finding.severity":       "readSeverity",
	"secretsguard.searchPath.role":        "searchPathRole",
	"secretsguard.writeHit.severity":      "patternSeverity",
	"secretsguard.writeScan.state":        "writeScanState",
	"releaseguard.deployShape.operation":  "deployOperation",
}

func readDomainInventory(t *testing.T) domainInventory {
	t.Helper()
	data, err := os.ReadFile("../../domain-inventory.md")
	if err != nil {
		t.Fatal(err)
	}
	inv := domainInventory{map[string]string{}, map[string]int{}}
	inBlock := false
	for i, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "```inventory" {
			inBlock = true
			continue
		}
		if line == "```" {
			inBlock = false
		}
		if !inBlock || line == "" {
			continue
		}
		words := strings.Fields(line)
		if len(words) < 3 {
			t.Fatalf("domain-inventory.md:%d: incomplete entry", i+1)
		}
		for _, item := range words[2:] {
			switch words[0] {
			case "site":
				name, count, ok := strings.Cut(item, "*")
				n := 1
				if ok {
					n, _ = strconv.Atoi(count)
				}
				key := words[1] + " " + name
				if n < 1 || inv.sites[key] != 0 {
					t.Fatalf("domain-inventory.md:%d: bad site %s", i+1, item)
				}
				inv.sites[key] = n
			case "data", "flag", "typed", "wire", "migrate", "review", "label":
				key := words[1] + "." + item
				if inv.fields[key] != "" {
					t.Fatalf("domain-inventory.md:%d: duplicate field %s", i+1, key)
				}
				inv.fields[key] = words[0]
			default:
				t.Fatalf("domain-inventory.md:%d: unknown classification %s", i+1, words[0])
			}
		}
	}
	return inv
}

type domainSource struct {
	fset       *token.FileSet
	files      map[string]*ast.File
	types      map[string]domainType
	defined    map[string]bool     // aliases do not separate decision domains
	fields     map[string][]string // declaration order, including grouped names
	fieldTypes map[string]string
	positions  map[string]token.Position
}

// A collection element is interpreted in the declaring file's import scope.
type domainType struct {
	file *ast.File
	expr ast.Expr
}

func loadDomainSource(t *testing.T) domainSource {
	t.Helper()
	src := domainSource{
		fset: token.NewFileSet(), files: map[string]*ast.File{}, types: map[string]domainType{},
		defined: map[string]bool{}, fields: map[string][]string{}, fieldTypes: map[string]string{}, positions: map[string]token.Position{},
	}
	for _, pkg := range strings.Fields("contract hookspec hooks surface provider checkrun guardmode commandguard secretsguard secretpatterns releaseguard") {
		paths, err := filepath.Glob("../" + pkg + "/*.go")
		if err != nil || len(paths) == 0 {
			t.Fatalf("enumerate %s: %v (%d files)", pkg, err, len(paths))
		}
		for _, path := range paths {
			if strings.HasSuffix(path, "_test.go") {
				continue
			}
			name := pkg + "/" + filepath.Base(path)
			data, err := os.ReadFile(path)
			if err != nil {
				t.Fatal(err)
			}
			src.addFile(t, name, data)
		}
	}
	return src
}

func (s domainSource) addFile(t *testing.T, name string, data []byte) {
	t.Helper()
	file, err := parser.ParseFile(s.fset, name, data, parser.SkipObjectResolution)
	if err != nil {
		t.Fatal(err)
	}
	if s.files[name] != nil {
		t.Fatalf("duplicate inventory source %s", name)
	}
	s.files[name] = file
	pkg := file.Name.Name
	owners := map[*ast.StructType]string{}
	for node := range ast.Preorder(file) {
		switch n := node.(type) {
		case *ast.TypeSpec:
			name := pkg + "." + n.Name.Name
			if _, dup := s.types[name]; dup {
				t.Fatalf("%s: ambiguous inventory type %s", s.fset.Position(n.Pos()), name)
			}
			s.types[name] = domainType{file, n.Type}
			s.defined[name] = !n.Assign.IsValid()
			if st, ok := ast.Unparen(n.Type).(*ast.StructType); ok {
				owners[st] = n.Name.Name
			}
		case *ast.ValueSpec:
			// The credential suffix and directory tables use anonymous rows.
			for i, v := range n.Values {
				if lit, ok := v.(*ast.CompositeLit); ok && i < len(n.Names) {
					if a, ok := lit.Type.(*ast.ArrayType); ok {
						if st, ok := a.Elt.(*ast.StructType); ok {
							owners[st] = n.Names[i].Name
						}
					}
				}
			}
		case *ast.StructType:
			owner := pkg + "." + owners[n]
			for _, field := range n.Fields.List {
				names := field.Names
				if len(names) == 0 {
					names = []*ast.Ident{{Name: types.ExprString(field.Type), NamePos: field.Pos()}}
				}
				for _, id := range names {
					key := owner + "." + id.Name
					if _, dup := s.positions[key]; dup {
						t.Fatalf("%s: duplicate field %s", s.fset.Position(id.Pos()), key)
					}
					s.positions[key] = s.fset.Position(id.Pos())
					s.fieldTypes[key] = types.ExprString(field.Type)
					s.fields[owner] = append(s.fields[owner], id.Name)
				}
			}
		}
	}
}

func (s domainSource) fieldIssues(inv domainInventory) []string {
	var issues []string
	for _, name := range slices.Sorted(maps.Keys(s.positions)) {
		pos, role := s.positions[name], inv.fields[name]
		switch role {
		case "":
			issues = append(issues, fmt.Sprintf("%s: unclassified field %s", pos, name))
		case "review", "migrate":
			issues = append(issues, fmt.Sprintf("%s: unresolved decision %s (%s)", pos, name, role))
		default:
			if want := decisionFields[name]; want != "" && (role != "typed" || s.fieldTypes[name] != want) {
				issues = append(issues, fmt.Sprintf("%s: %s requires typed %s, got %s %s", pos, name, want, role, s.fieldTypes[name]))
			}
		}
	}
	for name := range decisionFields {
		if _, ok := s.positions[name]; !ok {
			issues = append(issues, "missing decision field "+name)
		}
	}
	return issues
}

func TestDomainInventoryResolution(t *testing.T) {
	src := loadDomainSource(t)
	const field = "contract.Outcome.kind"
	inv := readDomainInventory(t)
	for _, role := range []string{"review", "migrate"} {
		t.Run(role, func(t *testing.T) {
			broken := inv
			broken.fields = maps.Clone(inv.fields)
			broken.fields[field] = role
			want := fmt.Sprintf("%s: unresolved decision %s (%s)", src.positions[field], field, role)
			if got := src.fieldIssues(broken); !slices.Equal(got, []string{want}) {
				t.Fatalf("got %v, want %s", got, want)
			}
		})
	}
	for name, typ := range decisionFields {
		t.Run(name, func(t *testing.T) {
			broken := inv
			broken.fields = maps.Clone(inv.fields)
			broken.fields[name] = "data"
			want := fmt.Sprintf("%s: %s requires typed %s, got data %s", src.positions[name], name, typ, typ)
			if got := src.fieldIssues(broken); !slices.Equal(got, []string{want}) {
				t.Fatalf("masked decision: got %v, want %s", got, want)
			}
			raw := src
			raw.fieldTypes = maps.Clone(src.fieldTypes)
			raw.fieldTypes[name] = "string"
			want = fmt.Sprintf("%s: %s requires typed %s, got typed string", src.positions[name], name, typ)
			if got := raw.fieldIssues(inv); !slices.Equal(got, []string{want}) {
				t.Fatalf("weakened decision: got %v, want %s", got, want)
			}
		})
	}
	if got := src.fieldIssues(inv); len(got) != 0 {
		t.Fatalf("restored decision: %v", got)
	}
}

// Two decisions travel through a lookup table or functions without a
// struct field. Check both ends independently of the reviewed site counts.
func TestDomainInventoryBoundaries(t *testing.T) {
	src := loadDomainSource(t)
	// An unrelated closure must neither satisfy nor invalidate the search boundary.
	src.addFile(t, "secretsguard/unrelated.go", []byte(`package secretsguard
func unrelated() { consume := func(value byte) {}; consume(0) }
`))
	for field, typ := range decisionFields {
		pkg, _, _ := strings.Cut(field, ".")
		if !src.defined[pkg+"."+typ] {
			t.Errorf("%s: %s requires a distinct definition of %s", src.positions[field], field, typ)
		}
	}
	for _, typ := range []string{"secretsguard.mcpReadShape", "secretsguard.searchOptionRole"} {
		if !src.defined[typ] {
			t.Errorf("missing distinct definition of %s", typ)
		}
	}
	want := map[string]string{
		"filesystemMCPReads": "map[string]mcpReadShape",
		"typedMCPReadPaths":  "mcpReadShape",
		"searchLongOption":   "searchOptionRole",
		"searchShortOption":  "searchOptionRole",
	}
	check := func(id *ast.Ident, expr ast.Expr) {
		expected := want[id.Name]
		if got := types.ExprString(expr); got != expected {
			t.Errorf("%s: %s requires %s, got %s", src.fset.Position(id.Pos()), id.Name, expected, got)
		}
		delete(want, id.Name)
	}
	var files []*ast.File
	for _, file := range src.files {
		if file.Name.Name != "secretsguard" {
			continue
		}
		files = append(files, file)
		for node := range ast.Preorder(file) {
			switch n := node.(type) {
			case *ast.ValueSpec:
				if len(n.Names) == 1 && n.Names[0].Name == "filesystemMCPReads" && len(n.Values) == 1 {
					if table, ok := n.Values[0].(*ast.CompositeLit); ok {
						check(n.Names[0], table.Type)
					}
				}
			case *ast.FuncDecl:
				switch n.Name.Name {
				case "typedMCPReadPaths":
					if params := n.Type.Params.List; len(params) > 0 {
						check(n.Name, params[len(params)-1].Type)
					}
				case "searchLongOption", "searchShortOption":
					if n.Type.Results.NumFields() == 1 {
						check(n.Name, n.Type.Results.List[0].Type)
					}
				}
			}
		}
	}
	for name := range want {
		t.Errorf("missing decision boundary %s", name)
	}
	for _, name := range unconsumedSearchRoles(src.fset, files) {
		t.Errorf("%s result must reach searchTakesValue as searchOptionRole", name)
	}
}

func searchTypes(fset *token.FileSet, files []*ast.File) (*types.Scope, *types.Info) {
	info := &types.Info{
		Defs: map[*ast.Ident]types.Object{}, Uses: map[*ast.Ident]types.Object{},
		Types: map[ast.Expr]types.TypeAndValue{},
	}
	// The inventory includes all platform variants and does not load imports.
	// Keep partial local type information. Missing links fail the check below.
	cfg := types.Config{Error: func(error) {}}
	pkg, _ := cfg.Check("secretsguard", fset, files, info)
	return pkg.Scope(), info
}

// Trace only assignments and calls that preserve the role's type. Object
// identity keeps shadowed locals and unrelated consumers out of the proof.
func unconsumedSearchRoles(fset *token.FileSet, files []*ast.File) []string {
	scope, info := searchTypes(fset, files)
	role := scope.Lookup("searchOptionRole")
	inputs := map[types.Object][]types.Object{}
	connect := func(dst types.Object, value ast.Expr) {
		if role == nil || dst == nil || !types.Identical(dst.Type(), role.Type()) || !types.Identical(info.TypeOf(value), role.Type()) {
			return
		}
		value = ast.Unparen(value)
		if call, ok := value.(*ast.CallExpr); ok {
			value = ast.Unparen(call.Fun)
		}
		if id, ok := value.(*ast.Ident); ok {
			inputs[dst] = append(inputs[dst], info.ObjectOf(id))
		}
	}
	for _, file := range files {
		for node := range ast.Preorder(file) {
			switch n := node.(type) {
			case *ast.AssignStmt:
				if len(n.Lhs) == len(n.Rhs) {
					for i, lhs := range n.Lhs {
						if id, ok := ast.Unparen(lhs).(*ast.Ident); ok {
							connect(info.ObjectOf(id), n.Rhs[i])
						}
					}
				}
			case *ast.ValueSpec:
				if len(n.Names) == len(n.Values) {
					for i, id := range n.Names {
						connect(info.ObjectOf(id), n.Values[i])
					}
				}
			case *ast.CallExpr:
				if sig, ok := info.TypeOf(n.Fun).(*types.Signature); ok && sig.Params().Len() == len(n.Args) {
					for i, arg := range n.Args {
						connect(sig.Params().At(i), arg)
					}
				}
			}
		}
	}
	seen := map[types.Object]bool{}
	var visit func(types.Object)
	visit = func(obj types.Object) {
		if obj == nil || seen[obj] {
			return
		}
		seen[obj] = true
		for _, input := range inputs[obj] {
			visit(input)
		}
	}
	if fn, ok := scope.Lookup("searchTakesValue").(*types.Func); ok {
		params := fn.Signature().Params()
		for i := range params.Len() {
			visit(params.At(i))
		}
	}
	var missing []string
	for _, name := range []string{"searchLongOption", "searchShortOption"} {
		if !seen[scope.Lookup(name)] {
			missing = append(missing, name)
		}
	}
	return missing
}

func TestDomainInventorySearchRoles(t *testing.T) {
	const source = `package secretsguard
type searchOptionRole byte
func searchShortOption() searchOptionRole { return 1 }
func searchLongOption() searchOptionRole { return 2 }
func searchTakesValue(role searchOptionRole) bool { return role != 0 }
func read() {
	handle := func(name, value string, role searchOptionRole) { searchTakesValue(role) }
	raw := func(role byte) { searchTakesValue(searchOptionRole(role)) }
	raw(0)
	consume := func(role searchOptionRole) { searchTakesValue(role) }
	consume(0)
	{
		role := searchLongOption()
		handle("long", "", role)
	}
	{
		var role = searchShortOption()
		handle("short", "", role)
	}
}`
	for _, tc := range []struct {
		name, from, to string
		want           []string
	}{
		{"renamed_and_reordered", "", "", nil},
		{"raw_long", `handle("long", "", role)`, "raw(byte(role))", []string{"searchLongOption"}},
		{"raw_short", `handle("short", "", role)`, "raw(byte(role))", []string{"searchShortOption"}},
		{"untyped_predicate", "searchTakesValue(role searchOptionRole)", "searchTakesValue(role any)", []string{"searchLongOption", "searchShortOption"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fset := token.NewFileSet()
			file, err := parser.ParseFile(fset, "options.go", strings.Replace(source, tc.from, tc.to, 1), parser.SkipObjectResolution)
			if err != nil {
				t.Fatal(err)
			}
			files := []*ast.File{file}
			if _, err := (&types.Config{}).Check("secretsguard", fset, files, nil); err != nil {
				t.Fatal(err)
			}
			if got := unconsumedSearchRoles(fset, files); !slices.Equal(got, tc.want) {
				t.Fatalf("unconsumed roles: got %v, want %v", got, tc.want)
			}
		})
	}
}

func TestDomainInventory(t *testing.T) {
	src := loadDomainSource(t)
	inv := readDomainInventory(t)
	if issues := src.fieldIssues(inv); len(issues) > 0 {
		t.Fatal(strings.Join(issues, "\n"))
	}
	for name := range inv.fields {
		if _, ok := src.positions[name]; !ok {
			t.Errorf("stale field %s", name)
		}
	}
	sites := src.constructions(inv)
	for _, issue := range inv.siteIssues(sites) {
		t.Error(issue)
	}
	checkOmission := func(t *testing.T, file, site string) {
		t.Helper()
		key := file + " " + site
		broken := inv
		broken.sites = maps.Clone(inv.sites)
		delete(broken.sites, key)
		got := broken.siteIssues(sites)
		if len(got) != 1 || !strings.HasPrefix(got[0], file+":") || !strings.HasSuffix(got[0], ": unclassified construction "+key+" (found 1, reviewed 0)") {
			t.Fatalf("omission must identify %s, got %v", key, got)
		}
	}
	// Losing a selection must fail even when the constant still exists.
	for _, site := range []string{
		"secretsguard.searchPath.role=pathRole", "secretsguard.searchPath.role=searchFilePath",
		"searchPathRole=searchLiteralPath", "searchPathRole=searchFilePath", "searchPathRole=searchFilterData",
	} {
		t.Run("omitted_"+site, func(t *testing.T) {
			checkOmission(t, "secretsguard/search_args.go", site)
		})
	}
	t.Run("omitted_fault_constructor", func(t *testing.T) {
		checkOmission(t, "checkrun/posture.go", "ref.contract.Error")
	})
	t.Run("omitted_positional_severity", func(t *testing.T) {
		broken := inv
		broken.sites = maps.Clone(inv.sites)
		const key = "commandguard/patterns.go commandguard.threatPattern.severity=severityCritical"
		broken.sites[key]--
		got := broken.siteIssues(sites)
		if len(got) != 1 || !strings.HasPrefix(got[0], "commandguard/patterns.go:") || !strings.Contains(got[0], ": unclassified construction "+key+" ") {
			t.Fatalf("omission must identify the positional severity, got %v", got)
		}
	})
	for _, field := range []string{"contract.Outcome.kind", "secretsguard.searchPath.role"} {
		t.Run("omitted_"+field, func(t *testing.T) {
			broken := inv
			broken.fields = maps.Clone(inv.fields)
			delete(broken.fields, field)
			want := fmt.Sprintf("%s: unclassified field %s", src.positions[field], field)
			if got := src.fieldIssues(broken); !slices.Equal(got, []string{want}) {
				t.Fatalf("omission must identify the declaration, got %v, want %s", got, want)
			}
		})
	}
}

func TestDomainInventoryAliasedConstructions(t *testing.T) {
	src := loadDomainSource(t)
	inv := readDomainInventory(t)
	const declarations = `package commandguard
type alternate = rule
type indirect = alternate
type rows []*indirect
type byName map[string]rows
type groups = byName
type keys map[indirect]bool
`
	const field = "commandguard.rule.severity=severityCritical"
	fixtures := []struct{ file, literal string }{
		{"direct", "alternate{severity: severityCritical, policy: policyFixed}"},
		{"positional", `[1]indirect{{"id", "category", severityCritical, policyFixed}}`},
		{"nested", `groups{"set": {0: {severity: severityCritical, policy: policyFixed}}}`},
		{"key", "keys{{severity: severityCritical, policy: policyFixed}: true}"},
	}
	src.addFile(t, "commandguard/aliases.go", []byte(declarations))
	// Only severity is omitted from the positional row.
	for _, entry := range []string{"id", "category"} {
		inv.sites["commandguard/positional.go commandguard.rule."+entry] = 1
	}
	var want []string
	for _, fixture := range fixtures {
		file := "commandguard/" + fixture.file + ".go"
		inv.sites[file+" commandguard.rule.policy=policyFixed"] = 1
		source := "var _ = " + fixture.literal
		src.addFile(t, file, []byte("package commandguard\n"+source))
		column := strings.Index(source, "severityCritical") + 1
		want = append(want, fmt.Sprintf("%s:2:%d: unclassified construction %s %s (found 1, reviewed 0)", file, column, file, field))
	}
	sites := src.constructions(inv)
	slices.Sort(want)
	if got := inv.siteIssues(sites); !slices.Equal(got, want) {
		t.Fatalf("omitted alias sites: got %v, want %v", got, want)
	}
	for _, fixture := range fixtures {
		inv.sites["commandguard/"+fixture.file+".go "+field] = 1
	}
	if got := inv.siteIssues(sites); len(got) != 0 {
		t.Fatalf("reviewed alias sites: %v", got)
	}
}

func TestDomainInventoryUnresolvedOwner(t *testing.T) {
	// A dot import leaves the origin of EventParts implicit. Never mistake
	// an unknown local spelling for a type outside the inventoried packages.
	const source = `package provider
import . "github.com/muehz/agentics/hooks/go/internal/contract"
type parts = EventParts
var _ = parts{Surface: "codex"}
`
	const name = "provider/implicit.go"
	src := loadDomainSource(t)
	src.addFile(t, name, []byte(source))
	src.addFile(t, "provider/explicit.go", []byte(`package provider
import neutral "github.com/muehz/agentics/hooks/go/internal/contract"
type events []neutral.EventParts
`))
	src.addFile(t, "provider/uses.go", []byte(`package provider
var _ = events{{Surface: "codex"}}
`))
	inv := readDomainInventory(t)
	inv.sites[`provider/uses.go contract.EventParts.Surface="codex"`] = 1
	got := inv.siteIssues(src.constructions(inv))
	if len(got) != 1 || !strings.HasPrefix(got[0], name+":4:9: unclassified construction "+name+" unresolved-literal ") {
		t.Fatalf("unresolved literal must identify its use, got %v", got)
	}
	inv.sites[name+" unresolved-literal"] = 1
	if masked := inv.siteIssues(src.constructions(inv)); !slices.Equal(masked, got) {
		t.Fatalf("an inventory entry masked an unresolved owner: %v", masked)
	}
}

func TestDomainInventoryImplicitDecision(t *testing.T) {
	src := loadDomainSource(t)
	inv := readDomainInventory(t)
	const file = "secretsguard/implicit.go"
	src.addFile(t, file, []byte(`package secretsguard
var _ = writeScan{message: "missing state"}
var _ = searchPath{text: "missing role"}
var _ = searchPath{}
`))
	got := inv.siteIssues(src.constructions(inv))
	want := []string{
		file + ":3:9: unclassified construction " + file + " secretsguard.searchPath.role=<omitted> (found 1, reviewed 0)",
		file + ":4:9: unclassified construction " + file + " secretsguard.searchPath.zero (found 1, reviewed 0)",
		file + ":2:9: unclassified construction " + file + " secretsguard.writeScan.state=<omitted> (found 1, reviewed 0)",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	inv.sites[file+" secretsguard.searchPath.role=<omitted>"] = 1
	inv.sites[file+" secretsguard.searchPath.zero"] = 1
	if masked := inv.siteIssues(src.constructions(inv)); !slices.Equal(masked, want) {
		t.Fatalf("review masked an implicit search role: %v", masked)
	}
}

func (inv domainInventory) siteIssues(sites map[string][]token.Position) []string {
	var issues []string
	for _, key := range slices.Sorted(maps.Keys(sites)) {
		got, want := sites[key], inv.sites[key]
		_, site, _ := strings.Cut(key, " ")
		switch site {
		case "unresolved-literal", "secretsguard.searchPath.role=<omitted>", "secretsguard.searchPath.zero":
			want = 0
		}
		if len(got) > want {
			issues = append(issues, fmt.Sprintf("%s: unclassified construction %s (found %d, reviewed %d)", got[want], key, len(got), want))
		}
	}
	for key, want := range inv.sites {
		if got := len(sites[key]); got < want {
			issues = append(issues, fmt.Sprintf("stale construction %s (found %d, reviewed %d)", key, got, want))
		}
	}
	return issues
}

// Composite literal element types may be elided in slices, arrays and maps.
// Carry the enclosing syntax down before visiting each child.
func (s domainSource) constructions(inv domainInventory) map[string][]token.Position {
	sites := map[string][]token.Position{}
	var files []*ast.File
	for _, file := range s.files {
		if file.Name.Name == "secretsguard" {
			files = append(files, file)
		}
	}
	scope, info := searchTypes(s.fset, files)
	pathRole := scope.Lookup("searchPathRole")
	// A selector assignment does not carry its receiver's type in syntax.
	// Overcount matching names so an unrelated write needs explicit review.
	selectors := map[string]bool{"droppable": true, "Err": true}
	for field, role := range inv.fields {
		if role != "data" && role != "flag" {
			selectors[field[strings.LastIndexByte(field, '.')+1:]] = true
		}
	}
	for file, f := range s.files {
		pkg := f.Name.Name
		add := func(pos token.Pos, key string) {
			id := file + " " + strings.ReplaceAll(key, " ", `\x20`)
			sites[id] = append(sites[id], s.fset.Position(pos))
		}
		// The joined option selects its role before constructing the
		// path. Follow typed locals regardless of the closure's name.
		recordSelection := func(id *ast.Ident, value ast.Expr) {
			if obj, ok := info.ObjectOf(id).(*types.Var); ok && pathRole != nil && types.Identical(obj.Type(), pathRole.Type()) {
				add(value.Pos(), "searchPathRole="+types.ExprString(value))
			}
		}
		elided := map[*ast.CompositeLit]domainType{}
		// Preorder visits a call before its selector. Count a constructor
		// selected as a function value separately from a direct invocation.
		called := map[ast.Expr]bool{}
		for node := range ast.Preorder(f) {
			switch n := node.(type) {
			case *ast.FuncDecl:
				if pkg == "secretsguard" && (n.Name.Name == "searchLongOption" || n.Name.Name == "searchShortOption") {
					for child := range ast.Preorder(n.Body) {
						if ret, ok := child.(*ast.ReturnStmt); ok && len(ret.Results) == 1 {
							add(ret.Pos(), n.Name.Name+"="+types.ExprString(ret.Results[0]))
						}
					}
				}
				if pkg == "releaseguard" && n.Name.Name == "destructive" {
					for child := range ast.Preorder(n.Body) {
						if clause, ok := child.(*ast.CaseClause); ok {
							result := "unknown"
							if len(clause.Body) == 1 {
								if ret, ok := clause.Body[0].(*ast.ReturnStmt); ok && len(ret.Results) == 2 {
									result = types.ExprString(ret.Results[0])
								}
							}
							for _, op := range clause.List {
								add(op.Pos(), "destructive."+types.ExprString(op)+"="+result)
							}
						}
					}
				}
			case *ast.GenDecl:
				if n.Tok == token.CONST {
					inventoryConstants(pkg, n, add)
				}
			case *ast.ValueSpec:
				for i, value := range n.Values {
					if pkg == "secretsguard" && len(n.Names) == len(n.Values) {
						recordSelection(n.Names[i], value)
					}
					table, ok := value.(*ast.CompositeLit)
					if !ok || i >= len(n.Names) {
						continue
					}
					name := pkg + "." + n.Names[i].Name
					if name != "checkrun.stepSeverity" && name != "secretsguard.filesystemMCPReads" {
						continue
					}
					for _, row := range table.Elts {
						if pair, ok := row.(*ast.KeyValueExpr); ok {
							add(pair.Pos(), name+"."+types.ExprString(pair.Key)+"="+types.ExprString(pair.Value))
						}
					}
				}
			case *ast.CompositeLit:
				s.inventoryLiteral(f, n, elided, inv, add)
			case *ast.SelectorExpr:
				switch n.Sel.Name {
				case "Pass", "Continue", "Deny", "Context", "Error":
					if selectorPackage(f, n) == "contract" {
						name := "contract." + n.Sel.Name
						if !called[n] {
							name = "ref." + name
						}
						add(n.Pos(), name)
					}
				}
			case *ast.CallExpr:
				called[ast.Unparen(n.Fun)] = true
				name := types.ExprString(n.Fun)
				switch name {
				case "severityRank", "sqlDialect", "searchShortOption", "searchLongOption", "searchTakesValue",
					"typedMCPReadPaths", "parsePatternSeverity", "shape.operation.destructive", "rl.policy.setting":
					add(n.Pos(), name)
				case "legacy", "goPattern", "mustUpstream", "newOutcome":
					idx := 1
					if name == "mustUpstream" {
						idx = 2
					} else if name == "newOutcome" {
						idx = 0
					}
					if idx >= len(n.Args) {
						add(n.Pos(), name)
						continue
					}
					add(n.Pos(), name+"="+types.ExprString(n.Args[idx]))
				}
			case *ast.AssignStmt:
				if file == "secretsguard/secretsguard.go" && len(n.Lhs) == 1 && types.ExprString(n.Lhs[0]) == "state" {
					add(n.Pos(), "state="+types.ExprString(n.Rhs[0]))
				}
				for i, lhs := range n.Lhs {
					if id, ok := ast.Unparen(lhs).(*ast.Ident); ok && pkg == "secretsguard" && len(n.Lhs) == len(n.Rhs) {
						recordSelection(id, n.Rhs[i])
					}
					if sel, ok := lhs.(*ast.SelectorExpr); ok && selectors[sel.Sel.Name] {
						add(sel.Pos(), "assign."+sel.Sel.Name)
					}
				}
			}
		}
	}
	return sites
}

func selectorPackage(file *ast.File, sel *ast.SelectorExpr) string {
	pkg := types.ExprString(sel.X)
	for _, imp := range file.Imports {
		if imp.Name != nil && imp.Name.Name == pkg {
			path, _ := strconv.Unquote(imp.Path.Value)
			return filepath.Base(path)
		}
	}
	return pkg
}

// Follow aliases and defined types until the struct owner or collection
// syntax is visible. A cycle must not make an unreviewed site disappear.
func (s domainSource) resolveLiteral(typ domainType) (string, domainType) {
	seen := map[string]bool{}
	var owner string
	for {
		switch x := ast.Unparen(typ.expr).(type) {
		case *ast.StarExpr:
			typ.expr = x.X
			continue
		case *ast.Ident:
			owner = typ.file.Name.Name + "." + x.Name
		case *ast.SelectorExpr:
			owner = selectorPackage(typ.file, x) + "." + x.Sel.Name
		case *ast.StructType, *ast.ArrayType, *ast.MapType:
			return owner, typ
		default:
			return "", domainType{}
		}
		if seen[owner] {
			return "", domainType{}
		}
		seen[owner] = true
		next, ok := s.types[owner]
		if !ok {
			// Imported types outside the inventory keep their own contracts.
			if _, qualified := ast.Unparen(typ.expr).(*ast.SelectorExpr); qualified {
				return owner, typ
			}
			return "", domainType{}
		}
		typ = next
	}
}

func (s domainSource) inventoryLiteral(file *ast.File, n *ast.CompositeLit, elided map[*ast.CompositeLit]domainType, inv domainInventory, add func(token.Pos, string)) {
	typ := elided[n]
	if n.Type != nil {
		typ = domainType{file, n.Type}
	}
	owner, resolved := s.resolveLiteral(typ)
	if resolved.expr == nil {
		add(n.Pos(), "unresolved-literal")
		return
	}
	var index, elem ast.Expr
	switch x := ast.Unparen(resolved.expr).(type) {
	case *ast.ArrayType:
		elem = x.Elt
	case *ast.MapType:
		index, elem = x.Key, x.Value
	}
	fields := s.fields[owner]
	// A keyed literal can set only payload fields and still implicitly
	// construct a zero decision. Positional literals supply every field.
	for _, field := range fields {
		key := owner + "." + field
		if decisionFields[key] == "" && key != "releaseguard.deployOperation.name" {
			continue
		}
		if len(n.Elts) == 0 {
			add(n.Pos(), owner+".zero")
			break
		}
		if _, keyed := n.Elts[0].(*ast.KeyValueExpr); keyed && !slices.ContainsFunc(n.Elts, func(v ast.Expr) bool {
			pair, ok := v.(*ast.KeyValueExpr)
			return ok && types.ExprString(pair.Key) == field
		}) {
			add(n.Pos(), key+"=<omitted>")
		}
	}
	for i, v := range n.Elts {
		var name string
		if pair, ok := v.(*ast.KeyValueExpr); ok {
			if child, ok := pair.Key.(*ast.CompositeLit); ok && index != nil {
				elided[child] = domainType{resolved.file, index}
			}
			name = types.ExprString(pair.Key)
			v = pair.Value
		} else if i < len(fields) {
			name = fields[i]
		}
		if child, ok := v.(*ast.CompositeLit); ok && elem != nil {
			elided[child] = domainType{resolved.file, elem}
		}
		key := owner + "." + name
		role := inv.fields[key]
		switch role {
		case "", "data", "flag":
			continue
		case "wire", "typed":
			switch v.(type) {
			case *ast.BasicLit, *ast.Ident, *ast.SelectorExpr:
				key += "=" + types.ExprString(v)
			}
		}
		add(v.Pos(), key)
	}
}

func inventoryConstants(pkg string, decl *ast.GenDecl, add func(token.Pos, string)) {
	var kind string
	for _, spec := range decl.Specs {
		v := spec.(*ast.ValueSpec)
		if v.Type != nil {
			kind = types.ExprString(v.Type)
		} else if len(v.Values) > 0 {
			kind = ""
		}
		for i, id := range v.Names {
			switch {
			case pkg == "contract" && strings.HasPrefix(id.Name, "Kind"),
				pkg == "hookspec" && strings.HasPrefix(id.Name, "Exit"),
				pkg == "surface" && kind == "ID":
				if i < len(v.Values) {
					add(id.Pos(), id.Name+"="+types.ExprString(v.Values[i]))
				} else {
					add(id.Pos(), id.Name)
				}
			case kind != "" && types.Universe.Lookup(kind) == nil:
				add(id.Pos(), kind+"."+id.Name)
			}
		}
	}
}

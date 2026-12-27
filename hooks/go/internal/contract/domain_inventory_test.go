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
	fields     map[string][]string // declaration order, including grouped names
	fieldTypes map[string]string
	positions  map[string]token.Position
}

func loadDomainSource(t *testing.T) domainSource {
	t.Helper()
	src := domainSource{
		fset: token.NewFileSet(), files: map[string]*ast.File{},
		fields: map[string][]string{}, fieldTypes: map[string]string{}, positions: map[string]token.Position{},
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
			file, err := parser.ParseFile(src.fset, name, data, parser.SkipObjectResolution)
			if err != nil {
				t.Fatal(err)
			}
			src.files[name] = file
			src.indexFields(t, pkg, file)
		}
	}
	return src
}

func (s domainSource) indexFields(t *testing.T, pkg string, file *ast.File) {
	owners := map[*ast.StructType]string{}
	for node := range ast.Preorder(file) {
		switch n := node.(type) {
		case *ast.TypeSpec:
			if st, ok := n.Type.(*ast.StructType); ok {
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

func (s domainSource) missingFields(inv domainInventory) []string {
	var missing []string
	for _, name := range slices.Sorted(maps.Keys(s.positions)) {
		if inv.fields[name] == "" {
			missing = append(missing, fmt.Sprintf("%s: unclassified field %s", s.positions[name], name))
		}
	}
	return missing
}

func TestDomainInventory(t *testing.T) {
	src := loadDomainSource(t)
	inv := readDomainInventory(t)
	if missing := src.missingFields(inv); len(missing) > 0 {
		t.Fatal(strings.Join(missing, "\n"))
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
	t.Run("omitted_positional_severity", func(t *testing.T) {
		broken := inv
		broken.sites = maps.Clone(inv.sites)
		const key = "commandguard/patterns.go commandguard.threatPattern.severity"
		broken.sites[key]--
		got := broken.siteIssues(sites)
		if len(got) != 1 || !strings.HasPrefix(got[0], "commandguard/patterns.go:") || !strings.Contains(got[0], ": unclassified construction "+key+" ") {
			t.Fatalf("omission must identify the positional severity, got %v", got)
		}
	})
	t.Run("omitted_choice", func(t *testing.T) {
		broken := inv
		broken.fields = maps.Clone(inv.fields)
		delete(broken.fields, "contract.Outcome.kind")
		got := src.missingFields(broken)
		if len(got) != 1 || !strings.HasPrefix(got[0], "contract/outcome.go:") || !strings.HasSuffix(got[0], ": unclassified field contract.Outcome.kind") {
			t.Fatalf("omission must identify the declaration, got %v", got)
		}
	})
}

func (inv domainInventory) siteIssues(sites map[string][]token.Position) []string {
	var issues []string
	for _, key := range slices.Sorted(maps.Keys(sites)) {
		got, want := sites[key], inv.sites[key]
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
	// A selector assignment does not carry its receiver's type in syntax.
	// Overcount matching names so an unrelated write needs explicit review.
	selectors := map[string]bool{}
	// Private enum members introduced by a pending conversion are reconciled
	// with the inventory after the owner switches its field to that type.
	migrating := map[string]bool{}
	for field, role := range inv.fields {
		if role == "migrate" && s.fieldTypes[field] != "string" {
			pkg, _, _ := strings.Cut(field, ".")
			migrating[pkg+"."+s.fieldTypes[field]] = true
		}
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
		elided := map[*ast.CompositeLit]ast.Expr{}
		for node := range ast.Preorder(f) {
			switch n := node.(type) {
			case *ast.GenDecl:
				if n.Tok == token.CONST {
					inventoryConstants(pkg, n, migrating, add)
				}
			case *ast.ValueSpec:
				for i, value := range n.Values {
					table, ok := value.(*ast.CompositeLit)
					if !ok || i >= len(n.Names) {
						continue
					}
					name := pkg + "." + n.Names[i].Name
					if name != "checkrun.stepSeverity" && name != "releaseguard.destructiveOperations" {
						continue
					}
					for _, row := range table.Elts {
						if pair, ok := row.(*ast.KeyValueExpr); ok {
							add(pair.Pos(), name+"."+types.ExprString(pair.Key)+"="+types.ExprString(pair.Value))
						}
					}
				}
			case *ast.CompositeLit:
				s.inventoryLiteral(pkg, n, elided, inv, add)
			case *ast.CallExpr:
				name := types.ExprString(n.Fun)
				switch name {
				case "contract.Pass", "contract.Continue", "contract.Deny", "contract.Context", "contract.Error",
					"severityRank", "sqlDialect", "searchShortOption", "searchLongOption":
					add(n.Pos(), name)
				case "legacy", "goPattern", "mustUpstream":
					idx := 1
					if name == "mustUpstream" {
						idx = 2
					}
					if idx >= len(n.Args) {
						add(n.Pos(), name)
						continue
					}
					add(n.Pos(), name+"="+types.ExprString(n.Args[idx]))
				case "newOutcome":
					add(n.Pos(), name)
					if len(n.Args) > 0 {
						if arg, ok := n.Args[0].(*ast.BasicLit); ok {
							add(arg.Pos(), "newOutcome="+arg.Value)
						}
					}
				}
			case *ast.AssignStmt:
				for _, lhs := range n.Lhs {
					if sel, ok := lhs.(*ast.SelectorExpr); ok && selectors[sel.Sel.Name] {
						add(sel.Pos(), "assign."+sel.Sel.Name)
					}
				}
			}
		}
	}
	return sites
}

func (s domainSource) inventoryLiteral(pkg string, n *ast.CompositeLit, elided map[*ast.CompositeLit]ast.Expr, inv domainInventory, add func(token.Pos, string)) {
	typ := n.Type
	if typ == nil {
		typ = elided[n]
	}
	if typ == nil {
		return
	}
	var elem ast.Expr
	switch x := typ.(type) {
	case *ast.ArrayType:
		elem = x.Elt
	case *ast.MapType:
		elem = x.Value
	case *ast.StarExpr:
		typ = x.X
	}
	owner := types.ExprString(typ)
	if _, local := typ.(*ast.Ident); local {
		owner = pkg + "." + owner
	}
	fields := s.fields[owner]
	for i, v := range n.Elts {
		var name string
		if pair, ok := v.(*ast.KeyValueExpr); ok {
			name = types.ExprString(pair.Key)
			v = pair.Value
		} else if i < len(fields) {
			name = fields[i]
		}
		if child, ok := v.(*ast.CompositeLit); ok && elem != nil {
			elided[child] = elem
		}
		key := owner + "." + name
		role := inv.fields[key]
		switch role {
		case "", "data", "flag":
			continue
		case "review", "wire", "typed":
			switch v.(type) {
			case *ast.BasicLit, *ast.Ident, *ast.SelectorExpr:
				key += "=" + types.ExprString(v)
			}
		case "migrate":
			if lit, ok := v.(*ast.BasicLit); ok && !knownDomainLiteral(key, lit.Value) {
				key += "=" + lit.Value
			}
		}
		add(v.Pos(), key)
	}
}

// Typed identifiers may replace the old inputs during migration. Raw
// literals in these slots still need to belong to the original domain.
func knownDomainLiteral(key, value string) bool {
	switch key {
	case "commandguard.rule.severity", "commandguard.threatPattern.severity":
		return value == `"critical"` || value == `"high"` || value == `"medium"` || value == `"info"`
	default:
		// The outcome and secret owners already use constants or variables.
		return false
	}
}

func inventoryConstants(pkg string, decl *ast.GenDecl, migrating map[string]bool, add func(token.Pos, string)) {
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
			case kind != "" && types.Universe.Lookup(kind) == nil && !migrating[pkg+"."+kind]:
				add(id.Pos(), kind+"."+id.Name)
			}
		}
	}
}

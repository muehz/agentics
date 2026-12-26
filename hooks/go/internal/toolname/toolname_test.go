package toolname

import "testing"

func TestBase(t *testing.T) {
	cases := []struct {
		name string
		in   string
		want string
	}{
		// A local tool carries no namespace and must survive unchanged, so a
		// caller can normalize every name without branching first.
		{"local tool", "Bash", "Bash"},
		{"local tool with camel case", "NotebookEdit", "NotebookEdit"},
		{"bare server name", "create_pull_request", "create_pull_request"},

		// The four namespace spellings hosts use.
		{"double underscore", "mcp__github__create_pull_request", "create_pull_request"},
		{"dot", "github.create_pull_request", "create_pull_request"},
		{"slash", "github/create_pull_request", "create_pull_request"},
		{"colon", "github:create_pull_request", "create_pull_request"},
		{"hyphen", "github-mcp-server-create_pull_request", "create_pull_request"},
		{"hyphen alt", "github-mcp-server-get_file_contents", "get_file_contents"},
		{"custom alias hyphen", "my-github-delete_repository", "delete_repository"},

		// Mixed delimiters.
		{"mixed delimiters 1", "mcp__github-server__create_pull_request", "create_pull_request"},
		{"mixed delimiters 2", "github-mcp__create_pull_request", "create_pull_request"},

		// Local built-in tools.
		{"local built-in Bash", "Bash", "Bash"},
		{"local built-in PowerShell", "PowerShell", "PowerShell"},
		{"local built-in Write", "Write", "Write"},
		{"local built-in Edit", "Edit", "Edit"},
		{"local built-in MultiEdit", "MultiEdit", "MultiEdit"},

		// A single underscore is NOT a separator. Treating it as one would
		// reduce every snake_case server name to its last word, and
		// `request` would then gate a dozen unrelated tools.
		{"single underscore is not a separator", "get_file_contents", "get_file_contents"},
		{"single underscore with hyphen prefix", "github-mcp-server-create_pull_request_with_copilot", "create_pull_request_with_copilot"},
		{"force create pull request with hyphen", "force_create_pull_request", "force_create_pull_request"},

		// The reason this is a component comparison rather than a suffix
		// test. A neighbouring tool whose name ENDS in a gated name must
		// resolve to itself, so no rule holding the shorter name reaches it.
		{"longer neighbour keeps its own name",
			"mcp__github__create_pull_request_with_copilot", "create_pull_request_with_copilot"},
		{"prefixed neighbour keeps its own name",
			"mcp__github__force_create_pull_request", "force_create_pull_request"},

		// A gated name appearing anywhere but last names nothing.
		{"gated name in the namespace position", "mcp__create_pull_request__ping", "ping"},

		// Degenerate inputs must not invent a name a rule could match.
		{"empty", "", ""},
		{"separator only", "mcp__github__", ""},
		{"trailing dot", "github.", ""},
		{"trailing hyphen", "github-", ""},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := Base(c.in); got != c.want {
				t.Fatalf("Base(%q) = %q, want %q", c.in, got, c.want)
			}
		})
	}
}

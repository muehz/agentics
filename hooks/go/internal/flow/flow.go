package flow

import (
	"fmt"
	"io"
	"time"
)

// Run is the entry point for agx flow.
func Run(args []string, dir string, getenv func(string) string, now func() time.Time, stdout, stderr io.Writer) int {
	fmt.Fprintln(stderr, "usage: agx flow <command>")
	return 1
}

// StartupSummary returns an optional description of the current flow.
func StartupSummary(wd string, getenv func(string) string) string { return "" }

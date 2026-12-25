//go:build !windows

package main

import "os"

func isDigestEnvEnabled() bool {
	return os.Getenv(printDigestEnv) == "1"
}

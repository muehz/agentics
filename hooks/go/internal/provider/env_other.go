//go:build !windows

package provider

func getenvFast(string) (string, bool) {
	return "", false
}

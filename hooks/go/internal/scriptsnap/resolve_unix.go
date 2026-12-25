//go:build !windows

package scriptsnap

import "path/filepath"

// resolveExisting resolves the links in path, whether or not the final components exist. When a component is missing
// the rest is appended as written, so a missing file under a link into a protected directory still resolves there.
func resolveExisting(path string) (string, bool) {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		return resolved, true
	}
	return resolveByHand(path)
}

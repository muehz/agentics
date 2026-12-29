package hosttest

import (
	"github.com/muehz/agentics/hooks/go/internal/conformance/registration"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

// Registration is a single command field read from a provider hook config.
type Registration = registration.Registration

// Registrations reads the four shipped configs in registration.Read order.
func Registrations(hooksDir string) ([]Registration, error) {
	return registration.Read(hooksDir)
}

// Selected returns the pre-tool commands the host runs for nativeTool on goos.
func Selected(all []Registration, id surface.ID, nativeTool, goos string) ([]Registration, error) {
	return registration.Selected(all, id, nativeTool, goos)
}

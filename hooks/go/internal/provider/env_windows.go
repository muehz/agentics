//go:build windows

package provider

import (
	"syscall"
	"unicode/utf16"
)

// Pre-encoded UTF-16 environment variable names for the runtime roots queried
// on every hook invocation. Values are always read live via
// syscall.GetEnvironmentVariable and are never cached.
var (
	envKeyAGXVault          = mustUTF16Ptr("AGX_VAULT")
	envKeyClaudePluginRoot  = mustUTF16Ptr("CLAUDE_PLUGIN_ROOT")
	envKeyClaudePluginData  = mustUTF16Ptr("CLAUDE_PLUGIN_DATA")
	envKeyCopilotPluginRoot = mustUTF16Ptr("COPILOT_PLUGIN_ROOT")
	envKeyCopilotPluginData = mustUTF16Ptr("COPILOT_PLUGIN_DATA")
	envKeyPluginRoot        = mustUTF16Ptr("PLUGIN_ROOT")
	envKeyPluginData        = mustUTF16Ptr("PLUGIN_DATA")
)

func mustUTF16Ptr(s string) *uint16 {
	p, err := syscall.UTF16PtrFromString(s)
	if err != nil {
		panic(err)
	}
	return p
}

func knownEnvKeyPtr(key string) *uint16 {
	switch key {
	case "AGX_VAULT":
		return envKeyAGXVault
	case "CLAUDE_PLUGIN_ROOT":
		return envKeyClaudePluginRoot
	case "CLAUDE_PLUGIN_DATA":
		return envKeyClaudePluginData
	case "COPILOT_PLUGIN_ROOT":
		return envKeyCopilotPluginRoot
	case "COPILOT_PLUGIN_DATA":
		return envKeyCopilotPluginData
	case "PLUGIN_ROOT":
		return envKeyPluginRoot
	case "PLUGIN_DATA":
		return envKeyPluginData
	default:
		return nil
	}
}

// getenvFast reads a live Windows environment variable without heap allocation
// when the variable is unset (or empty) for known constant keys.
func getenvFast(key string) (string, bool) {
	if key == "" {
		return "", true
	}
	keyp := knownEnvKeyPtr(key)
	if keyp == nil {
		var err error
		keyp, err = syscall.UTF16PtrFromString(key)
		if err != nil {
			return "", true
		}
	}
	var stackBuf [256]uint16
	n, err := syscall.GetEnvironmentVariable(keyp, &stackBuf[0], uint32(len(stackBuf)))
	if n == 0 {
		return "", true
	}
	if err == nil && n < uint32(len(stackBuf)) {
		return utf16SliceToString(stackBuf[:n]), true
	}
	buf := make([]uint16, n+1)
	for {
		n2, err := syscall.GetEnvironmentVariable(keyp, &buf[0], uint32(len(buf)))
		if n2 == 0 {
			return "", true
		}
		if err == nil && n2 < uint32(len(buf)) {
			return utf16SliceToString(buf[:n2]), true
		}
		buf = make([]uint16, n2+1)
	}
}

func utf16SliceToString(u []uint16) string {
	if len(u) <= 256 {
		var ascii [256]byte
		allASCII := true
		for i, c := range u {
			if c >= 0x80 {
				allASCII = false
				break
			}
			ascii[i] = byte(c)
		}
		if allASCII {
			return string(ascii[:len(u)])
		}
	}
	return string(utf16.Decode(u))
}

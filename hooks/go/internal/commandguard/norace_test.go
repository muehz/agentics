//go:build !race

package commandguard

// raceSlowdown scales wall-clock bounds in tests; see race_test.go.
const raceSlowdown = 1

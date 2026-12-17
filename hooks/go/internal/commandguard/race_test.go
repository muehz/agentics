//go:build race

package commandguard

// raceSlowdown scales wall-clock bounds in tests: the race detector slows the guard several times over, so a bound
// tuned for a normal build fails under it without any change in complexity.
const raceSlowdown = 10

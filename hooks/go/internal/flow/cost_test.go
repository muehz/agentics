package flow

import "testing"

func countCost(t *testing.T) *costCounter {
	t.Helper()
	c := &costCounter{gitStarts: map[string]int{}}
	cost = c
	t.Cleanup(func() { cost = nil })
	return c
}

func (c *costCounter) reset() {
	clear(c.gitStarts)
}

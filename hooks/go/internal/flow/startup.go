package flow

import (
	"bytes"
	"errors"
	"io"
	"os"
)

// One optional startup hint shares a budget across Git metadata, live
// artifacts and saved approvals. Explicit commands use a nil budget.
type startupBudget struct {
	bytesLeft, linesLeft int
	tasksLeft, depsLeft  int
}

func newStartupBudget() *startupBudget {
	return &startupBudget{bytesLeft: 1 << 20, linesLeft: 16_384, tasksLeft: 1_024, depsLeft: 4_096}
}

var errStartupBudget = errors.New("flow startup budget exceeded")

func (b *startupBudget) read(r io.Reader) ([]byte, error) {
	if b == nil {
		return io.ReadAll(r)
	}
	// Read one extra byte to distinguish a complete file at the limit
	// from a truncated one. Partial inputs must never produce a hint.
	data, err := io.ReadAll(io.LimitReader(r, int64(b.bytesLeft)+1))
	if err != nil {
		return nil, err
	}
	if len(data) > b.bytesLeft {
		return nil, errStartupBudget
	}
	lines := bytes.Count(data, []byte{'\n'})
	if len(data) != 0 && data[len(data)-1] != '\n' {
		lines++
	}
	if lines > b.linesLeft {
		return nil, errStartupBudget
	}
	b.bytesLeft -= len(data)
	b.linesLeft -= lines
	return data, nil
}

// readFile keeps ordinary repository discovery independent of the
// optional hint's read budget.
func (s *startupConfig) readFile(path string) ([]byte, error) {
	if s == nil {
		return os.ReadFile(path)
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	return s.budget.read(f)
}

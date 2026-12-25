package checkrun

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"strings"

	"github.com/muehz/agentics/hooks/go/internal/hookspec"
)

// maxPayloadBytes bounds what a hook reads from stdin, so a hostile or
// runaway writer cannot exhaust memory before any check runs.
const maxPayloadBytes int64 = 64 << 20

var errPayloadTooLarge = errors.New("hook payload exceeds 64 MiB limit")

// readPayload reads the whole payload, refusing one over maxPayloadBytes. It
// reads one byte past the bound so an exact-size payload still passes.
func readPayload(reader io.Reader) ([]byte, error) {
	// Pre-size in-memory readers in one exact allocation instead of io.ReadAll's
	// 512 B doubling loop.
	switch r := reader.(type) {
	case *bytes.Reader:
		return readExactSized(r, r.Len())
	case *strings.Reader:
		return readExactSized(r, r.Len())
	case *bytes.Buffer:
		return readExactSized(r, r.Len())
	}

	const maxInitialAlloc = 1 << 20
	initCap := 4096
	if f, ok := reader.(*os.File); ok {
		if info, err := f.Stat(); err == nil && info.Mode().IsRegular() {
			size := info.Size()
			if off, err := f.Seek(0, io.SeekCurrent); err == nil && off >= 0 && off <= size {
				size -= off
			}
			if size > 0 {
				want := size + 1
				if want > maxInitialAlloc {
					want = maxInitialAlloc
				}
				initCap = int(want)
			}
		}
	}

	limit := int(maxPayloadBytes) + 1
	buf := make([]byte, 0, initCap)
	for {
		if len(buf) == cap(buf) {
			nextCap := cap(buf) * 2
			if nextCap > limit {
				nextCap = limit
			}
			grown := make([]byte, len(buf), nextCap)
			copy(grown, buf)
			buf = grown
		}
		end := cap(buf)
		if end > limit {
			end = limit
		}
		n, err := reader.Read(buf[len(buf):end])
		buf = buf[:len(buf)+n]
		if int64(len(buf)) > maxPayloadBytes {
			return nil, errPayloadTooLarge
		}
		if err != nil {
			if err == io.EOF {
				return buf, nil
			}
			return nil, err
		}
	}
}

func readExactSized(r io.Reader, n int) ([]byte, error) {
	if int64(n) > maxPayloadBytes {
		return nil, errPayloadTooLarge
	}
	if n == 0 {
		return []byte{}, nil
	}
	buf := make([]byte, n)
	_, err := io.ReadFull(r, buf)
	if err != nil {
		return nil, err
	}
	return buf, nil
}

// eventInput is what the input goroutine hands back.
type eventInput struct {
	event hookspec.Event
	fault fault
}

// readEvent reads, normalizes and reads back the event payload within the
// plan's input budget. It runs in its own goroutine so a stalled writer or a
// stalled normalize stage cannot hold the reply past the budget; on the
// deadline it closes stdin when it can, which ends a read blocked on it.
//
// The budget starts from a fresh context, not from the invocation's parent:
// the parent bounds the checks, and a payload that arrived in time is read
// whatever happens to the parent afterwards.
func readEvent(stages Stages, pl plan, surface, event string, stdin io.Reader) (hookspec.Event, fault) {
	ctx, cancel := context.WithTimeout(context.Background(), pl.inputBudget)
	defer cancel()
	done := make(chan eventInput, 1)
	go func() {
		result := eventInput{fault: noFault}
		defer func() {
			if recover() != nil {
				result = eventInput{fault: faultInputPanic}
			}
			done <- result
		}()
		payload, err := readPayload(stdin)
		if err != nil {
			result.fault = faultUnreadableInput
			return
		}
		normalized, malformed := stages.Normalize(surface, event, payload)
		if malformed != nil {
			result.fault = faultMalformedPayload
			return
		}
		if _, err := normalized.Read(); err != nil {
			result.fault = faultInvalidEvent
			return
		}
		result.event = normalized
	}()
	select {
	case result := <-done:
		if ctx.Err() != nil {
			return hookspec.Event{}, faultInputDeadline
		}
		return result.event, result.fault
	case <-ctx.Done():
		if closer, ok := stdin.(io.Closer); ok {
			_ = closer.Close()
		}
		return hookspec.Event{}, faultInputDeadline
	}
}

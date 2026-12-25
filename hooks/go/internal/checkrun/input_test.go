package checkrun

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/hookspec"
	"github.com/muehz/agentics/hooks/go/internal/provider"
)

type eventBlockingReader struct {
	closed chan struct{}
	once   sync.Once
}

func (r *eventBlockingReader) Read([]byte) (int, error) {
	<-r.closed
	return 0, io.ErrClosedPipe
}

func (r *eventBlockingReader) Close() error {
	r.once.Do(func() { close(r.closed) })
	return nil
}

func TestEventDispatchBoundsInputAndDecode(t *testing.T) {
	for _, mode := range []string{"read", "normalize"} {
		t.Run(mode, func(t *testing.T) {
			stages := Production()
			blockedReader := &eventBlockingReader{closed: make(chan struct{})}
			t.Cleanup(func() { _ = blockedReader.Close() })
			release := make(chan struct{})
			t.Cleanup(func() { close(release) })
			var reader io.Reader = blockedReader
			if mode == "normalize" {
				reader = strings.NewReader(`{}`)
				stages.Normalize = func(string, string, []byte) (hookspec.Event, *provider.Rendered) {
					<-release
					return hookspec.Event{}, nil
				}
			}
			pl := eventPlan
			pl.inputBudget = 20 * time.Millisecond
			done := make(chan eventInput, 1)
			go func() {
				event, fault := readEvent(stages, pl, "claude-code", "PreToolUse", reader)
				done <- eventInput{event: event, fault: fault}
			}()
			select {
			case result := <-done:
				if result.event.Present() || result.fault != faultInputDeadline || pl.cells[result.fault].outcome("", nil, nil).Payload() != "agx: event payload receive/decode deadline exceeded" {
					t.Fatalf("deadline did not reject input: %+v", result)
				}
			case <-time.After(time.Second):
				t.Fatal("event input/decode exceeded its budget")
			}
			if mode == "read" {
				select {
				case <-blockedReader.closed:
				default:
					t.Fatal("deadline did not close the invocation-owned reader")
				}
			}
		})
	}
}

func TestReadPayloadFastPathsAndBounds(t *testing.T) {
	sample := strings.Repeat(`{"a":1}`, 1000)

	t.Run("bytes.Reader", func(t *testing.T) {
		got, err := readPayload(bytes.NewReader([]byte(sample)))
		if err != nil || string(got) != sample {
			t.Fatalf("bytes.Reader: len=%d err=%v", len(got), err)
		}
		empty, err := readPayload(bytes.NewReader(nil))
		if err != nil || len(empty) != 0 {
			t.Fatalf("empty bytes.Reader: %q %v", empty, err)
		}
	})

	t.Run("strings.Reader", func(t *testing.T) {
		got, err := readPayload(strings.NewReader(sample))
		if err != nil || string(got) != sample {
			t.Fatalf("strings.Reader: len=%d err=%v", len(got), err)
		}
	})

	t.Run("bytes.Buffer", func(t *testing.T) {
		got, err := readPayload(bytes.NewBufferString(sample))
		if err != nil || string(got) != sample {
			t.Fatalf("bytes.Buffer: len=%d err=%v", len(got), err)
		}
	})

	t.Run("regular os.File with seek offset", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "payload.json")
		if err := os.WriteFile(path, []byte("SKIP"+sample), 0o600); err != nil {
			t.Fatal(err)
		}
		f, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if _, err := f.Seek(4, io.SeekStart); err != nil {
			t.Fatal(err)
		}
		got, err := readPayload(f)
		if err != nil || string(got) != sample {
			t.Fatalf("os.File: len=%d err=%v", len(got), err)
		}
	})

	t.Run("streaming reader exceeding initial 4KiB buffer", func(t *testing.T) {
		got, err := readPayload(struct{ io.Reader }{strings.NewReader(sample)})
		if err != nil || string(got) != sample {
			t.Fatalf("streaming reader: len=%d err=%v", len(got), err)
		}
	})

	t.Run("over-limit sized reader rejected immediately", func(t *testing.T) {
		if _, err := readExactSized(strings.NewReader(""), int(maxPayloadBytes)+1); !errors.Is(err, errPayloadTooLarge) {
			t.Fatalf("err = %v, want errPayloadTooLarge", err)
		}
	})
}

func TestRunChecksZeroChecksReturnsNil(t *testing.T) {
	if got := runChecks(context.Background(), Production(), productionPosture(), eventRequest("claude-code", hookspec.Event{}), nil); got != nil {
		t.Fatalf("zero checks = %+v, want nil", got)
	}
}

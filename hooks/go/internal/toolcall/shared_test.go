package toolcall

import (
	"context"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/contract"
	"github.com/muehz/agentics/hooks/go/internal/hookspec/hookspectest"
	"github.com/muehz/agentics/hooks/go/internal/shellwords"
	"github.com/muehz/agentics/hooks/go/internal/surface"
)

type countingScriptReader struct {
	scripts map[string]string
	calls   atomic.Int32
	gate    <-chan struct{}
	entered chan struct{}
	once    sync.Once
	panicOn string
}

func (r *countingScriptReader) ReadScript(path string) shellwords.ScriptRead {
	if r.panicOn != "" && strings.HasSuffix(path, r.panicOn) {
		panic("synthetic script reader panic")
	}
	r.calls.Add(1)
	if r.entered != nil {
		r.once.Do(func() { close(r.entered) })
	}
	if r.gate != nil {
		<-r.gate
	}
	return hookspectest.Scripts(r.scripts).ReadScript(path)
}

func TestSharedNilDelegatesDirectly(t *testing.T) {
	var shared *Shared
	ws := "/ws"
	event, err := contract.NewEvent(contract.EventParts{
		Surface:   surface.ClaudeCode,
		Cwd:       &ws,
		ToolName:  "Bash",
		ToolInput: map[string]any{"command": "bash t.sh"},
	})
	if err != nil {
		t.Fatal(err)
	}
	neutral, err := event.Read()
	if err != nil {
		t.Fatal(err)
	}
	call, err := shared.Read(neutral)
	if err != nil {
		t.Fatal(err)
	}
	reader := &countingScriptReader{scripts: map[string]string{"/ws/t.sh": "echo hi\n"}}
	got1 := shared.Inspect(context.Background(), call, reader)
	got2 := shared.Inspect(context.Background(), call, reader)
	if !reflect.DeepEqual(got1, got2) {
		t.Fatalf("nil Shared inspections differ: %+v vs %+v", got1, got2)
	}
	if reader.calls.Load() != 2 {
		t.Fatalf("nil Shared must parse per call, got %d script reads", reader.calls.Load())
	}
}

func TestSharedParsesOnceAcrossConcurrentCallers(t *testing.T) {
	ws := "/ws"
	event, err := contract.NewEvent(contract.EventParts{
		Surface:   surface.ClaudeCode,
		Cwd:       &ws,
		ToolName:  "Bash",
		ToolInput: map[string]any{"command": "bash t.sh"},
	})
	if err != nil {
		t.Fatal(err)
	}
	neutral, err := event.Read()
	if err != nil {
		t.Fatal(err)
	}

	var noParent context.Context // defaults to Background
	shared := NewShared(noParent)
	reader := &countingScriptReader{scripts: map[string]string{"/ws/t.sh": "echo ok\n"}}

	const workers = 6
	results := make([]Inspection, workers)
	var wg sync.WaitGroup
	wg.Add(workers)
	for i := range workers {
		go func(idx int) {
			defer wg.Done()
			call, err := shared.Read(neutral)
			if err != nil {
				t.Errorf("Read: %v", err)
				return
			}
			results[idx] = shared.Inspect(context.Background(), call, reader)
		}(i)
	}
	wg.Wait()

	if calls := reader.calls.Load(); calls != 1 {
		t.Fatalf("Shared parsed %d times across %d concurrent callers, want 1", calls, workers)
	}
	for i := 1; i < workers; i++ {
		if !reflect.DeepEqual(results[i], results[0]) {
			t.Fatalf("worker %d inspection differs from worker 0", i)
		}
	}
	if len(results[0].Source.Scripts) != 1 {
		t.Fatalf("expected script expansion in shared result: %+v", results[0].Source)
	}
}

func TestSharedShortDeadlineDoesNotAbortSibling(t *testing.T) {
	ws := "/ws"
	call := cwdCall(t, &ws, map[string]any{"command": "bash t.sh"})
	gate := make(chan struct{})
	release := sync.OnceFunc(func() { close(gate) })
	defer release()
	entered := make(chan struct{})
	reader := &countingScriptReader{
		scripts: map[string]string{"/ws/t.sh": "echo ok\n"},
		gate:    gate,
		entered: entered,
	}
	timeout := time.After(30 * time.Second)
	await := func(what string, result <-chan Inspection) Inspection {
		t.Helper()
		select {
		case got := <-result:
			return got
		case <-timeout:
			t.Fatalf("%s did not return", what)
			return Inspection{}
		}
	}

	shared := NewShared(context.Background())
	inspect := func(ctx context.Context) <-chan Inspection {
		result := make(chan Inspection, 1)
		go func() { result <- shared.Inspect(ctx, call, reader) }()
		return result
	}

	// The short-deadline caller starts the shared parse, so a parse bound to
	// its context would fail the sibling. Canceling it once the parse is under
	// way stands in for the deadline, which could expire before that.
	shortCtx, expire := context.WithCancel(context.Background())
	defer expire()
	short := inspect(shortCtx)
	select {
	case <-entered:
	case <-timeout:
		t.Fatal("the short-deadline caller did not start the shared parse")
	}
	healthy := inspect(context.Background())
	expire()
	shortRes := await("short-deadline caller", short)
	release()
	healthyRes := await("healthy sibling", healthy)

	if reader.calls.Load() != 1 {
		t.Fatalf("expected 1 shared script read, got %d", reader.calls.Load())
	}
	if len(shortRes.Policy.Invocations) == 0 || shortRes.Policy.Invocations[0].Inspectable || !shortRes.Policy.Invocations[0].Reason.Canceled() {
		t.Fatalf("short-deadline caller must fail closed as canceled: %+v", shortRes.Policy)
	}
	if len(healthyRes.Source.Scripts) != 1 || !healthyRes.Policy.Invocations[0].Inspectable {
		t.Fatalf("healthy sibling must receive the completed parse: %+v", healthyRes)
	}

	// An already-canceled late caller must still fail closed even after the
	// shared parse succeeded.
	lateCtx, lateCancel := context.WithCancel(context.Background())
	lateCancel()
	lateRes := shared.Inspect(lateCtx, call, reader)
	if len(lateRes.Policy.Invocations) == 0 || lateRes.Policy.Invocations[0].Inspectable || !lateRes.Policy.Invocations[0].Reason.Canceled() {
		t.Fatalf("already-canceled late caller must fail closed: %+v", lateRes.Policy)
	}
}

func TestSharedNoCommandAndNilContextAndPanicPropagation(t *testing.T) {
	shared := NewShared(context.Background())
	noCmd := executionCall(t, "claude-code", "Bash", nil, map[string]any{})
	probe := &hookspectest.CancelContext{Context: context.Background()}
	got := shared.Inspect(probe, noCmd, hookspectest.Scripts{})
	if probe.Calls != 0 || got.DataView != "" || len(got.Policy.Invocations) != 0 {
		t.Fatalf("no-command call parsed or consulted ctx: %+v calls=%d", got, probe.Calls)
	}

	// A caller without a context gets Background.
	var noContext context.Context
	cmd := commandCall(t, "claude-code", "Bash", "echo ok")
	got = shared.Inspect(noContext, cmd, nil)
	if len(got.Policy.Invocations) == 0 || !got.Policy.Invocations[0].Inspectable {
		t.Fatalf("nil ctx inspection failed: %+v", got)
	}

	// A panic inside the shared inspection goroutine must be recovered there
	// and re-panicked on the caller goroutine so checkrun catches it safely.
	ws := "/ws"
	panicShared := NewShared(context.Background())
	panicCall := cwdCall(t, &ws, map[string]any{"command": "bash boom.sh"})
	panicReader := &countingScriptReader{panicOn: "boom.sh"}
	for range 2 {
		var caught any
		func() {
			defer func() { caught = recover() }()
			panicShared.Inspect(context.Background(), panicCall, panicReader)
		}()
		if caught != "synthetic script reader panic" {
			t.Fatalf("panic not propagated to caller: got %v", caught)
		}
	}
}

func TestWritesManyTargetsUsesSeenMapWithoutDuplicates(t *testing.T) {
	files := make([]any, 0, 12)
	for i := range 10 {
		files = append(files, map[string]any{"path": "f" + string(rune('a'+i)) + ".txt", "content": "x"})
	}
	// Duplicate entries after the 8-target map threshold must still deduplicate.
	files = append(files, map[string]any{"path": "fa.txt", "content": "y"})
	files = append(files, map[string]any{"path": "fj.txt", "content": "z"})
	call, err := Read(buildEvent(t, obj("files", files)))
	if err != nil {
		t.Fatal(err)
	}
	w := call.Writes()
	if len(w.Targets) != 10 {
		t.Fatalf("Targets = %v (len %d), want 10 unique paths", w.Targets, len(w.Targets))
	}
}

func TestSharedRequireBoundContextFallsBackForWrappedProbes(t *testing.T) {
	var nilShared *Shared
	if nilShared.RequireBoundContext() != nil {
		t.Fatal("nil RequireBoundContext returned non-nil")
	}
	baseCtx := context.Background()
	if nilShared.BindContext(baseCtx) != baseCtx {
		t.Fatal("nil BindContext modified context")
	}

	ws := "/ws"
	call := cwdCall(t, &ws, map[string]any{"command": "bash t.sh"})
	reader := &countingScriptReader{scripts: map[string]string{"/ws/t.sh": "echo ok\n"}}
	shared := NewShared(baseCtx).RequireBoundContext()

	bound1 := shared.BindContext(baseCtx)
	bound2 := shared.BindContext(baseCtx)
	res1 := shared.Inspect(bound1, call, reader)
	res2 := shared.Inspect(bound2, call, reader)
	if !reflect.DeepEqual(res1, res2) || reader.calls.Load() != 1 {
		t.Fatalf("bound contexts did not share one parse: calls=%d", reader.calls.Load())
	}

	// Wrapping a bound context with a custom probe bypasses the shared cache
	// so the probe observes cancellation checks directly.
	probe := &hookspectest.CancelContext{Context: bound1}
	res3 := shared.Inspect(probe, call, reader)
	if !reflect.DeepEqual(res3, res1) || probe.Calls == 0 || reader.calls.Load() != 2 {
		t.Fatalf("wrapped probe did not run direct parse: probeCalls=%d reads=%d", probe.Calls, reader.calls.Load())
	}
}

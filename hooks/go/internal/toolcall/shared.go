package toolcall

import (
	"context"
	"sync"

	"github.com/muehz/agentics/hooks/go/internal/contract"
	"github.com/muehz/agentics/hooks/go/internal/shellwords"
)

// Shared caches one decoded Call and one shell Inspection across the checks
// of a single grouped pre-tool event. It is safe for concurrent use by
// multiple goroutines, and every method is nil-safe so single-check hooks and
// tests without a Shared value run Read and Call.Inspect directly with their
// own context.
type Shared struct {
	parent       context.Context
	requireBound bool

	callOnce sync.Once
	call     Call
	callErr  error

	inspectMu sync.Mutex
	inspect   *sharedInspect
}

type boundContext struct {
	context.Context
	shared *Shared
}

type sharedInspect struct {
	done     chan struct{}
	result   Inspection
	panicked any
}

// NewShared returns a Shared cache whose background shell inspection runs
// under parent. A nil parent defaults to context.Background().
func NewShared(parent context.Context) *Shared {
	if parent == nil {
		parent = context.Background()
	}
	return &Shared{parent: parent}
}

// RequireBoundContext restricts shared inspection to contexts returned by
// BindContext. Any caller whose Request.Context was replaced with a custom
// wrapper (such as a cancellation-checkpoint probe) falls back to direct
// Call.Inspect so its context observes every cancellation check.
// Call before sharing s across goroutines.
func (s *Shared) RequireBoundContext() *Shared {
	if s != nil {
		s.requireBound = true
	}
	return s
}

// BindContext marks ctx as a runner-owned check context eligible for shared
// inspection on s. A nil receiver returns ctx unchanged.
func (s *Shared) BindContext(ctx context.Context) context.Context {
	if s == nil {
		return ctx
	}
	return &boundContext{Context: ctx, shared: s}
}

// Read returns the event's decoded Call, computing it at most once per Shared
// instance. A nil receiver delegates directly to Read(event).
func (s *Shared) Read(event contract.NeutralEvent) (Call, error) {
	if s == nil {
		return Read(event)
	}
	s.callOnce.Do(func() {
		s.call, s.callErr = Read(event)
	})
	return s.call, s.callErr
}

// Inspect returns the shell Inspection for call, sharing a single parse across
// callers of the same event. The shared parse runs under the Shared parent
// context so one check's shorter deadline cancels only that caller without
// aborting healthy sibling checks. A nil receiver delegates directly to
// call.Inspect(ctx, scripts).
func (s *Shared) Inspect(ctx context.Context, call Call, scripts shellwords.ScriptReader) Inspection {
	if s == nil {
		return call.Inspect(ctx, scripts)
	}
	if s.requireBound {
		bc, ok := ctx.(*boundContext)
		if !ok || bc.shared != s {
			return call.Inspect(ctx, scripts)
		}
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if _, ok := call.Command(); !ok {
		return Inspection{execution: call.Execution()}
	}
	if ctx.Err() != nil {
		return canceledInspection(ctx, call)
	}

	s.inspectMu.Lock()
	inst := s.inspect
	if inst == nil {
		inst = &sharedInspect{done: make(chan struct{})}
		s.inspect = inst
		s.inspectMu.Unlock()
		go func() {
			defer func() {
				if r := recover(); r != nil {
					inst.panicked = r
				}
				close(inst.done)
			}()
			inst.result = call.Inspect(s.parent, scripts)
		}()
	} else {
		s.inspectMu.Unlock()
	}

	// Fast path when the shared inspection has already completed.
	select {
	case <-inst.done:
		if inst.panicked != nil {
			panic(inst.panicked)
		}
		if ctx.Err() != nil {
			return canceledInspection(ctx, call)
		}
		return inst.result
	default:
	}

	select {
	case <-inst.done:
		if inst.panicked != nil {
			panic(inst.panicked)
		}
		if ctx.Err() != nil {
			return canceledInspection(ctx, call)
		}
		return inst.result
	case <-ctx.Done():
		return canceledInspection(ctx, call)
	}
}

// canceledInspection builds a fail-closed canceled Inspection for a caller
// whose context expired before the shared inspection completed.
func canceledInspection(ctx context.Context, call Call) Inspection {
	execution := call.Execution()
	command, ok := call.Command()
	if !ok {
		return Inspection{execution: execution}
	}
	canceled := shellwords.ParseContext(ctx, "", execution.Dialect)
	if len(canceled.Invocations) > 0 {
		canceled.Invocations[0].Raw = command
	}
	return Inspection{
		Source:       canceled,
		Policy:       canceled,
		DataView:     command,
		DataCanceled: execution.Dialect == shellwords.PowerShell,
		execution:    execution,
	}
}

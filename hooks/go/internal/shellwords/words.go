// Package shellwords performs bounded lexical inspection of literal shell commands.
// It never expands variables, executes substitutions, or touches the filesystem.
package shellwords

import (
	"bytes"
	"context"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/muehz/agentics/hooks/go/internal/argv"
)

// Dialect selects the quoting, escaping, and operator rules used by Parse.
type Dialect uint8

const (
	// POSIX parses Bourne-style shell syntax with backslash escapes.
	POSIX Dialect = iota
	// PowerShell parses PowerShell syntax with backtick escapes.
	PowerShell
)

// Separator describes the operator that precedes an invocation.
type Separator uint8

const (
	// Start marks the first invocation in a command.
	Start Separator = iota
	// Sequence marks a semicolon or newline.
	Sequence
	// And marks a logical-and operator.
	And
	// Or marks a logical-or operator.
	Or
	// Pipe marks a pipeline operator.
	Pipe
	// Background marks a background operator.
	Background
	// Group marks an invocation in a grouped expression.
	Group
	// Substitution marks an invocation in a command substitution.
	Substitution
)

// Word is a parsed command word with its quote and expansion provenance. The
// argv package owns the type so that readers below this package can name it.
type Word = argv.Word

// Redirection is an input or output redirection attached to an invocation.
type Redirection struct {
	FD       int
	Operator string
	Target   Word
}

type wrapperSourceMeta struct {
	source string
	id     int
}

// Invocation is one executable context found in a shell command.
type Invocation struct {
	// EnvironmentResets retains env wrapper resets in outer-to-inner source order.
	EnvironmentResets []EnvironmentReset
	Words             []Word
	Wrappers          []Word
	// WrapperIDs identifies wrapper occurrences in Wrappers order, scoped to
	// one Parse result. Shared ancestors retain IDs; identical siblings do not.
	WrapperIDs     []int
	Assignments    []Word
	InputRedirects []Redirection
	// OutputRedirects are the redirects that open a file for writing, including those of the wrapper or script call the
	// invocation runs under: the command writes where its caller sends its output. Descriptor duplications such as 2>&1
	// are left out. Kept out of the encoded form.
	OutputRedirects []Redirection `json:"-"`
	Raw             string
	// Reason says why the invocation is not inspectable, the zero Refusal when nothing is refused. It encodes as the
	// text it renders, so the encoded form is the string it replaced.
	Reason Refusal
	// ownRedirects caches the invocation's own lexical redirects from parseRawSegment
	// so OwnRedirects avoids re-lexing Raw. Nil when there are no redirects.
	ownRedirects *[]Redirection
	// wrapperMeta locates a decoded command string inside its enclosing POSIX file.
	wrapperMeta *wrapperSourceMeta
	// SyntaxOperand is the literal file read by a syntax-only invocation.
	SyntaxOperand *Word `json:",omitempty"`
	// EnvironmentCall is lexical evidence for a PowerShell static setter.
	EnvironmentCall *PowerShellEnvironmentCall
	// Script marks an invocation parsed from the text of an inspected script.
	Script *ScriptOrigin `json:"script,omitempty"`
	Parent int
	// PipelineInputEdge identifies the stream entering this invocation.
	PipelineInputEdge int
	// PipelineOutputEdge identifies the stream leaving this invocation.
	PipelineOutputEdge int
	// Dialect is the syntax of this invocation, including wrapper children.
	Dialect Dialect
	Before  Separator
	// Inspection retains a Bash inspection operation without inventing a child.
	Inspection  InspectionRole `json:",omitempty"`
	Inspectable bool
	Complete    bool
	// PipelineInput marks an invocation inside a grouped command that receives
	// input from a preceding pipeline stage.
	PipelineInput bool
	// PipelineOutput marks an invocation inside a grouped command whose output
	// flows into a following pipeline stage.
	PipelineOutput bool
	// FuncDef marks a POSIX function declaration in its enclosing shell.
	FuncDef bool `json:"-"`
	// judged reports whether this invocation's own pinned-name assignments were
	// already judged by the script that produced it.
	judged bool
	// ownRedirectsKnown reports whether ownRedirects/ownRedirectsComplete were
	// captured during lexing and can be returned directly by OwnRedirects.
	ownRedirectsKnown    bool
	ownRedirectsComplete bool
}

// InspectionRole distinguishes nonexecuting metadata from a syntax file read.
type InspectionRole uint8

const (
	// NoInspection marks ordinary executable evidence.
	NoInspection InspectionRole = iota
	// BashMetadata marks an exact Bash help or version request.
	BashMetadata
	// BashSyntaxRead marks a Bash syntax check whose file still needs read policy.
	BashSyntaxRead
)

// EnvironmentReset is one env option that removes inherited variables.
// Occurrence identifies the env wrapper within one Parse result; Order is its
// option word offset. Name retains unresolved expansion evidence for unsets.
type EnvironmentReset struct {
	Occurrence int
	Order      int
	Dialect    Dialect
	All        bool
	Name       Word
}

// EnvironmentEffectKind distinguishes lexical environment writes and resets.
type EnvironmentEffectKind uint8

const (
	// EnvironmentAssignment carries a name=value word.
	EnvironmentAssignment EnvironmentEffectKind = iota
	// EnvironmentUnset carries an unset name with its expansion provenance.
	EnvironmentUnset
	// EnvironmentResetAll removes the inherited environment.
	EnvironmentResetAll
)

// EnvironmentEffect survives even when a wrapper emits no executable child.
// Occurrence identifies an env wrapper within a Parse result; zero identifies
// a shell assignment. Order is the word offset in that source context.
type EnvironmentEffect struct {
	Occurrence int
	Order      int
	Dialect    Dialect
	Kind       EnvironmentEffectKind
	Word       Word
}

// Result contains the invocations found by Parse.
type Result struct {
	Invocations []Invocation
	// EnvironmentEffects retains wrapper effects in source order, before
	// recursively parsed inner effects, independently of child emission.
	EnvironmentEffects []EnvironmentEffect
	// BareAssignments holds the assignments of segments that run no command,
	// such as `NAME=value;`. Such a segment changes a shell variable that a
	// later command inherits when it is exported, so it produces no
	// Invocation but stays visible to guards that read environment writes.
	BareAssignments []Word
	// Scripts records each script read as data during ParseScripts, once per
	// path, so a guard can log what it inspected.
	Scripts []ScriptRecord `json:"scripts,omitempty"`
	// ScriptCalls holds one entry per expanded script call, a nested call before the call that made it, so a guard can
	// judge the arguments each script received.
	ScriptCalls []ScriptCall `json:"scriptCalls,omitempty"`
}

const maxWrapperDepth = 4

// reserveCap bounds the capacity Parse reserves up front. Typical commands
// have fewer invocations and words than this; longer ones grow by append, so
// crafted input cannot inflate the reservation.
const reserveCap = 16

type rawSegment struct {
	raw                string
	parentSegment      int32
	groupID            int32
	pipelineInputEdge  int32
	pipelineOutputEdge int32
	// owner is the segment whose word or command the innermost substitution, backtick or process substitution around this
	// segment belongs to, -1 outside every one. The later commands of a substitution do not name it as a parent.
	owner int32
	// stderrPipeEdge is the pipeline edge a segment reads through |&. The splitter keeps marking |& as a pipe followed
	// by a background separator, which the other guards rely on; this field records that the segment is in fact the
	// next member of that pipeline. It is set only on a plain command: a group or process substitution after |& gets
	// afterBackground instead.
	stderrPipeEdge int32
	before         Separator
	literalData    bool
	pipelineInput  bool
	pipelineOutput bool
	// bracedWord marks the first segment after a { that the splitter opened as a group although a character other
	// than a blank follows it. bash takes { as a group only as a word of its own, so there it starts a word that
	// brace expansion may turn into another command: {cd,} sub runs cd sub.
	bracedWord bool
	// funcDef marks a segment whose text was cut off by a ( that opens a function body.
	funcDef bool
	// afterBackground marks the first segment emitted after a & separator. The separator a segment carries can be
	// overwritten by a group opener that follows the &, as in `x & { y; }`, so before alone does not tell.
	afterBackground bool
	// unterminated marks a segment whose text carries an unclosed parameter expansion captured from a case header or
	// pattern at EOF, so parseRawSegment fails closed even when lexSegment sees no unclosed quote.
	unterminated bool
}

type lexedSegment struct {
	words     []Word
	input     []Redirection
	redirects []Redirection
	// refusal is the last typed-form failure the lexer wrote: an ANSI-C escape it cannot decode, then at the end of the
	// segment an unterminated quote or a redirection without a target, which win when present.
	refusal Refusal
	// usedParamWord reports that parameterWords mode joined a braced ${...} span
	// that plain lexSegment would split differently; OwnRedirects falls back to
	// lexSegment when true.
	usedParamWord bool
}

// lexScratch holds reusable byte buffers for words that require unescaping or
// non-contiguous raw assembly, avoiding per-word heap allocations.
type lexScratch struct {
	textBuf []byte
	rawBuf  []byte
}

// parserPass counts submitted bytes independently of loop iterations or
// bytes consumed by a search. An early match may leave most input unread.
type parserPass struct{ calls, bytes, visits int64 }

func (pass *parserPass) submit(n int) {
	pass.calls++
	pass.bytes += int64(n)
}

// parserWork records a POSIX parse. Tokens include redirection targets.
// Nested visits include recursive commands and in-place group and
// substitution frames. Body walks count bytes through the closing line.
// Scanner counts cover submissions of script text by this parse. The
// scanner measures its own internal traversals separately.
// A fork copies the counters by value. Only adoption publishes its work,
// so an abandoned goroutine cannot change a completed measurement.
type parserWork struct {
	splits, lexes, rescans, searches                                   parserPass
	prescans, extents, bodies, blanks, comments, parameters, locations parserPass
	commands, commandBytes, tokens, nested                             int64
	scannerCalls, scannerBytes                                         int64
}

// Search visits count the prefix through the first match or the whole
// range on a miss, independent of the library's search implementation.
func (pass *parserPass) search(size, index, width int) {
	pass.submit(size)
	if index >= 0 {
		size = index + width
	}
	pass.visits += int64(size)
}

func (work *parserWork) indexByte(text string, c byte) int {
	index := strings.IndexByte(text, c)
	if work != nil {
		work.searches.search(len(text), index, 1)
	}
	return index
}

func (work *parserWork) cutByte(text string, c byte) (string, string, bool) {
	if i := work.indexByte(text, c); i >= 0 {
		return text[:i], text[i+1:], true
	}
	return text, "", false
}

func (work *parserWork) lastIndexByte(text string, c byte) int {
	index := strings.LastIndexByte(text, c)
	if work != nil {
		work.searches.submit(len(text))
		// Visit the suffix through the match, or the full range on a miss.
		work.searches.visits += int64(len(text) - max(index, 0))
	}
	return index
}

// containsAny searches for single-byte ASCII delimiters.
func (work *parserWork) containsAny(text, delimiters string) bool {
	index := strings.IndexAny(text, delimiters)
	if work != nil {
		work.searches.search(len(text), index, 1)
	}
	return index >= 0
}

func (work *parserWork) contains(text, needle string) bool {
	index := strings.Index(text, needle)
	if work != nil {
		work.searches.search(len(text), index, len(needle))
	}
	return index >= 0
}

func (work *parserWork) count(text, sep string) int {
	if work != nil {
		work.searches.submit(len(text))
		work.searches.visits += int64(len(text))
	}
	return strings.Count(text, sep)
}

func (p *parser) observer() *parserWork {
	if !p.observing {
		return nil
	}
	return &p.work
}

type parser struct {
	observing         bool
	work              parserWork
	ctx               context.Context
	dialect           Dialect
	result            Result
	nextPipelineEdge  int
	nextWrapperID     int
	wrapperIDs        []int
	environmentResets []EnvironmentReset
	nextEnvironmentID int
	environmentDepth  int
	script            scriptState
	// bareClaimed holds assignments owned by an expanded script or by a separate
	// typed child shell. The caller must not treat these as its own assignments.
	bareClaimed []bool
	// bareAt is aligned with Result.BareAssignments: the number of invocations recorded when each was found. An
	// invocation at that index or later was parsed after the assignment, including those of later lines. The
	// substitution children of the assignment's own segment are appended after it and so share its index although
	// they run before it; that is harmless for the operand proofs, because a proven constant has no children and a
	// proven temp's only child is its mktemp.
	bareAt []int
	// resetBase is the number of environment resets in force where the script being expanded was called; only the
	// resets beyond it belong to the script. Resets outside the script, such as the env -u PATH of a typed
	// `env -u PATH bash a.sh`, are not judged by this layer; a later change to the typed checks owns them.
	resetBase int
	// pendingCalls are the refused stand-ins for call prefixes, waiting for the line of the call in the script that
	// holds it.
	pendingCalls []pendingCall
	// lists holds the command lists being parsed, outermost first: the typed command, then each `-c` string or script
	// text that encloses the segment being parsed. A script call's working directory is replayed from them.
	lists []commandList
	// predecessorScanned and bareScanned count the invocations and bare assignments already judged as predecessors of a
	// typed script call, so each typed call resumes the scan where the last one stopped.
	predecessorScanned, bareScanned int
	// scriptSpellings are the paths script calls asked the reader for, kept for the write-target check.
	scriptSpellings []string
	// expansions counts the script calls that reached expansion, so a segment can tell whether it held one.
	expansions int
	// strayWrite retains a possible typed write whose invocation disappears during expansion.
	// typedFunction records a function definition in this shell. typedStateText is set
	// when the typed text assigns a pinned or state variable through a default-value expansion or an arithmetic
	// assignment, which leave no assignment word to judge.
	strayWrite, typedFunction, typedStateText bool
	unsafeSearchPath                          bool
}

func (p *parser) isBareClaimed(i int) bool {
	return i >= 0 && i < len(p.bareClaimed) && p.bareClaimed[i]
}

func (p *parser) claimBare(i int) {
	if i >= len(p.bareClaimed) {
		p.ensureBareClaimed(i + 1)
	}
	p.bareClaimed[i] = true
}

func (p *parser) ensureBareClaimed(n int) {
	if n <= len(p.bareClaimed) {
		return
	}
	if n <= cap(p.bareClaimed) {
		p.bareClaimed = p.bareClaimed[:n]
		return
	}
	newCap := max(cap(p.bareClaimed)*2, n)
	grown := make([]bool, n, newCap)
	copy(grown, p.bareClaimed)
	p.bareClaimed = grown
}

func (p *parser) claimBareRange(from, to int) {
	if from >= to {
		return
	}
	p.ensureBareClaimed(to)
	for i := from; i < to; i++ {
		p.bareClaimed[i] = true
	}
}

// newParser returns a parser for one ParseScripts call. The parse hook a test may replace is read here, once, so a
// forked parse never reads it.
func newParser(ctx context.Context, dialect Dialect, opts ScriptOptions) parser {
	p := parser{dialect: dialect, ctx: ctx, script: scriptState{opts: opts, host: opts.Host, parseHook: scriptParseHook}}
	if opts.Reader != nil {
		p.script.deadline = time.Now().Add(scriptCeiling)
	}
	return p
}

// fork returns a copy of p that shares no slice or map with it, so a copy that outlives its deadline can keep writing
// while the caller goes on. ctx and the reader are shared read-only. The cloned invocations still share their inner
// slices and pointers (Words, Assignments, Script and the rest) with the caller's and with every copy abandoned
// earlier, so parser code never writes through them: it replaces a slice or an origin with a new one (the operand
// rewrite clones Words, the pending-call pass makes a new origin, an append to InputRedirects clips first). Every
// reference-typed field of parser must be cloned here; a reflection test enforces it.
func (p *parser) fork() *parser {
	f := *p
	f.result.Invocations = slices.Clone(p.result.Invocations)
	f.result.EnvironmentEffects = slices.Clone(p.result.EnvironmentEffects)
	f.result.BareAssignments = slices.Clone(p.result.BareAssignments)
	f.result.Scripts = slices.Clone(p.result.Scripts)
	f.result.ScriptCalls = slices.Clone(p.result.ScriptCalls)
	f.script.callAssignments = slices.Clone(p.script.callAssignments)
	f.wrapperIDs = slices.Clone(p.wrapperIDs)
	f.environmentResets = slices.Clone(p.environmentResets)
	f.script.chain = slices.Clone(p.script.chain)
	f.script.ids = slices.Clone(p.script.ids)
	f.bareClaimed = slices.Clone(p.bareClaimed)
	f.bareAt = slices.Clone(p.bareAt)
	f.pendingCalls = slices.Clone(p.pendingCalls)
	f.lists = slices.Clone(p.lists)
	f.scriptSpellings = slices.Clone(p.scriptSpellings)
	for i := range f.lists {
		f.lists[i].segments = slices.Clone(p.lists[i].segments)
	}
	return &f
}

// commandList is one list of commands as one shell runs it: the typed command, a `-c` string or a script's text.
type commandList struct {
	// depth is the number of wrappers of the list itself. A command of the list that has more ran through a wrapper
	// of its own, such as env or bash, and so possibly in another process.
	depth int
	// grouped is true when the text holds ( ), { } or a backtick. The lexer marks only the first segment of a group,
	// substitution or function body, so a later cd inside one looks like a command of the list itself; a cd is never
	// proven while the list or an enclosing one is grouped. This over-refuses by design: such a character anywhere
	// in the text, even in ${X} or a quoted string, is enough once a cd has been seen.
	grouped bool
	// compoundCD is true when the text holds a compound-command keyword and either a directory-change word or a
	// character that lets a word expand to one at run time (see compoundWithDirectoryChange). Computed lazily in
	// cwdBefore from source when compoundChecked is false.
	compoundCD      bool
	compoundChecked bool
	// inLoop is true while the segment being parsed sits in a loop body or condition of this list or of a list that
	// encloses it, so a list nested in that segment knows its commands may run again.
	inLoop   bool
	source   string
	segments []segmentMark
}

// segmentMark is one segment of a list with the separator that the list's own text puts before it. Every segment is
// recorded, including one that leaves no invocation in this shell (a bare assignment, `command -v`, an empty `-c`
// string, a wrapped command): its separator still decides whether an earlier cd was backgrounded, piped or skipped.
type segmentMark struct {
	before Separator
	// first and end bound the invocations the segment produced. end is -1 while the segment is being parsed, which
	// holds for the segment that contains the call being resolved and for each one that started an enclosing list.
	first, end int
	// foreignPrefix is set when the parser skipped a leading word that the shell does not treat as a keyword, such as
	// If, "if" or -x. The shell then runs that word as the command, so a cd after it is not a cd of this shell.
	foreignPrefix bool
	// bracedWord is copied from the raw segment: the segment may be part of one brace-expanded command word, whose
	// expansion the parser never sees.
	bracedWord bool
	// sourcedFile is set when the segment sourced a file into this shell. The sourced text's own list, with its
	// separators, groups and compound commands, is gone by the time a later call is resolved, so its cds cannot be
	// replayed.
	sourcedFile bool
}

// Parse returns the effective invocations in command. Recognized execution
// wrappers are unwrapped only when every option and command token is literal.
func Parse(command string, dialect Dialect) Result {
	return ParseContext(context.Background(), command, dialect)
}

// ParseContext is Parse with cooperative cancellation for static PowerShell
// and Bash inspection proofs. Legacy lexical loops are not yet cooperatively
// cancellable.
func ParseContext(ctx context.Context, command string, dialect Dialect) Result {
	return ParseScripts(ctx, command, dialect, ScriptOptions{})
}

// ParseScripts is ParseContext with script-call expansion enabled when
// opts.Reader is set: supported local shell and PowerShell files are read as data
// and their child invocations carry their ScriptOrigin.
// The zero ScriptOptions gives exactly the ParseContext result.
//
// Script parses share one deadline, scriptCeiling from the start of the
// call; a script call that would run past it is refused as script-budget.
func ParseScripts(ctx context.Context, command string, dialect Dialect, opts ScriptOptions) Result {
	p := newParser(ctx, dialect, opts)
	return p.parse(command)
}

func (p *parser) parse(command string) Result {
	ctx, dialect, opts := p.ctx, p.dialect, p.script.opts
	p.parseCommand(command, dialect, nil, true, Start, -1, 0)
	if opts.Reader != nil {
		p.markTypedOpacity(command)
		p.checkScriptWrites()
	}
	if len(p.result.Invocations) == 0 {
		// The top-level reservation below must not turn "no invocations"
		// into an empty non-nil slice.
		p.result.Invocations = nil
	}
	if ctx.Err() != nil {
		// Preserve source and executable children, but revoke all literal-call
		// proofs and publish an uninspectable result before any guard can pass.
		for i := range p.result.Invocations {
			inv := &p.result.Invocations[i]
			inv.Inspection, inv.SyntaxOperand = NoInspection, nil
			if inv.EnvironmentCall != nil {
				inv.EnvironmentCall = &PowerShellEnvironmentCall{}
			}
			inv.Inspectable = false
			inv.Reason = cancelRefusal(inv.Dialect)
		}
		if len(p.result.Invocations) == 0 {
			p.result.Invocations = []Invocation{{Raw: command, Dialect: dialect, Reason: cancelRefusal(dialect)}}
		}
	}
	return p.result
}

func (p *parser) parseCommand(command string, dialect Dialect, wrappers []Word, complete bool, inherited Separator, parent int, depth int) {
	p.parseCommandCore(command, false, dialect, wrappers, complete, inherited, parent, depth)
}

func (p *parser) parseCommandStripped(command string, dialect Dialect, wrappers []Word, complete bool, inherited Separator, parent int, depth int) {
	p.parseCommandCore(command, true, dialect, wrappers, complete, inherited, parent, depth)
}

func (p *parser) parseCommandCore(command string, preStripped bool, dialect Dialect, wrappers []Word, complete bool, inherited Separator, parent int, depth int) {
	work := p.observer()
	if work != nil {
		work.commands++
		work.commandBytes += int64(len(command))
		if depth > 0 {
			work.nested++
		}
	}
	if dialect == PowerShell && p.script.opts.Reader != nil {
		mode := psModeTyped
		if len(p.script.chain) > 0 {
			mode = psModeScript
		}
		ps := parsePowerShell(p.ctx, command, mode, nil, &p.nextPipelineEdge)
		p.dispatchPowerShell(ps, nil, wrappers, complete, inherited, parent, depth)
		return
	}
	if dialect == POSIX && p.script.opts.Reader != nil && len(p.script.chain) == 0 && textAssignsState(command) {
		// Read before the heredoc bodies are cut: bash expands an unquoted body.
		p.typedStateText = true
	}
	if dialect == POSIX && !preStripped {
		command = work.stripHeredocBodies(command)
	}
	typed := p.script.opts.Reader != nil && len(p.script.chain) == 0
	segments := work.splitCommandSegments(p.ctx, command, dialect, &p.nextPipelineEdge, typed && dialect == POSIX)
	list := len(p.lists)
	cl := commandList{
		depth:           len(wrappers),
		grouped:         work.containsAny(command, "(){}`"),
		compoundChecked: p.script.opts.Reader == nil,
		segments:        make([]segmentMark, 0, len(segments)),
	}
	if p.script.opts.Reader != nil {
		cl.source = command
	}
	p.lists = append(p.lists, cl)
	defer func() { p.lists = p.lists[:list] }()
	if len(p.script.chain) > 0 {
		// Scripts are bounded by prescan (<= maxScriptLines / maxScriptTokens), so
		// reserve for the whole list at once. Grow stays geometric when a nested
		// list extends the result: an exact capacity would copy every earlier
		// invocation again for each list.
		p.result.Invocations = slices.Grow(p.result.Invocations, len(segments))
	} else if depth == 0 && p.result.Invocations == nil {
		p.result.Invocations = make([]Invocation, 0, min(len(segments), reserveCap))
	}
	// Snapshot immutable wrapper metadata once per command list instead of cloning
	// three slices on every invocation. Clipping ensures cap == len so any future
	// append allocates a fresh backing array.
	var sharedWrappers []Word
	if len(wrappers) > 0 {
		sharedWrappers = slices.Clip(slices.Clone(wrappers))
	}
	var sharedWrapperIDs []int
	if len(p.wrapperIDs) > 0 {
		sharedWrapperIDs = slices.Clip(slices.Clone(p.wrapperIDs))
	}
	var sharedResets []EnvironmentReset
	if len(p.environmentResets) > 0 {
		sharedResets = slices.Clip(slices.Clone(p.environmentResets))
	}
	var wordSlab []Word
	var slabPtr *[]Word
	if len(p.script.chain) > 0 {
		wordSlab = make([]Word, 0, min(len(segments)*3, 12288))
		slabPtr = &wordSlab
	} else if len(segments) >= 2 {
		wordSlab = make([]Word, 0, min(len(segments)*3, 64))
		slabPtr = &wordSlab
	}
	var scratch lexScratch
	segmentLast := make([]int, len(segments))
	for i := range segmentLast {
		segmentLast[i] = -1
	}
	var judge *concurrencyJudge
	if typed {
		judge = newConcurrencyJudge(segments, list > 0 && p.lists[list-1].inLoop)
	}
	first := true
	for i, segment := range segments {
		if segment.literalData {
			continue
		}
		before := segment.before
		if first && inherited != Start {
			before = inherited
		}
		resolvedParent := parent
		if pIdx := int(segment.parentSegment); pIdx >= 0 && pIdx < len(segmentLast) {
			resolvedParent = segmentLast[pIdx]
		}
		start := len(p.result.Invocations)
		// The mark keeps the separator of the list's own text: the first segment of a nested list inherits the
		// separator of the command that started it, which belongs to the enclosing list.
		p.lists[list].segments = append(p.lists[list].segments, segmentMark{before: segment.before, first: start, end: -1, bracedWord: segment.bracedWord})
		if segment.funcDef && typed && len(wrappers) == 0 {
			p.typedFunction = true
		}
		expanded := p.expansions
		if judge != nil {
			p.lists[list].inLoop = judge.enter(i)
		}
		p.parseRawSegmentWith(segment.raw, segment.unterminated, dialect, sharedWrappers, sharedWrapperIDs, sharedResets, complete, before, resolvedParent, depth, segment.pipelineInput, segment.pipelineOutput, int(segment.pipelineInputEdge), int(segment.pipelineOutputEdge), slabPtr, &scratch)
		if start < len(p.result.Invocations) && segment.funcDef {
			p.result.Invocations[start].FuncDef = true
		}
		if judge != nil {
			judge.leave(p, i, start, p.expansions > expanded, len(wrappers))
		}
		p.lists[list].segments[len(p.lists[list].segments)-1].end = len(p.result.Invocations)
		if len(p.result.Invocations) > start {
			segmentLast[i] = len(p.result.Invocations) - 1
			first = false
		}
	}
}

func (p *parser) parseSegment(raw string, dialect Dialect, wrappers []Word, complete bool, before Separator, parent int, depth int, pipelineInput, pipelineOutput bool, pipelineInputEdge, pipelineOutputEdge int) {
	var sharedWrappers []Word
	if len(wrappers) > 0 {
		sharedWrappers = slices.Clip(slices.Clone(wrappers))
	}
	var sharedWrapperIDs []int
	if len(p.wrapperIDs) > 0 {
		sharedWrapperIDs = slices.Clip(slices.Clone(p.wrapperIDs))
	}
	var sharedResets []EnvironmentReset
	if len(p.environmentResets) > 0 {
		sharedResets = slices.Clip(slices.Clone(p.environmentResets))
	}
	p.parseRawSegmentWith(raw, false, dialect, sharedWrappers, sharedWrapperIDs, sharedResets, complete, before, parent, depth, pipelineInput, pipelineOutput, pipelineInputEdge, pipelineOutputEdge, nil, nil)
}

func (p *parser) parseRawSegmentWith(raw string, unterminated bool, dialect Dialect, wrappers []Word, wrapperIDs []int, resets []EnvironmentReset, complete bool, before Separator, parent int, depth int, pipelineInput, pipelineOutput bool, pipelineInputEdge, pipelineOutputEdge int, slab *[]Word, scratch *lexScratch) {
	readerPOSIX := dialect == POSIX && p.script.opts.Reader != nil
	work := p.observer()
	lexed := work.lexSegmentInto(raw, dialect, readerPOSIX, slab, scratch)
	ownRedirectsKnown := !lexed.usedParamWord
	ownRedirectsComplete := !lexed.refusal.Refused()
	if unterminated && lexed.refusal == (Refusal{}) {
		lexed.refusal = formRefusal(formUnterminated)
	}
	typedPOSIX := readerPOSIX && len(p.script.chain) == 0
	words, assignments := work.stripPrefixes(lexed.words, typedPOSIX)
	if typedPOSIX {
		for _, assignment := range assignments {
			head, _, _ := work.cutByte(assignment.Raw, '=')
			if work.contains(head, "[$") {
				// A Bash array subscript can evaluate the index variable as arithmetic.
				p.typedStateText = true
			}
		}
	}
	if n := len(p.lists); n > 0 && len(p.lists[n-1].segments) > 0 {
		for _, w := range lexed.words[:len(lexed.words)-len(words)] {
			assignment := work.isAssignment(w.Text)
			if typedPOSIX {
				_, assignment = work.typedPOSIXAssignment(w)
			}
			if !assignment && !isOpenerKeyword(w, dialect) {
				p.lists[n-1].segments[len(p.lists[n-1].segments)-1].foreignPrefix = true
			}
		}
	}
	if len(words) == 0 {
		if lexed.refusal.Refused() && len(lexed.words) > 0 {
			words = lexed.words
			assignments = nil
		} else {
			p.noteStrayWrites(lexed.redirects)
			if typedPOSIX {
				for _, w := range assignments {
					if p.badSearchPath(w, dialect) {
						p.unsafeSearchPath = true
					}
				}
			}
			p.result.BareAssignments = append(p.result.BareAssignments, assignments...)
			for range assignments {
				p.bareAt = append(p.bareAt, len(p.result.Invocations))
			}
			if p.environmentDepth > 0 {
				for i, word := range assignments {
					if p.ctx.Err() != nil {
						break
					}
					p.result.EnvironmentEffects = append(p.result.EnvironmentEffects, EnvironmentEffect{Order: i, Dialect: dialect, Kind: EnvironmentAssignment, Word: word})
				}
			}
			return
		}
	}
	var ownRedirects *[]Redirection
	if ownRedirectsKnown && len(lexed.redirects) > 0 {
		clipped := slices.Clip(lexed.redirects)
		ownRedirects = &clipped
	}
	base := Invocation{
		EnvironmentResets:    resets,
		Dialect:              dialect,
		Words:                words,
		Wrappers:             wrappers,
		WrapperIDs:           wrapperIDs,
		Assignments:          slices.Clip(assignments),
		InputRedirects:       slices.Clip(lexed.input),
		OutputRedirects:      writeRedirects(lexed.redirects),
		ownRedirects:         ownRedirects,
		ownRedirectsKnown:    ownRedirectsKnown,
		ownRedirectsComplete: ownRedirectsComplete,
		Before:               before,
		Parent:               parent,
		Raw:                  raw,
		Inspectable:          true,
		Complete:             complete,
		PipelineInput:        pipelineInput,
		PipelineOutput:       pipelineOutput,
		PipelineInputEdge:    pipelineInputEdge,
		PipelineOutputEdge:   pipelineOutputEdge,
	}
	if dialect == PowerShell {
		base.EnvironmentCall = environmentCallMetadata(p.ctx, raw, words)
	}
	if lexed.refusal.Refused() {
		base.Inspectable = false
		base.Reason = lexed.refusal
		p.result.Invocations = append(p.result.Invocations, base)
		return
	}
	p.dispatchInvocation(base, psInvocationMeta{}, depth, len(lexed.redirects) != 0)
}

func (p *parser) dispatchInvocation(base Invocation, meta psInvocationMeta, depth int, redirected bool) {
	if p.script.opts.Reader != nil && len(p.script.chain) == 0 && redirectsToFiles(base.OutputRedirects) {
		// A script or metadata query can leave no typed invocation. Its output
		// still breaks the proof for a later call once this command has finished.
		defer func() { p.strayWrite = true }()
	}
	if p.script.opts.Reader != nil && meta.ModuleStripped {
		if rule := p.resolveModuleCommand(&base, &meta); rule != RuleNone {
			p.refuse(base, ruleRefusal(rule, nil))
			return
		}
	}
	if p.script.opts.Reader != nil && p.dispatchLocal(base, meta, depth) {
		return
	}
	words, assignments := base.Words, base.Assignments
	dialect, raw, wrappers := base.Dialect, base.Raw, base.Wrappers
	complete, before, parent := base.Complete, base.Before, base.Parent
	pipelineInput, pipelineOutput := base.PipelineInput, base.PipelineOutput
	pipelineInputEdge, pipelineOutputEdge := base.PipelineInputEdge, base.PipelineOutputEdge
	out := base.OutputRedirects
	exe := strings.ToLower(ExecutableName(words[0].Text))
	if p.script.opts.Reader != nil && len(p.script.chain) == 0 && len(words) == 1 && words[0].Literal && shellName(words[0], dialect) == "env" {
		// Without a child env prints its environment. Keep the real invocation for
		// guards that inspect environment access and for its output redirections.
		p.result.Invocations = append(p.result.Invocations, base)
		return
	}
	// A wrapper spelling reached through a local path may still be useful for
	// inspecting its children, but its own program has not been proven harmless.
	unprovenWrapper := isWrapper(exe) && (!words[0].Literal || shellName(words[0], dialect) != exe)
	if unprovenWrapper && p.script.opts.Reader != nil && len(p.script.chain) == 0 {
		p.strayWrite = true
	}
	if p.script.opts.Reader != nil && dialect == PowerShell && posixShellName(exe) {
		// POSIX shells parse native option spellings, including the operand
		// after --. Restore any dash normalized during cmdlet option parsing.
		words = slices.Clone(words)
		for i := 1; i < len(words); i++ {
			words[i].Text = scriptArgumentText(words[i], dialect)
		}
		base.Words = words
	}
	var reading wrapperReading
	if isWrapper(exe) {
		for i, word := range assignments {
			if p.ctx.Err() != nil {
				break
			}
			p.result.EnvironmentEffects = append(p.result.EnvironmentEffects, EnvironmentEffect{Order: i, Dialect: dialect, Kind: EnvironmentAssignment, Word: word})
		}
		// Only a literal env is the env program: only it numbers an occurrence, and only its reading's effects are
		// taken, by the env block below.
		if exe == "env" && words[0].Literal {
			p.nextEnvironmentID++
		}
		reading = readWrapper(p.ctx, exe, words, dialect, p.nextEnvironmentID)
	}
	var ownResets []EnvironmentReset
	if exe == "env" && words[0].Literal {
		previous := p.environmentResets
		effects := reading.effects
		p.result.EnvironmentEffects = append(p.result.EnvironmentEffects, effects...)
		var resets []EnvironmentReset
		for _, effect := range effects {
			if p.ctx.Err() != nil {
				break
			}
			if effect.Kind != EnvironmentAssignment {
				resets = append(resets, EnvironmentReset{Occurrence: effect.Occurrence, Order: effect.Order, Dialect: effect.Dialect, All: effect.Kind == EnvironmentResetAll, Name: effect.Word})
			}
		}
		ownResets = resets
		p.environmentResets = slices.Clip(append(append([]EnvironmentReset(nil), previous...), resets...))
		base.EnvironmentResets = p.environmentResets
		p.environmentDepth++
		defer func() { p.environmentResets = previous; p.environmentDepth-- }()
	}
	if !isWrapper(exe) {
		p.result.Invocations = append(p.result.Invocations, base)
		return
	}
	if depth >= maxWrapperDepth {
		base.Inspectable = false
		base.Reason = formRefusal(formWrapperDepth, exe)
		if p.script.opts.Reader != nil && words[0].Literal && (posixShellName(exe) || exe == "pwsh" || exe == "powershell") {
			// A script call past the bound gets the same named reason as a source nest past it, which expandScript
			// checks, unless the tool context already rules out every script call.
			_, isScript, _ := shellFileForm(exe, words)
			if isScript {
				base.Reason = ruleRefusal(RuleDepth, nil)
				if !p.script.opts.Context.AllowsNewProof() {
					base.Reason = ruleRefusal(RuleContextUnqualified, nil)
				}
			}
		}
		p.result.Invocations = append(p.result.Invocations, base)
		return
	}
	if dialect == POSIX && words[0].Raw == "bash" && words[0].Text == "bash" && words[0].Literal &&
		len(wrappers) == 0 && !redirected && complete && p.ctx.Err() == nil {
		if bashMetadataOnly(words) {
			base.Inspection = BashMetadata
		} else if len(words) == 3 && words[1].Literal && words[1].Text == "-n" && words[2].Literal && words[2].Text != "" && words[2].Text != "-" && !strings.HasPrefix(words[2].Text, "-") {
			base.Inspection, base.SyntaxOperand = BashSyntaxRead, &words[2]
		} else if len(words) == 4 && words[1].Literal && words[1].Text == "-n" && words[2].Literal && words[2].Text == "--" && words[3].Literal && words[3].Text != "" && words[3].Text != "-" {
			base.Inspection, base.SyntaxOperand = BashSyntaxRead, &words[3]
		}
		if base.Inspection != NoInspection && p.observer().bashInspectionSource(p.ctx, raw) {
			p.result.Invocations = append(p.result.Invocations, base)
			return
		}
		base.Inspection, base.SyntaxOperand = NoInspection, nil
	}
	if p.script.opts.Reader != nil && words[0].Literal {
		form, isScript, reason := shellFileForm(exe, words)
		if isScript {
			p.dispatchFile(base, form, &words[0], reason, depth)
			return
		}
	}
	childWords, childAssignments, childDialect, commandString, childComplete, inspectionOnly, reason := reading.child, reading.assignments, reading.dialect, reading.commandString, reading.complete, reading.inspectionOnly, reading.refusal
	if reason.Refused() {
		base.Inspectable = false
		base.Reason = reason
		p.result.Invocations = append(p.result.Invocations, base)
		return
	}
	if inspectionOnly {
		if p.script.opts.Reader != nil && (redirectsToFiles(out) || predecessorWrapperProblem(base.Wrappers, dialect) != RuleNone || prefixConstruct(assignments, base.EnvironmentResets, exe) != constructNone) {
			p.result.Invocations = append(p.result.Invocations, base)
		}
		return
	}
	nextWrappers := slices.Clip(append(append([]Word(nil), wrappers...), words[0]))
	p.nextWrapperID++
	p.wrapperIDs = append(p.wrapperIDs, p.nextWrapperID)
	defer func() { p.wrapperIDs = p.wrapperIDs[:len(p.wrapperIDs)-1] }()
	typedCall := p.script.opts.Reader != nil && len(p.script.chain) == 0
	fed := typedCall && (before == Pipe || pipelineInput || len(base.InputRedirects) > 0 || dialect == POSIX && invRedirectsStdin(&base))
	defer p.enterCall(append(slices.Clone(assignments), childAssignments...), fed)()
	if commandString != nil {
		if !commandString.Literal {
			base.Inspectable = false
			base.Reason = formRefusal(formCommandString, exe)
			p.result.Invocations = append(p.result.Invocations, base)
			return
		}
		start, callStart := len(p.result.Invocations), len(p.result.ScriptCalls)
		firstBare := len(p.result.BareAssignments)
		callerUnsafePath, callerStateText := p.unsafeSearchPath, p.typedStateText
		callerPredecessors, callerBareScanned := p.predecessorScanned, p.bareScanned
		p.parseCommand(commandString.Text, childDialect, nextWrappers, complete && childComplete, before, parent, depth+1)
		p.unsafeSearchPath, p.typedStateText = callerUnsafePath, callerStateText
		p.predecessorScanned, p.bareScanned = callerPredecessors, callerBareScanned
		if p.script.opts.Reader != nil && start == len(p.result.Invocations) && callStart == len(p.result.ScriptCalls) && redirectsToFiles(out) {
			p.result.Invocations = append(p.result.Invocations, base)
		}
		if typedCall && firstBare < len(p.result.BareAssignments) {
			p.claimBareRange(firstBare, len(p.result.BareAssignments))
		}
		p.inheritCallOutput(callStart, out)
		hasPrefixAssignments := len(assignments)+len(childAssignments) > 0
		for i := start; i < len(p.result.Invocations); i++ {
			inv := &p.result.Invocations[i]
			if len(p.script.chain) > 0 && dialect == POSIX && childDialect == PowerShell && inv.Script == nil {
				inv.wrapperMeta = &wrapperSourceMeta{source: raw, id: p.wrapperIDs[len(p.wrapperIDs)-1]}
			}
			inv.PipelineInput = inv.PipelineInput || pipelineInput
			inv.PipelineOutput = inv.PipelineOutput || pipelineOutput
			if pipelineInputEdge != 0 && inv.PipelineInputEdge == 0 {
				inv.PipelineInputEdge = pipelineInputEdge
			}
			if pipelineOutputEdge != 0 && inv.PipelineOutputEdge == 0 {
				inv.PipelineOutputEdge = pipelineOutputEdge
			}
			if len(base.InputRedirects) > 0 {
				inv.InputRedirects = append(slices.Clip(inv.InputRedirects), base.InputRedirects...)
			}
			if len(out) > 0 {
				inv.OutputRedirects = append(slices.Clip(inv.OutputRedirects), out...)
			}
			if hasPrefixAssignments {
				inv.Assignments = append(append(append([]Word(nil), assignments...), childAssignments...), inv.Assignments...)
			}
		}
		p.noteCallPrefix(start, raw, append(append([]Word(nil), assignments...), childAssignments...), ownResets, wrappers, p.wrapperIDs[:len(p.wrapperIDs)-1])
		return
	}
	childRaw := joinRaw(childWords)
	start, callStart := len(p.result.Invocations), len(p.result.ScriptCalls)
	if dialect == PowerShell && p.script.opts.Reader != nil {
		child := base
		child.Words, child.Wrappers, child.WrapperIDs = childWords, nextWrappers, slices.Clip(slices.Clone(p.wrapperIDs))
		child.Raw, child.Assignments, child.InputRedirects, child.OutputRedirects = childRaw, nil, nil, nil
		child.ownRedirects, child.ownRedirectsKnown, child.ownRedirectsComplete = nil, false, false
		child.Complete = complete && childComplete
		p.dispatchInvocation(child, psInvocationMeta{}, depth+1, false)
	} else {
		p.parseSegment(childRaw, childDialect, nextWrappers, complete && childComplete, before, parent, depth+1, pipelineInput, pipelineOutput, pipelineInputEdge, pipelineOutputEdge)
	}
	p.inheritCallOutput(callStart, out)
	hasPrefixAssignments := len(assignments)+len(childAssignments) > 0
	if hasPrefixAssignments || len(base.InputRedirects) > 0 || len(out) > 0 {
		for i := start; i < len(p.result.Invocations); i++ {
			inv := &p.result.Invocations[i]
			if hasPrefixAssignments {
				inv.Assignments = append(append(append([]Word(nil), assignments...), childAssignments...), inv.Assignments...)
			}
			if len(base.InputRedirects) > 0 {
				inv.InputRedirects = append(slices.Clip(inv.InputRedirects), base.InputRedirects...)
			}
			if len(out) > 0 {
				inv.OutputRedirects = append(slices.Clip(inv.OutputRedirects), out...)
			}
		}
	}
	p.noteCallPrefix(start, raw, append(append([]Word(nil), assignments...), childAssignments...), ownResets, wrappers, p.wrapperIDs[:len(p.wrapperIDs)-1])
}

// dispatchPowerShell maps parser-local parents and assignment boundaries onto the
// combined result. Expanding one local invocation can emit many children.
func (p *parser) dispatchPowerShell(ps psParseResult, origin *ScriptOrigin, wrappers []Word, complete bool, before Separator, parent, depth int) {
	list := len(p.lists)
	// A directory change in conditional or nested syntax cannot establish
	// a single cwd for every traversal of its surrounding statements.
	grouped, changesDir := false, false
	for i, inv := range ps.Invocations {
		grouped = grouped || inv.Before == Group || inv.Parent >= 0
		if len(inv.Words) > 0 {
			exe := shellName(inv.Words[0], PowerShell)
			changesDir = changesDir || isCD(exe, PowerShell) || isDirectoryStack(exe, PowerShell) || ps.Meta[i].Opaque == psOpaqueCommandExpansion
		}
	}
	p.lists = append(p.lists, commandList{depth: len(wrappers), grouped: grouped, compoundCD: grouped && changesDir, compoundChecked: true, segments: make([]segmentMark, 0, len(ps.Invocations))})
	defer func() { p.lists = p.lists[:list] }()
	if len(p.script.chain) > 0 {
		p.result.Invocations = slices.Grow(p.result.Invocations, len(ps.Invocations))
	}
	var sharedWrappers []Word
	if len(wrappers) > 0 {
		sharedWrappers = slices.Clip(slices.Clone(wrappers))
	}
	var sharedWrapperIDs []int
	if len(p.wrapperIDs) > 0 {
		sharedWrapperIDs = slices.Clip(slices.Clone(p.wrapperIDs))
	}
	var sharedResets []EnvironmentReset
	if len(p.environmentResets) > 0 {
		sharedResets = slices.Clip(slices.Clone(p.environmentResets))
	}
	parents := make([]int, len(ps.Invocations))
	var judge *concurrencyJudge
	if len(p.script.chain) == 0 {
		// PowerShell already supplies parsed owners and edges. Do not run
		// Bash keyword or heredoc recognition on its source text.
		segments := make([]rawSegment, len(ps.Invocations))
		for i, inv := range ps.Invocations {
			segments[i] = rawSegment{owner: int32(inv.Parent), pipelineInputEdge: int32(inv.PipelineInputEdge),
				pipelineOutputEdge: int32(inv.PipelineOutputEdge), afterBackground: inv.Before == Background}
		}
		judge = newConcurrencyJudge(segments, false)
	}
	mut := 0
	matched := false
	for i := 0; i <= len(ps.Invocations); i++ {
		// PowerShell locals do not mutate the environment. Only provider mutations
		// belong in the shared assignment stream used by POSIX predecessor checks.
		for mut < len(ps.EnvMutations) && ps.EnvMutations[mut].At == i {
			e := ps.EnvMutations[mut]
			if e.Pinned && len(p.script.chain) == 0 {
				name := strings.ToUpper(e.Name)
				if !e.LiteralName {
					name = "PATH"
				}
				w := Word{Text: name + "=" + e.Value, Raw: name + "=" + e.Value, Literal: e.LiteralName && e.LiteralValue}
				p.result.BareAssignments = append(p.result.BareAssignments, w)
				p.bareAt = append(p.bareAt, len(p.result.Invocations))
				p.typedStateText = true
				if p.badSearchPath(w, PowerShell) {
					p.unsafeSearchPath = true
				}
			}
			mut++
		}
		if i == len(ps.Invocations) {
			break
		}
		inv, meta := ps.Invocations[i], ps.Meta[i]

		start := len(p.result.Invocations)
		expanded := p.expansions
		p.lists[list].segments = append(p.lists[list].segments, segmentMark{before: inv.Before, first: start, end: -1})
		if inv.Parent >= 0 {
			inv.Parent = parents[inv.Parent]
		} else {
			inv.Parent = parent
		}
		if i == 0 && before != Start {
			inv.Before = before
		}
		inv.Wrappers, inv.WrapperIDs = sharedWrappers, sharedWrapperIDs
		inv.EnvironmentResets = sharedResets
		inv.Complete = complete && inv.Complete
		if len(inv.Words) > 0 {
			p.dispatchInvocation(inv, meta, depth, len(inv.InputRedirects)+len(inv.OutputRedirects) > 0)
		}
		if judge != nil {
			judge.leave(p, i, start, p.expansions > expanded, len(wrappers))
		}
		end := len(p.result.Invocations)
		if ps.Structural != psOpaqueNone && meta.Line == ps.StructuralLine {
			for _, child := range p.result.Invocations[start:end] {
				if child.Script == inv.Script && child.Reason.construct == powerShellConstruct(ps.Structural) {
					matched = true
				}
			}
		}
		if inv.Script != nil {
			for j := start; j < end; j++ {
				child := &p.result.Invocations[j]
				if child.Script == nil {
					child.Script = inv.Script
					child.Reason = child.Reason.locatedAt(inv.Script)
				}
			}
		}
		parents[i] = inv.Parent
		if end > start {
			parents[i] = start
		}
		p.lists[list].segments[len(p.lists[list].segments)-1].end = end
	}
	if ps.Structural != psOpaqueNone && !matched {
		inv := p.syntheticOpaque(powerShellConstruct(ps.Structural), origin, ps.StructuralLine, wrappers, parent, complete)
		inv.Dialect = PowerShell
		p.result.Invocations = append(p.result.Invocations, inv)
	}
}

func powerShellConstruct(kind psOpaqueKind) construct {
	switch kind {
	case psOpaqueEval:
		return constructEval
	case psOpaqueDotNetCall:
		return constructDotNetCall
	case psOpaqueDynamicCall:
		return constructDynamicCall
	case psOpaqueCommandExpansion:
		return constructCommandPositionExpansion
	case psOpaqueTrap:
		return constructTrap
	case psOpaqueAlias:
		return constructAlias
	case psOpaqueFunctionShadow:
		return constructFunctionShadow
	case psOpaquePinnedAssignment:
		return constructPinnedAssignment
	case psOpaqueSource:
		return constructSource
	case psOpaqueOtherShell:
		return constructOtherShell
	case psOpaqueBatchFile:
		return constructBatchFile
	case psOpaqueStdinToShell:
		return constructStdinToShell
	case psOpaqueDynamicC:
		return constructDynamicC
	case psOpaqueNestingDepth:
		return constructNestingDepth
	default:
		return constructUnsupportedSyntax
	}
}

// inheritCallOutput gives the script calls recorded from index start on, the call just expanded and those under it, the
// write redirects of the script call or wrapper they run under, as their invocations get them. A script that runs no
// command leaves no invocation to carry the redirect, and the shell still opens the target.
func (p *parser) inheritCallOutput(start int, output []Redirection) {
	if len(output) == 0 {
		return
	}
	for i := start; i < len(p.result.ScriptCalls); i++ {
		call := &p.result.ScriptCalls[i]
		call.OutputRedirects = append(slices.Clip(call.OutputRedirects), output...)
	}
}

// inheritCallContext gives the children of an expanded script call, from index start on, the pipeline position,
// input redirects and assignment prefixes of the call: the script's commands read and write what the call does.
func (p *parser) inheritCallContext(start int, assignments []Word, input, output []Redirection, pipelineInput, pipelineOutput bool, pipelineInputEdge, pipelineOutputEdge int) {
	if len(assignments) == 0 && len(input) == 0 && len(output) == 0 &&
		!pipelineInput && !pipelineOutput && pipelineInputEdge == 0 && pipelineOutputEdge == 0 {
		return
	}
	for i := start; i < len(p.result.Invocations); i++ {
		inv := &p.result.Invocations[i]
		inv.PipelineInput = inv.PipelineInput || pipelineInput
		inv.PipelineOutput = inv.PipelineOutput || pipelineOutput
		if pipelineInputEdge != 0 && inv.PipelineInputEdge == 0 {
			inv.PipelineInputEdge = pipelineInputEdge
		}
		if pipelineOutputEdge != 0 && inv.PipelineOutputEdge == 0 {
			inv.PipelineOutputEdge = pipelineOutputEdge
		}
		if len(input) > 0 {
			inv.InputRedirects = append(slices.Clip(inv.InputRedirects), input...)
		}
		if len(output) > 0 {
			inv.OutputRedirects = append(slices.Clip(inv.OutputRedirects), output...)
		}
		if len(assignments) > 0 {
			inv.Assignments = append(append([]Word(nil), assignments...), inv.Assignments...)
		}
	}
}

func bashMetadataOnly(words []Word) bool {
	return len(words) == 2 && words[1].Literal && (words[1].Text == "--version" || words[1].Text == "--help")
}

// bashInspectionSource excludes active pathname/brace/tilde expansion while
// preserving quoted file names. Polling spans whitespace as well as operands.
func bashInspectionSource(ctx context.Context, raw string) bool {
	return (*parserWork)(nil).bashInspectionSource(ctx, raw)
}

func (work *parserWork) bashInspectionSource(ctx context.Context, raw string) bool {
	if work != nil {
		work.rescans.submit(len(raw))
	}
	var quote byte
	nextCheck := 0
	for i := 0; i < len(raw); i++ {
		if work != nil {
			work.rescans.visits++
		}
		if i >= nextCheck {
			if ctx.Err() != nil {
				return false
			}
			nextCheck = i + (64 << 10)
		}
		c := raw[i]
		if c == '\\' && quote != '\'' {
			i++
			continue
		}
		if quote != 0 {
			if c == quote {
				quote = 0
			}
			continue
		}
		if c == '\'' || c == '"' {
			quote = c
			continue
		}
		switch c {
		case '*', '?', '[', '{', '}', '~':
			return false
		}
	}
	return quote == 0 && ctx.Err() == nil
}

func stripPrefixes(words []Word, typedPOSIX bool) ([]Word, []Word) {
	return (*parserWork)(nil).stripPrefixes(words, typedPOSIX)
}

func (work *parserWork) stripPrefixes(words []Word, typedPOSIX bool) ([]Word, []Word) {
	i := 0
	var assignments []Word
	// When all stripped prefixes are unmodified assignments at the start of words
	// (the common case for bare assignments and FOO=1 cmd), return a clipped
	// subslice of words with zero allocations.
	contiguous := true
	for i < len(words) {
		word := words[i]
		assignment := work.isAssignment(word.Text)
		if typedPOSIX {
			word, assignment = work.typedPOSIXAssignment(word)
		}
		if assignment {
			if contiguous && word == words[i] {
				i++
				continue
			}
			if contiguous {
				assignments = make([]Word, i, i+1)
				copy(assignments, words[:i])
				contiguous = false
			}
			assignments = append(assignments, word)
			i++
			continue
		}
		if typedPOSIX {
			if (contiguous && i > 0) || len(assignments) > 0 || !isOpenerKeyword(word, POSIX) {
				break
			}
		} else if text := strings.ToLower(word.Text); !isSegmentOpener(text) && !strings.HasPrefix(text, "-") {
			break
		}
		if contiguous {
			if i > 0 {
				assignments = make([]Word, i)
				copy(assignments, words[:i])
			}
			contiguous = false
		}
		i++
	}
	if contiguous && i > 0 {
		assignments = words[:i:i]
	}
	return words[i:], assignments
}

func (work *parserWork) typedPOSIXAssignment(word Word) (Word, bool) {
	left, value, ok := work.cutByte(word.Text, '=')
	rawLeft, _, rawOK := work.cutByte(word.Raw, '=')
	if !ok || !rawOK || rawLeft != left {
		return word, false
	}
	left = strings.TrimSuffix(left, "+")
	name := left
	if stem, subscript, indexed := work.cutByte(left, '['); indexed {
		index, closed := strings.CutSuffix(subscript, "]")
		if !closed || index == "" || !allDigits(index) && (!strings.HasPrefix(index, "$") || !work.isAssignment(strings.TrimPrefix(index, "$")+"=")) {
			return word, false
		}
		name = stem
	}
	if !work.isAssignment(name + "=") {
		return word, false
	}
	word.Text = name + "=" + value
	return word, true
}

func isSegmentOpener(word string) bool {
	switch word {
	case "if", "then", "elif", "else", "do", "while", "until", "!":
		return true
	default:
		return false
	}
}

// isOpenerKeyword reports whether w, skipped by stripPrefixes, is the keyword the shell reads it as: unquoted, and in
// bash spelled in lower case.
func isOpenerKeyword(w Word, dialect Dialect) bool {
	if w.Raw != w.Text {
		return false
	}
	if dialect == PowerShell {
		return isSegmentOpener(strings.ToLower(w.Text))
	}
	return isSegmentOpener(w.Text)
}

// isWrapper reports a command the parser looks through to the command it runs. The set is the script proof's own
// because it is lexing knowledge: it decides how the parser splits one invocation into the wrapper and the wrapped
// command, which the shared command vocabulary does not describe. parallel and watch are not in it, although the
// vocabulary marks them as running text they are handed. The wrappers table is the roster.
func isWrapper(exe string) bool {
	_, ok := wrappers[exe]
	return ok
}

// looksLikeDuration reports whether s has the shape of a GNU coreutils
// timeout DURATION: digits, an optional single decimal point, and an
// optional single-letter suffix (s, m, h, or d). It rejects arbitrary
// executables (e.g. "kubectl") that would otherwise slip into the duration
// slot and shift a real executable into a false "child" position.
func looksLikeDuration(s string) bool {
	if s == "" {
		return false
	}
	numPart := s
	switch s[len(s)-1] {
	case 's', 'm', 'h', 'd':
		numPart = s[:len(s)-1]
	}
	if numPart == "" {
		return false
	}
	dot := false
	for i := 0; i < len(numPart); i++ {
		c := numPart[i]
		if c == '.' {
			if dot {
				return false
			}
			dot = true
			continue
		}
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

func allDigits(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func joinRaw(words []Word) string {
	parts := make([]string, len(words))
	for i, word := range words {
		parts[i] = word.Raw
	}
	return strings.Join(parts, " ")
}

// ExecutableName returns a path-independent, case-preserving executable name.
func ExecutableName(word string) string {
	for i := len(word) - 1; i >= 0; i-- {
		if word[i] == '/' || word[i] == '\\' {
			word = word[i+1:]
			break
		}
	}
	if n := len(word); n > 4 && word[n-4] == '.' &&
		(word[n-3]|0x20) == 'e' && (word[n-2]|0x20) == 'x' && (word[n-1]|0x20) == 'e' {
		word = word[:n-4]
	}
	return word
}

// IsAssignment reports whether word is a literal NAME=value command prefix.
func IsAssignment(word string) bool {
	return (*parserWork)(nil).isAssignment(word)
}

func (work *parserWork) isAssignment(word string) bool {
	eq := work.indexByte(word, '=')
	if eq <= 0 {
		return false
	}
	if work != nil {
		work.rescans.submit(eq)
	}
	for i := 0; i < eq; i++ {
		if work != nil {
			work.rescans.visits++
		}
		c := word[i]
		letter := c == '_' || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z'
		digit := c >= '0' && c <= '9'
		if !letter && !(i > 0 && digit) {
			return false
		}
	}
	return true
}

func lexSegment(segment string, dialect Dialect) lexedSegment {
	return (*parserWork)(nil).lexSegmentInto(segment, dialect, false, nil, nil)
}

func isDoubleQuoteEscapable(c byte) bool {
	return c == '$' || c == '`' || c == '"' || c == '\\' || c == '\n'
}

func (work *parserWork) lexSegmentInto(segment string, dialect Dialect, parameterWords bool, slab *[]Word, scratch *lexScratch) lexedSegment {
	escape := byte('\\')
	if dialect == PowerShell {
		escape = '`'
	}
	if work != nil {
		work.lexes.submit(len(segment))
	}
	var out lexedSegment
	slabStart := 0
	if slab != nil {
		slabStart = len(*slab)
	} else {
		out.words = make([]Word, 0, min(work.count(segment, " ")+1, reserveCap))
	}
	var textBuf, rawBuf []byte
	if scratch != nil {
		textBuf = scratch.textBuf[:0]
		rawBuf = scratch.rawBuf[:0]
	}
	textStart, textEnd, textDirty := -1, 0, false
	rawStart, rawEnd, rawDirty := -1, 0, false

	appendRawSpan := func(a, b int) {
		if a >= b {
			return
		}
		if !rawDirty {
			if rawStart < 0 {
				rawStart, rawEnd = a, b
				return
			}
			if rawEnd == a {
				rawEnd = b
				return
			}
			rawBuf = append(rawBuf[:0], segment[rawStart:rawEnd]...)
			rawDirty = true
		}
		rawBuf = append(rawBuf, segment[a:b]...)
	}
	appendTextSpan := func(a, b int) {
		if a >= b {
			return
		}
		if !textDirty {
			if textStart < 0 {
				textStart, textEnd = a, b
				return
			}
			if textEnd == a {
				textEnd = b
				return
			}
			textBuf = append(textBuf[:0], segment[textStart:textEnd]...)
			textDirty = true
		}
		textBuf = append(textBuf, segment[a:b]...)
	}
	appendTextString := func(s string) {
		if s == "" {
			return
		}
		if !textDirty {
			if textStart >= 0 {
				textBuf = append(textBuf[:0], segment[textStart:textEnd]...)
			} else {
				textBuf = textBuf[:0]
			}
			textDirty = true
		}
		textBuf = append(textBuf, s...)
	}
	currentText := func() string {
		if textDirty {
			return string(textBuf)
		}
		if textStart < 0 {
			return ""
		}
		return segment[textStart:textEnd]
	}
	currentRaw := func() string {
		if rawDirty {
			return string(rawBuf)
		}
		if rawStart < 0 {
			return ""
		}
		return segment[rawStart:rawEnd]
	}
	resetBuffers := func() {
		textStart, textEnd, textDirty = -1, 0, false
		rawStart, rawEnd, rawDirty = -1, 0, false
		textBuf = textBuf[:0]
		rawBuf = rawBuf[:0]
	}

	started, single, double, quoted, literal := false, false, false, false, true
	substituted := false
	pendingFD, pendingOp := -1, ""
	flush := func() {
		if !started {
			return
		}
		if work != nil {
			work.tokens++
		}
		word := Word{Text: currentText(), Raw: currentRaw(), Quoted: quoted, Literal: literal, Substituted: substituted}
		if pendingOp != "" {
			out.redirects = append(out.redirects, Redirection{FD: pendingFD, Operator: pendingOp, Target: word})
			if pendingOp == "<" || pendingOp == "<>" {
				out.input = append(out.input, Redirection{FD: pendingFD, Operator: pendingOp, Target: word})
			}
			pendingFD, pendingOp = -1, ""
		} else if slab != nil {
			*slab = append(*slab, word)
		} else {
			out.words = append(out.words, word)
		}
		resetBuffers()
		started, quoted, literal = false, false, true
		substituted = false
	}
	for i := 0; i < len(segment); i++ {
		if work != nil {
			work.lexes.visits++
		}
		c := segment[i]
		if single {
			appendRawSpan(i, i+1)
			if c == '\'' {
				single = false
			} else {
				appendTextSpan(i, i+1)
			}
			continue
		}
		if double {
			appendRawSpan(i, i+1)
			switch c {
			case '"':
				double = false
			case escape:
				if i+1 < len(segment) && (dialect == PowerShell || isDoubleQuoteEscapable(segment[i+1])) {
					i++
					appendRawSpan(i, i+1)
					if segment[i] != '\n' {
						appendTextSpan(i, i+1)
					}
				} else {
					appendTextSpan(i, i+1)
				}
			case '$', '`':
				literal = false
				appendTextSpan(i, i+1)
				// A command substitution embedded in this double-quoted word
				// (echo "$(rm -rf /)") can itself carry nested double-quoted
				// text (echo "$(echo "x")"). Copy the whole substitution span
				// verbatim rather than toggling double per quote character it
				// contains, or a nested quote would be mistaken for the close
				// of this word's own outer quote and split the word wrong.
				if c == '$' && i+1 < len(segment) && segment[i+1] == '(' {
					substituted = true
					if end := work.heredocDollarParenEnd(segment, i); end > i {
						appendTextSpan(i+1, end)
						appendRawSpan(i+1, end)
						i = end - 1
					}
				} else if c == '`' {
					substituted = true
					if end := work.heredocBacktickEnd(segment, i); end > i {
						appendTextSpan(i+1, end)
						appendRawSpan(i+1, end)
						i = end - 1
					}
				}
			default:
				appendTextSpan(i, i+1)
			}
			continue
		}
		if c == escape {
			appendRawSpan(i, i+1)
			if i+1 < len(segment) {
				i++
				appendRawSpan(i, i+1)
				if segment[i] != '\n' {
					started = true
					appendTextSpan(i, i+1)
				}
			} else {
				started = true
			}
			continue
		}
		if dialect == POSIX && c == '$' && i+1 < len(segment) && segment[i+1] == '\'' {
			end := ansiCEnd(segment, i)
			span := segment[i:end]
			decoded, refusal := decodeANSI(span)
			started, quoted = true, true
			appendTextString(decoded)
			appendRawSpan(i, end)
			if refusal.Refused() {
				out.refusal = refusal
			}
			i = end - 1
			continue
		}
		switch c {
		case ' ', '\t', '\r', '\n':
			flush()
		case '\'':
			started, single, quoted = true, true, true
			appendRawSpan(i, i+1)
		case '"':
			started, double, quoted = true, true, true
			appendRawSpan(i, i+1)
		case '$', '`':
			started, literal = true, false
			appendTextSpan(i, i+1)
			appendRawSpan(i, i+1)
			end := -1
			if c == '$' && i+1 < len(segment) && segment[i+1] == '(' {
				substituted = true
				end = work.heredocDollarParenEnd(segment, i)
			} else if parameterWords && c == '$' && i+1 < len(segment) && segment[i+1] == '{' {
				end = work.plainParameterWordEnd(segment, i)
				if end > i {
					out.usedParamWord = true
				}
			} else if c == '`' && dialect == POSIX {
				substituted = true
				end = work.heredocBacktickEnd(segment, i)
			}
			if end > i {
				appendTextSpan(i+1, end)
				appendRawSpan(i+1, end)
				i = end - 1
			}
		case '<', '>':
			fd := -1
			if started && !quoted {
				ts := currentText()
				if len(ts) > 0 && ((ts[0] >= '0' && ts[0] <= '9') || ts[0] == '-' || ts[0] == '+') {
					if n, err := strconv.Atoi(ts); err == nil {
						fd = n
						resetBuffers()
						started = false
					} else {
						flush()
					}
				} else {
					flush()
				}
			} else {
				flush()
			}
			op := segment[i : i+1]
			if i+1 < len(segment) {
				next := segment[i+1]
				if next == c || c == '<' && (next == '>' || next == '&' || next == '(') || c == '>' && (next == '&' || next == '|') {
					i++
					op = segment[i-1 : i+1]
					if op == "<<" && i+1 < len(segment) && (segment[i+1] == '<' || segment[i+1] == '-') {
						i++
						op = segment[i-2 : i+1]
					}
				}
			}
			pendingFD, pendingOp = fd, op
		case '&':
			if i+1 < len(segment) && segment[i+1] == '>' {
				i++
				pendingFD, pendingOp = -1, ">"
				continue
			}
			started = true
			appendTextSpan(i, i+1)
			appendRawSpan(i, i+1)
		default:
			started = true
			appendTextSpan(i, i+1)
			appendRawSpan(i, i+1)
		}
	}
	flush()
	if scratch != nil {
		scratch.textBuf = textBuf[:0]
		scratch.rawBuf = rawBuf[:0]
	}
	if single || double {
		out.refusal = formRefusal(formUnterminated)
	} else if pendingOp != "" {
		out.refusal = formRefusal(formRedirection, pendingOp)
	}
	if slab != nil {
		if len(*slab) > slabStart {
			out.words = (*slab)[slabStart:len(*slab):len(*slab)]
		}
	} else if len(out.words) == 0 {
		out.words = nil
	}
	return out
}

// A plain braced parameter word can contain whitespace in its pattern or
// alternative value. Leave complex quoting and command spans to the lexer.
func plainParameterWordEnd(source string, start int) int {
	return (*parserWork)(nil).plainParameterWordEnd(source, start)
}

func (work *parserWork) plainParameterWordEnd(source string, start int) int {
	if work != nil {
		work.rescans.submit(len(source) - start)
	}
	if start+2 >= len(source) || !isASCIILetter(source[start+2]) && source[start+2] != '_' {
		return -1
	}
	for i := start + 2; i < len(source); i++ {
		if work != nil {
			work.rescans.visits++
		}
		switch source[i] {
		case '\'', '"', '`', '\\', '(', ')', '{':
			return -1
		case '}':
			return i + 1
		}
	}
	return -1
}

// Logical operators inside a simple Bash test separate conditions, not shell
// commands. More complex tests keep the original scanning and refusal paths.
func plainBashConditionEnd(source string, start int) int {
	return (*parserWork)(nil).plainBashConditionEnd(source, start)
}

func (work *parserWork) plainBashConditionEnd(source string, start int) int {
	if work != nil {
		work.rescans.submit(len(source) - start)
	}
	var quote byte
	for i := start + 2; i < len(source); i++ {
		if work != nil {
			work.rescans.visits++
		}
		c := source[i]
		if quote == '\'' {
			if c == quote {
				quote = 0
			}
			continue
		}
		if c == '\\' {
			if quote == 0 && i+1 < len(source) && strings.ContainsRune(" \t\r\n", rune(source[i+1])) {
				return -1
			}
			i++
			continue
		}
		if c == '`' || c == '$' && i+1 < len(source) && strings.ContainsRune("({'\"", rune(source[i+1])) {
			return -1
		}
		if quote == '"' {
			if c == quote {
				quote = 0
			}
			continue
		}
		switch c {
		case '\'', '"':
			quote = c
		case '<', '>', '#', ';', '\r', '(', ')':
			return -1
		case '&', '|':
			if i+1 == len(source) || source[i+1] != c {
				return -1
			}
			i++
		case '[':
			if i+1 < len(source) && source[i+1] == '[' {
				return -1
			}
		case ']':
			if i+1 < len(source) && source[i+1] == ']' {
				if strings.ContainsRune(" \t\n", rune(source[i-1])) &&
					(i+2 == len(source) || strings.ContainsRune(" \t\n;|&)", rune(source[i+2]))) {
					return i + 2
				}
				return -1
			}
		}
	}
	return -1
}

func (work *parserWork) bashConditionPrefix(prefix string) bool {
	lexed := work.lexSegmentInto(prefix, POSIX, false, nil, nil)
	if lexed.refusal.Refused() || len(lexed.redirects) != 0 {
		return false
	}
	for _, word := range lexed.words {
		if !isOpenerKeyword(word, POSIX) {
			return false
		}
	}
	return true
}

func splitSegments(command string, dialect Dialect, nextPipelineEdge *int) []rawSegment {
	return splitSegmentsContext(context.Background(), command, dialect, nextPipelineEdge)
}

func splitSegmentsContext(ctx context.Context, command string, dialect Dialect, nextPipelineEdge *int) []rawSegment {
	return (*parserWork)(nil).splitCommandSegments(ctx, command, dialect, nextPipelineEdge, false)
}

// segBuf accumulates one command segment from src, returning a zero-copy
// substring of src whenever the segment is a contiguous slice of src and
// falling back to a single reusable byte buffer otherwise.
type segBuf struct {
	src   string
	start int
	end   int
	dirty bool
	buf   []byte
}

func (s *segBuf) empty() bool {
	if s.dirty {
		return len(s.buf) == 0
	}
	return s.start < 0 || s.start >= s.end
}

func (s *segBuf) reset() {
	s.start = -1
	s.end = 0
	s.dirty = false
	s.buf = s.buf[:0]
}

func (s *segBuf) writeSpan(a, b int) {
	if a >= b {
		return
	}
	if !s.dirty {
		if s.start < 0 {
			s.start, s.end = a, b
			return
		}
		if s.end == a {
			s.end = b
			return
		}
		s.buf = append(s.buf[:0], s.src[s.start:s.end]...)
		s.dirty = true
	}
	s.buf = append(s.buf, s.src[a:b]...)
}

func (s *segBuf) writeString(str string) {
	if str == "" {
		return
	}
	if !s.dirty {
		if s.start >= 0 {
			s.buf = append(s.buf[:0], s.src[s.start:s.end]...)
		} else {
			s.buf = s.buf[:0]
		}
		s.dirty = true
	}
	s.buf = append(s.buf, str...)
}

func (s *segBuf) view() string {
	if s.dirty {
		return string(s.buf)
	}
	if s.start < 0 {
		return ""
	}
	return s.src[s.start:s.end]
}

func (s *segBuf) isBlank() bool {
	if s.dirty {
		return len(bytes.TrimSpace(s.buf)) == 0
	}
	if s.start < 0 {
		return true
	}
	return strings.TrimSpace(s.src[s.start:s.end]) == ""
}

func (s *segBuf) take() string {
	var raw string
	if s.dirty {
		if len(s.buf) > 0 {
			raw = string(s.buf)
		}
	} else if s.start >= 0 {
		raw = s.src[s.start:s.end]
	}
	s.reset()
	return raw
}

func (work *parserWork) splitCommandSegments(ctx context.Context, command string, dialect Dialect, nextPipelineEdge *int, proveData bool) []rawSegment {
	if work != nil {
		work.splits.submit(len(command))
	}
	type caseState uint8
	const (
		caseSubject caseState = iota
		caseNeedIn
		casePattern
		caseBody
	)
	type caseFrame struct {
		state              caseState
		frameDepth         int
		leadingParen       bool
		patternHasToken    bool
		patternParenDepth  int
		afterPipe          bool
		lastPatternByte    byte
		lastPatternByteRaw bool
	}
	type braceEntry struct {
		frameDepth int
		isGroup    bool
	}
	type frame struct {
		dataOpener        byte
		closing           byte
		outerDouble       bool
		outerParamDepth   int
		outerCmdPos       bool
		outerAfterTime    bool
		outerTokStarted   bool
		outerTokLiteral   bool
		isSubst           bool
		parentSegment     int
		groupID           int
		groupStart        int
		pipelineInput     bool
		pipelineInputEdge int
		// substitution marks an interrupted enclosing command.
		// reserved is the index of that word's segment, appended empty when the
		// substitution opened so child segments can name it as their parent
		// before its text is complete. outer* and openAt restore the
		// interrupted text when the substitution closes.
		substitution bool
		reserved     int
		openAt       int
		outerStart   int
		outerEnd     int
		outerDirty   bool
		outerText    string
	}
	segCap := 4
	if len(command) >= 64 {
		segCap = min(work.count(command, "\n")*3/2+8, len(command)/6+8)
	}
	segments := make([]rawSegment, 0, segCap)
	b := segBuf{src: command, start: -1}
	powershell := dialect == PowerShell
	inSingle, inDouble := false, false
	unterminatedANSI := false
	parameterDepth := 0
	braceDepth := 0
	before := Start
	parentSegment := -1
	wordStart := true
	onlyWhitespace := true
	cmdPos := true
	afterTime := false
	funcHeader := 0
	var curTokBuf [8]byte
	curTokLen := 0
	curTokStarted := false
	curTokLiteral := true
	var caseStack []caseFrame
	var braceStack []braceEntry
	nextGroupID := 0
	lastClosedGroupID := 0
	lastClosedGroupStart := 0
	pendingPipelineEdge := 0
	pendingOutputEdge := 0
	pendingFill := -1
	pendingBraced := false
	pendingFuncDef := false
	pendingBackground, pendingStderrEdge := false, 0
	// groupAfterStderrPipe turns a |& whose consumer is a group or process substitution into a background mark, which
	// is the stricter of the two for the guards that read it.
	groupAfterStderrPipe := func() {
		if pendingStderrEdge != 0 {
			pendingStderrEdge, pendingBackground = 0, true
		}
	}
	var frames []frame
	arithmeticAt := -1
	activeCase := func() *caseFrame {
		if powershell || len(caseStack) == 0 {
			return nil
		}
		top := &caseStack[len(caseStack)-1]
		if len(frames) != top.frameDepth {
			return nil
		}
		return top
	}
	inActiveCaseHeaderOrPattern := func() bool {
		top := activeCase()
		return top != nil && top.state != caseBody
	}
	resetTok := func() {
		curTokLen = 0
		curTokStarted = false
		curTokLiteral = true
	}
	markTokNonLiteral := func() {
		curTokLen = 0
		curTokStarted = true
		curTokLiteral = false
		if funcHeader == 2 {
			funcHeader = 0
		}
	}
	appendCurTok := func(c byte) {
		curTokStarted = true
		if funcHeader == 2 {
			funcHeader = 0
		}
		if curTokLiteral {
			if curTokLen < len(curTokBuf) {
				curTokBuf[curTokLen] = c
				curTokLen++
			} else {
				curTokLiteral = false
			}
		}
	}
	curTokEquals := func(s string) bool {
		return curTokLen == len(s) && string(curTokBuf[:curTokLen]) == s
	}
	resetPendingBoundary := func() {
		before = Sequence
		parentSegment = -1
		pendingPipelineEdge = 0
		pendingOutputEdge = 0
		pendingBraced = false
		pendingBackground = false
		pendingStderrEdge = 0
		lastClosedGroupID = 0
		lastClosedGroupStart = 0
	}
	abortCasePattern := func() {
		b.reset()
		pendingFill = -1
		onlyWhitespace = true
		wordStart = true
		resetTok()
		cmdPos = true
		afterTime = false
		funcHeader = 0
		resetPendingBoundary()
		caseStack = caseStack[:len(caseStack)-1]
	}
	popFramesAbove := func(depth int) {
		for len(caseStack) > 0 && caseStack[len(caseStack)-1].frameDepth > depth {
			caseStack = caseStack[:len(caseStack)-1]
		}
		for len(braceStack) > 0 && braceStack[len(braceStack)-1].frameDepth > depth {
			braceStack = braceStack[:len(braceStack)-1]
		}
	}
	isEsacDelim := func(c byte) bool {
		switch c {
		case ' ', '\t', ';', '\r', '\n', '|', '&', ')', '<', '>':
			return true
		case '}':
			return braceDepth > 0 && (len(braceStack) == 0 || braceStack[len(braceStack)-1].isGroup)
		}
		return false
	}
	matchesEsac := func(top *caseFrame) bool {
		if !curTokStarted || !curTokLiteral || !curTokEquals("esac") {
			return false
		}
		switch top.state {
		case casePattern:
			return !top.leadingParen && !top.afterPipe && top.patternParenDepth == 0
		case caseBody:
			return cmdPos
		default:
			return false
		}
	}
	noteNonRawPattern := func() {
		if top := activeCase(); top != nil && top.state == casePattern {
			top.patternHasToken = true
			top.lastPatternByteRaw = false
		}
	}
	advanceCmdPosOnWordEnd := func() {
		if cmdPos {
			if curTokLiteral {
				switch {
				case !powershell && curTokEquals("function"):
					funcHeader = 1
					cmdPos = false
					afterTime = false
				case curTokEquals("if"), curTokEquals("then"), curTokEquals("elif"), curTokEquals("else"),
					curTokEquals("do"), curTokEquals("while"), curTokEquals("until"), curTokEquals("!"):
					cmdPos = true
					afterTime = false
					funcHeader = 0
				case curTokEquals("time"):
					cmdPos = true
					afterTime = true
					funcHeader = 0
				case afterTime && curTokEquals("-p"):
					cmdPos = true
					afterTime = false
					funcHeader = 0
				default:
					cmdPos = false
					afterTime = false
					funcHeader = 0
				}
			} else {
				cmdPos = false
				afterTime = false
				funcHeader = 0
			}
		} else {
			if funcHeader == 1 {
				funcHeader = 2
			} else {
				funcHeader = 0
			}
			afterTime = false
		}
		resetTok()
	}
	activeGroup := func() (int, bool, int) {
		rootID := 0
		inputEdge := 0
		for i := len(frames) - 1; i >= 0; i-- {
			if frames[i].groupID != 0 {
				rootID = frames[i].groupID
				if frames[i].pipelineInputEdge != 0 && inputEdge == 0 {
					inputEdge = frames[i].pipelineInputEdge
				}
				continue
			}
			if frames[i].closing == ')' || frames[i].closing == '`' {
				return 0, false, 0
			}
		}
		return rootID, inputEdge != 0, inputEdge
	}
	// ownerNow is the segment the innermost substitution or process substitution being read belongs to.
	ownerNow := func() int {
		for i := len(frames) - 1; i >= 0; i-- {
			if frames[i].groupID == 0 {
				if frames[i].substitution {
					return frames[i].reserved
				}
				return frames[i].parentSegment
			}
		}
		return -1
	}
	emit := func(raw string, next Separator, reserve bool) int {
		index := -1
		if reserve || strings.TrimSpace(raw) != "" {
			if pendingFill >= 0 {
				// The rest of a command a substitution interrupted:
				// complete the segment reserved when the substitution opened.
				index = pendingFill
				pendingFill = -1
				segments[index].raw = raw
				if next == Pipe {
					segments[index].pipelineOutputEdge = int32(pendingOutputEdge)
				}
			} else {
				groupID, pipelineInput, groupInputEdge := activeGroup()
				inputEdge := groupInputEdge
				outputEdge := 0
				if before == Pipe || next == Pipe {
					if next == Pipe {
						if before == Pipe {
							inputEdge = pendingPipelineEdge
						}
						outputEdge = pendingOutputEdge
					} else {
						inputEdge = pendingPipelineEdge
					}
				} else if inputEdge == 0 {
					inputEdge = pendingPipelineEdge
				}
				segments = append(segments, rawSegment{
					raw: raw, before: before, parentSegment: int32(parentSegment), groupID: int32(groupID),
					pipelineInput: pipelineInput, pipelineInputEdge: int32(inputEdge), pipelineOutputEdge: int32(outputEdge),
					bracedWord: pendingBraced, funcDef: pendingFuncDef, owner: int32(ownerNow()),
					afterBackground: pendingBackground, stderrPipeEdge: int32(pendingStderrEdge),
				})
				pendingFuncDef = false
				pendingBraced, pendingBackground, pendingStderrEdge = false, false, 0
				index = len(segments) - 1
			}
			if next != Pipe {
				pendingPipelineEdge = 0
				pendingOutputEdge = 0
			}
		} else if next == Sequence && (before == Pipe || before == And || before == Or || before == Background || before == Group || before == Substitution) {
			// A line break after a control operator continues that construct;
			// do not replace its edge while flushing comment/whitespace-only text.
			return index
		}
		if next == And || next == Or || next == Background {
			pendingPipelineEdge, pendingOutputEdge = 0, 0
		}
		if next == Background {
			pendingBackground = true
		}
		before, parentSegment = next, -1
		wordStart = true
		return index
	}
	flush := func(next Separator) int {
		raw := b.take()
		return emit(raw, next, false)
	}
	// openSubstitution preserves the enclosing command around a substitution.
	// The enclosing word keeps its segment: it is reserved now, empty, so the
	// children flushed before the word completes can name it as their parent,
	// and its text arrives at the word's own flush. A second substitution in
	// the same word reuses the reservation.
	openSubstitution := func(closing byte, at int) {
		noteNonRawPattern()
		reserved := pendingFill
		if reserved < 0 {
			reserved = emit("", Substitution, true)
		} else {
			before = Substitution
		}
		outerStart, outerEnd, outerDirty := b.start, b.end, b.dirty
		outerText := ""
		if outerDirty {
			outerText = b.take()
		} else {
			b.reset()
		}
		if work != nil {
			work.nested++
		}
		frames = append(frames, frame{
			closing:         closing,
			outerDouble:     inDouble,
			outerParamDepth: parameterDepth,
			outerCmdPos:     false,
			outerAfterTime:  false,
			outerTokStarted: true,
			outerTokLiteral: false,
			isSubst:         true,
			parentSegment:   reserved,
			substitution:    true,
			reserved:        reserved,
			openAt:          at,
			outerStart:      outerStart,
			outerEnd:        outerEnd,
			outerDirty:      outerDirty,
			outerText:       outerText,
		})
		pendingFill = -1
		parentSegment = reserved
		inDouble = false
		parameterDepth = 0
		cmdPos = true
		afterTime = false
		funcHeader = 0
		resetTok()
		wordStart = true
	}
	// closeSubstitution resumes the interrupted word with the
	// substitution text in place, so lexSegment reads it as one non-literal
	// word.
	closeSubstitution := func(last frame, end int) {
		if !last.outerDirty {
			if last.outerStart < 0 {
				b.writeSpan(last.openAt, end+1)
			} else if last.outerEnd == last.openAt {
				b.writeSpan(last.outerStart, end+1)
			} else {
				b.writeSpan(last.outerStart, last.outerEnd)
				b.writeSpan(last.openAt, end+1)
			}
		} else {
			b.writeString(last.outerText)
			b.writeSpan(last.openAt, end+1)
		}
		pendingFill = last.reserved
		wordStart = false
	}
	escape := byte('\\')
	if dialect == PowerShell {
		escape = '`'
	}
	for i := 0; i < len(command); i++ {
		if work != nil {
			work.splits.visits++
		}
		c := command[i]
		if b.empty() {
			onlyWhitespace = true
		}
		atStart := onlyWhitespace
		if byteClass[c]&bcSpace == 0 {
			onlyWhitespace = false
		}
		if dialect == PowerShell && !inSingle && !inDouble && c == '[' && atStart {
			if end, _ := literalEnvironmentCall(ctx, command[i:]); end > 0 {
				after := i + end
				if after == len(command) || byteClass[command[after]]&bcWordEnd != 0 && command[after] != '}' {
					b.writeSpan(i, after)
					i = after - 1
					wordStart = false
					continue
				}
			}
		}
		if !inSingle && c == escape && i+1 < len(command) && (command[i+1] == '\n' || command[i+1] == '\r') {
			i++
			if command[i] == '\r' && i+1 < len(command) && command[i+1] == '\n' {
				i++
			}
			continue
		}
		if lastClosedGroupID != 0 && c != ' ' && c != '\t' && c != '\r' && c != '\n' && c != '#' && c != '|' {
			lastClosedGroupID = 0
			lastClosedGroupStart = 0
		}
		if inSingle {
			b.writeSpan(i, i+1)
			if c == '\'' {
				inSingle = false
				markTokNonLiteral()
				noteNonRawPattern()
			}
			wordStart = false
			continue
		}
		if proveData && cmdPos && wordStart && !inDouble && parameterDepth == 0 && !inActiveCaseHeaderOrPattern() &&
			i+2 < len(command) && command[i] == '[' && command[i+1] == '[' &&
			(command[i+2] == ' ' || command[i+2] == '\t' || command[i+2] == '\n') &&
			work.bashConditionPrefix(b.view()) {
			if end := work.plainBashConditionEnd(command, i); end > i {
				b.writeSpan(i, end)
				i = end - 1
				wordStart, cmdPos = false, false
				resetTok()
				continue
			}
		}
		// Match esac on any delimiter before process-substitution, frame-close, and
		// redirection handling, then re-evaluate the delimiter against any outer case.
		if !powershell && !inDouble && parameterDepth == 0 && isEsacDelim(c) {
			if top := activeCase(); top != nil && matchesEsac(top) {
				caseStack = caseStack[:len(caseStack)-1]
				resetTok()
				cmdPos = false
				afterTime = false
				funcHeader = 0
			}
		}
		// A second unseparated word in a case pattern list is malformed; fail closed
		// before quote, escape, substitution, or operator scanning swallows commands.
		if !powershell && !inDouble && parameterDepth == 0 {
			if top := activeCase(); top != nil && top.state == casePattern && top.patternParenDepth == 0 && top.patternHasToken && !curTokStarted {
				if c != ' ' && c != '\t' && c != '\r' && c != '\n' && c != '|' && c != ')' && !(c == '#' && wordStart) {
					abortCasePattern()
				}
			}
		}
		if dialect == POSIX && !inDouble && c == '$' && i+1 < len(command) && command[i+1] == '\'' {
			end, closed := ansiCEndClosed(command, i)
			if !closed {
				unterminatedANSI = true
			}
			b.writeSpan(i, end)
			i = end - 1
			wordStart = false
			markTokNonLiteral()
			noteNonRawPattern()
			continue
		}
		if c == escape {
			if i+1 < len(command) {
				b.writeSpan(i, i+2)
				i++
			} else {
				b.writeSpan(i, i+1)
			}
			wordStart = false
			markTokNonLiteral()
			noteNonRawPattern()
			continue
		}
		if c == '$' && i+1 < len(command) && command[i+1] == '(' {
			if proveData && i+2 < len(command) && command[i+2] == '(' {
				arithmeticAt = i + 2
			}
			openSubstitution(')', i)
			i++
			continue
		}
		if !inDouble && i+1 < len(command) && (c == '<' || c == '>') && command[i+1] == '(' {
			if top := activeCase(); top != nil {
				if top.state == caseNeedIn && parameterDepth == 0 {
					caseStack = caseStack[:len(caseStack)-1]
				} else if top.state == caseSubject || top.state == casePattern || parameterDepth > 0 {
					openSubstitution(')', i)
					i++
					continue
				}
			}
			if b.isBlank() {
				groupAfterStderrPipe()
			}
			outerParamDepth := parameterDepth
			parent := flush(Group)
			if work != nil {
				work.nested++
			}
			frames = append(frames, frame{
				closing:         ')',
				outerDouble:     inDouble,
				outerParamDepth: outerParamDepth,
				outerCmdPos:     false,
				outerAfterTime:  false,
				outerTokStarted: true,
				outerTokLiteral: false,
				isSubst:         true,
				parentSegment:   parent,
			})
			parentSegment = parent
			i++
			inDouble = false
			parameterDepth = 0
			cmdPos = true
			afterTime = false
			funcHeader = 0
			resetTok()
			continue
		}
		if !inDouble && c == '$' && i+1 < len(command) && command[i+1] == '{' {
			parameterDepth++
			b.writeSpan(i, i+2)
			wordStart = false
			markTokNonLiteral()
			noteNonRawPattern()
			i++
			continue
		}
		// Inside a parameter expansion in a case header or pattern, shell operators,
		// whitespace, and hashes remain parameter text until the matching brace closes.
		if !powershell && !inDouble && parameterDepth > 0 && inActiveCaseHeaderOrPattern() {
			switch c {
			case '(', ')', '|', '{', ';', '&', ' ', '\t', '\r', '\n', '#':
				b.writeSpan(i, i+1)
				wordStart = false
				continue
			}
		}
		if !powershell && !inDouble && parameterDepth == 0 && c == ')' {
			if top := activeCase(); top != nil {
				switch top.state {
				case caseSubject, caseNeedIn:
					caseStack = caseStack[:len(caseStack)-1]
				case casePattern:
					if top.patternParenDepth > 0 {
						top.patternParenDepth--
						top.lastPatternByteRaw = false
						b.writeSpan(i, i+1)
						wordStart = false
						markTokNonLiteral()
					} else {
						b.reset()
						onlyWhitespace = true
						wordStart = true
						pendingFill = -1
						resetPendingBoundary()
						top.state = caseBody
						top.leadingParen = false
						top.patternHasToken = false
						top.patternParenDepth = 0
						top.afterPipe = false
						top.lastPatternByte = 0
						top.lastPatternByteRaw = false
						cmdPos = true
						afterTime = false
						funcHeader = 0
						resetTok()
					}
					continue
				}
			}
		}
		if c == ')' && !inDouble && len(frames) > 0 && frames[len(frames)-1].closing == ')' {
			index := flush(Group)
			last := frames[len(frames)-1]
			if last.dataOpener != 0 && index >= 0 && provenGroupData(last.dataOpener, command[last.openAt+1:i], command[i+1:]) {
				segments[index].literalData = true
			}
			frames = frames[:len(frames)-1]
			lastClosedGroupID = last.groupID
			lastClosedGroupStart = last.groupStart
			if last.pipelineInputEdge != 0 {
				pendingPipelineEdge = 0
			}
			inDouble = last.outerDouble
			parameterDepth = last.outerParamDepth
			cmdPos = last.outerCmdPos
			afterTime = last.outerAfterTime
			funcHeader = 0
			curTokLen = 0
			curTokStarted = last.outerTokStarted
			curTokLiteral = last.outerTokLiteral
			popFramesAbove(len(frames))
			if last.substitution {
				closeSubstitution(last, i)
			}
			// A substitution (groupID 0; groups and braces number themselves)
			// closes in the middle of a word: `$(x)#y` is one word in the shell.
			// A hash here is data, not a comment, or the rest of the line
			// would be swallowed and its commands never inspected.
			if last.groupID == 0 {
				wordStart = false
			}
			if top := activeCase(); top != nil && top.state == casePattern {
				top.lastPatternByteRaw = false
				if last.isSubst {
					top.patternHasToken = true
				}
			}
			continue
		}
		if c == '`' && dialect == POSIX {
			if len(frames) > 0 && frames[len(frames)-1].closing == '`' {
				flush(Group)
				last := frames[len(frames)-1]
				frames = frames[:len(frames)-1]
				inDouble = last.outerDouble
				parameterDepth = last.outerParamDepth
				cmdPos = last.outerCmdPos
				afterTime = last.outerAfterTime
				funcHeader = 0
				curTokLen = 0
				curTokStarted = last.outerTokStarted
				curTokLiteral = last.outerTokLiteral
				popFramesAbove(len(frames))
				if last.substitution {
					closeSubstitution(last, i)
				}
				// Same word-continuation rule as the `)` close above.
				wordStart = false
				if top := activeCase(); top != nil && top.state == casePattern {
					top.lastPatternByteRaw = false
					if last.isSubst {
						top.patternHasToken = true
					}
				}
			} else {
				openSubstitution('`', i)
			}
			continue
		}
		if c == '"' {
			inDouble = !inDouble
			b.writeSpan(i, i+1)
			wordStart = false
			markTokNonLiteral()
			noteNonRawPattern()
			continue
		}
		if !inDouble && c == '\'' {
			inSingle = true
			b.writeSpan(i, i+1)
			wordStart = false
			markTokNonLiteral()
			noteNonRawPattern()
			continue
		}
		// An unquoted hash at the start of a word begins a shell comment.
		// Keep the following newline for the normal sequence-boundary path;
		// quoted and escaped hashes remain command data.
		if !inDouble && c == '#' && wordStart {
			for i+1 < len(command) && command[i+1] != '\n' && command[i+1] != '\r' {
				if work != nil {
					work.splits.visits++
				}
				i++
			}
			continue
		}
		if !inDouble && c == '}' && parameterDepth > 0 {
			parameterDepth--
			b.writeSpan(i, i+1)
			wordStart = false
			cmdPos = false
			afterTime = false
			funcHeader = 0
			curTokLen = 0
			curTokStarted = true
			curTokLiteral = false
			noteNonRawPattern()
			continue
		}
		if !inDouble && c == '(' {
			if !powershell && parameterDepth == 0 {
				if top := activeCase(); top != nil {
					switch top.state {
					case caseSubject:
						caseStack = caseStack[:len(caseStack)-1]
					case caseNeedIn:
						if curTokStarted && curTokLiteral && curTokEquals("in") {
							flush(Sequence)
							top.state = casePattern
							cmdPos = false
							afterTime = false
							funcHeader = 0
							resetTok()
							top.leadingParen = true
							wordStart = true
							b.writeSpan(i, i+1)
							continue
						}
						caseStack = caseStack[:len(caseStack)-1]
					case casePattern:
						if !top.patternHasToken && !top.leadingParen && !top.afterPipe {
							top.leadingParen = true
							wordStart = true
							b.writeSpan(i, i+1)
							continue
						}
						if top.patternParenDepth > 0 || (top.patternParenDepth == 0 && top.lastPatternByteRaw &&
							(top.lastPatternByte == '@' || top.lastPatternByte == '*' || top.lastPatternByte == '?' || top.lastPatternByte == '+' || top.lastPatternByte == '!')) {
							top.patternParenDepth++
							top.patternHasToken = true
							top.lastPatternByteRaw = false
							wordStart = false
							markTokNonLiteral()
							b.writeSpan(i, i+1)
							continue
						}
						abortCasePattern()
					}
				}
			}
			pipelineInput := before == Pipe
			pipelineInputEdge := pendingPipelineEdge
			if pipelineInput {
				for j := len(segments) - 1; j >= 0; j-- {
					if segments[j].groupID == 0 && segments[j].parentSegment < 0 {
						segments[j].pipelineOutput = true
						segments[j].pipelineOutputEdge = int32(pipelineInputEdge)
						break
					}
				}
			}
			curView := b.view()
			defines := funcDefBefore(curView)
			var opener byte
			if proveData {
				prefix := strings.TrimLeft(curView, " \t")
				switch {
				case i == arithmeticAt:
					opener = '('
				case prefix == "" && i+1 < len(command) && command[i+1] == '(':
					arithmeticAt = i + 1
				case arrayAssignmentPrefix(prefix):
					opener = '='
				}
			}
			if b.isBlank() {
				groupAfterStderrPipe()
			}
			outerParamDepth := parameterDepth
			parent := flush(Group)
			if defines && parent >= 0 {
				segments[parent].funcDef = true
			}
			nextGroupID++
			if work != nil {
				work.nested++
			}
			frames = append(frames, frame{
				dataOpener:        opener,
				openAt:            i,
				closing:           ')',
				outerDouble:       false,
				outerParamDepth:   outerParamDepth,
				outerCmdPos:       defines,
				outerAfterTime:    false,
				outerTokStarted:   false,
				outerTokLiteral:   true,
				isSubst:           false,
				parentSegment:     parent,
				groupID:           nextGroupID,
				groupStart:        len(segments),
				pipelineInput:     pipelineInput,
				pipelineInputEdge: pipelineInputEdge,
			})
			parentSegment = parent
			parameterDepth = 0
			cmdPos = true
			afterTime = false
			funcHeader = 0
			resetTok()
			continue
		}
		if !inDouble && c == ')' {
			flush(Group)
			if len(frames) > 0 && frames[len(frames)-1].closing == ')' {
				frames = frames[:len(frames)-1]
			}
			cmdPos = true
			afterTime = false
			funcHeader = 0
			resetTok()
			continue
		}
		if !inDouble && c == '{' {
			if !powershell && parameterDepth == 0 {
				if top := activeCase(); top != nil {
					switch top.state {
					case caseSubject:
						b.writeSpan(i, i+1)
						markTokNonLiteral()
						wordStart = false
						continue
					case casePattern:
						b.writeSpan(i, i+1)
						top.patternHasToken = true
						top.lastPatternByteRaw = false
						markTokNonLiteral()
						wordStart = false
						continue
					}
				}
				if !curTokStarted && funcHeader == 2 && i+1 < len(command) && byteClass[command[i+1]]&bcSpace != 0 {
					pendingFuncDef = true
					b.writeSpan(i, i+1)
					wordStart = false
					funcHeader = 0
					cmdPos = true
					resetTok()
					braceStack = append(braceStack, braceEntry{frameDepth: len(frames), isGroup: false})
					continue
				}
			}
			if b.isBlank() {
				pipelineInput := before == Pipe
				pipelineInputEdge := pendingPipelineEdge
				if pipelineInput {
					for j := len(segments) - 1; j >= 0; j-- {
						if segments[j].groupID == 0 && segments[j].parentSegment < 0 {
							segments[j].pipelineOutput = true
							segments[j].pipelineOutputEdge = int32(pipelineInputEdge)
							break
						}
					}
				}
				groupAfterStderrPipe()
				outerParamDepth := parameterDepth
				flush(Group)
				if dialect == POSIX && i+1 < len(command) && byteClass[command[i+1]]&bcSpace == 0 {
					pendingBraced = true
				}
				nextGroupID++
				if work != nil {
					work.nested++
				}
				frames = append(frames, frame{
					closing:           '}',
					outerParamDepth:   outerParamDepth,
					outerCmdPos:       false,
					outerAfterTime:    false,
					outerTokStarted:   false,
					outerTokLiteral:   true,
					isSubst:           false,
					groupID:           nextGroupID,
					groupStart:        len(segments),
					pipelineInput:     pipelineInput,
					pipelineInputEdge: pipelineInputEdge,
				})
				braceDepth++
				braceStack = append(braceStack, braceEntry{frameDepth: len(frames), isGroup: true})
				parameterDepth = 0
				cmdPos = true
				afterTime = false
				funcHeader = 0
				resetTok()
				continue
			}
		}
		if !inDouble && c == '}' {
			if !powershell && parameterDepth == 0 {
				if top := activeCase(); top != nil {
					switch top.state {
					case caseSubject:
						b.writeSpan(i, i+1)
						markTokNonLiteral()
						wordStart = false
						continue
					case casePattern:
						b.writeSpan(i, i+1)
						top.patternHasToken = true
						top.lastPatternByteRaw = false
						markTokNonLiteral()
						wordStart = false
						continue
					}
				}
				if len(braceStack) > 0 && !braceStack[len(braceStack)-1].isGroup && braceStack[len(braceStack)-1].frameDepth == len(frames) {
					braceStack = braceStack[:len(braceStack)-1]
					b.writeSpan(i, i+1)
					wordStart = false
					cmdPos = false
					afterTime = false
					funcHeader = 0
					curTokLen = 0
					curTokStarted = true
					curTokLiteral = false
					continue
				}
			}
			if braceDepth > 0 {
				flush(Group)
				if len(frames) > 0 && frames[len(frames)-1].closing == '}' {
					last := frames[len(frames)-1]
					lastClosedGroupID = last.groupID
					lastClosedGroupStart = last.groupStart
					if last.pipelineInputEdge != 0 {
						pendingPipelineEdge = 0
					}
					frames = frames[:len(frames)-1]
					inDouble = last.outerDouble
					parameterDepth = last.outerParamDepth
					cmdPos = last.outerCmdPos
					afterTime = last.outerAfterTime
					funcHeader = 0
					curTokLen = 0
					curTokStarted = last.outerTokStarted
					curTokLiteral = last.outerTokLiteral
					popFramesAbove(len(frames))
					if top := activeCase(); top != nil && top.state == casePattern {
						top.lastPatternByteRaw = false
					}
				} else {
					cmdPos = true
					afterTime = false
					funcHeader = 0
					resetTok()
				}
				braceDepth--
				continue
			}
		}
		if !inDouble {
			switch c {
			case ' ', '\t':
				if !powershell && parameterDepth == 0 {
					if top := activeCase(); top != nil {
						switch top.state {
						case caseSubject:
							if curTokStarted {
								top.state = caseNeedIn
							}
							b.writeSpan(i, i+1)
							wordStart = true
							resetTok()
							continue
						case caseNeedIn:
							if curTokStarted {
								if curTokLiteral && curTokEquals("in") {
									flush(Sequence)
									top.state = casePattern
									cmdPos = false
									afterTime = false
									funcHeader = 0
									resetTok()
									continue
								}
								caseStack = caseStack[:len(caseStack)-1]
							} else {
								b.writeSpan(i, i+1)
								wordStart = true
								continue
							}
						case casePattern:
							if top.patternParenDepth > 0 {
								b.writeSpan(i, i+1)
								wordStart = false
								top.lastPatternByteRaw = false
								markTokNonLiteral()
								continue
							}
							b.writeSpan(i, i+1)
							wordStart = true
							resetTok()
							top.lastPatternByteRaw = false
							continue
						}
					}
				}
				if parameterDepth == 0 && curTokStarted {
					if !powershell && cmdPos && curTokLiteral && curTokEquals("case") {
						caseStack = append(caseStack, caseFrame{state: caseSubject, frameDepth: len(frames)})
						cmdPos = false
						afterTime = false
						funcHeader = 0
						resetTok()
						b.writeSpan(i, i+1)
						wordStart = true
						continue
					}
					advanceCmdPosOnWordEnd()
				}
				b.writeSpan(i, i+1)
				wordStart = true
				continue
			case ';', '\r', '\n':
				if !powershell && parameterDepth == 0 {
					if top := activeCase(); top != nil {
						switch top.state {
						case caseSubject:
							if c == ';' {
								caseStack = caseStack[:len(caseStack)-1]
							} else {
								if curTokStarted {
									top.state = caseNeedIn
									resetTok()
								}
								b.writeSpan(i, i+1)
								wordStart = true
								continue
							}
						case caseNeedIn:
							if c == ';' {
								caseStack = caseStack[:len(caseStack)-1]
							} else if !curTokStarted {
								b.writeSpan(i, i+1)
								wordStart = true
								continue
							} else if curTokLiteral && curTokEquals("in") {
								flush(Sequence)
								top.state = casePattern
								cmdPos = false
								afterTime = false
								funcHeader = 0
								resetTok()
								continue
							} else {
								caseStack = caseStack[:len(caseStack)-1]
							}
						case casePattern:
							if c == ';' {
								abortCasePattern()
							} else if top.patternParenDepth > 0 {
								abortCasePattern()
							} else if top.patternHasToken || top.afterPipe || top.leadingParen {
								b.writeSpan(i, i+1)
								wordStart = true
								resetTok()
								top.lastPatternByteRaw = false
								continue
							}
						case caseBody:
							if c == ';' && i+1 < len(command) && (command[i+1] == ';' || command[i+1] == '&') {
								if command[i+1] == ';' && i+2 < len(command) && command[i+2] == '&' {
									i += 2
								} else {
									i++
								}
								lastClosedGroupID = 0
								lastClosedGroupStart = 0
								flush(Sequence)
								resetPendingBoundary()
								top.state = casePattern
								top.leadingParen = false
								top.patternHasToken = false
								top.patternParenDepth = 0
								top.afterPipe = false
								top.lastPatternByte = 0
								top.lastPatternByteRaw = false
								cmdPos = false
								afterTime = false
								funcHeader = 0
								resetTok()
								continue
							}
							if c != ';' && cmdPos && curTokStarted && curTokLiteral && curTokEquals("case") {
								caseStack = append(caseStack, caseFrame{state: caseSubject, frameDepth: len(frames)})
								cmdPos = false
								afterTime = false
								funcHeader = 0
								resetTok()
								b.writeSpan(i, i+1)
								wordStart = true
								continue
							}
						}
					} else if c != ';' && cmdPos && curTokStarted && curTokLiteral && curTokEquals("case") {
						caseStack = append(caseStack, caseFrame{state: caseSubject, frameDepth: len(frames)})
						cmdPos = false
						afterTime = false
						funcHeader = 0
						resetTok()
						b.writeSpan(i, i+1)
						wordStart = true
						continue
					}
				}
				if c == ';' {
					lastClosedGroupID = 0
					lastClosedGroupStart = 0
				}
				flush(Sequence)
				if inActiveCaseHeaderOrPattern() {
					cmdPos = false
				} else {
					cmdPos = true
				}
				afterTime = false
				funcHeader = 0
				resetTok()
				continue
			case '|':
				if !powershell && parameterDepth == 0 {
					if top := activeCase(); top != nil {
						switch top.state {
						case caseSubject, caseNeedIn:
							caseStack = caseStack[:len(caseStack)-1]
						case casePattern:
							if top.patternParenDepth > 0 {
								b.writeSpan(i, i+1)
								wordStart = false
								top.lastPatternByteRaw = false
								markTokNonLiteral()
								continue
							}
							if !top.patternHasToken || (i+1 < len(command) && (command[i+1] == '|' || command[i+1] == '&')) {
								abortCasePattern()
							} else {
								b.writeSpan(i, i+1)
								top.afterPipe = true
								top.patternHasToken = false
								top.lastPatternByteRaw = false
								wordStart = true
								resetTok()
								continue
							}
						}
					}
				}
				if i+1 < len(command) && command[i+1] == '|' {
					i++
					flush(Or)
				} else {
					(*nextPipelineEdge)++
					pendingOutputEdge = *nextPipelineEdge
					producerIndex := flush(Pipe)
					pendingPipelineEdge = pendingOutputEdge
					if lastClosedGroupID != 0 {
						gid := int32(lastClosedGroupID)
						edge := int32(pendingPipelineEdge)
						for j := lastClosedGroupStart; j < len(segments); j++ {
							if segments[j].groupID == gid {
								segments[j].pipelineOutput = true
								segments[j].pipelineOutputEdge = edge
							}
						}
						lastClosedGroupID = 0
						lastClosedGroupStart = 0
					} else if producerIndex >= 0 {
						segments[producerIndex].pipelineOutput = true
						segments[producerIndex].pipelineOutputEdge = int32(pendingPipelineEdge)
					} else {
						for j := len(segments) - 1; j >= 0; j-- {
							if segments[j].groupID == 0 && segments[j].parentSegment < 0 {
								segments[j].pipelineOutput = true
								segments[j].pipelineOutputEdge = int32(pendingPipelineEdge)
								break
							}
						}
					}
					pendingOutputEdge = 0
				}
				cmdPos = true
				afterTime = false
				funcHeader = 0
				resetTok()
				continue
			case '&':
				if !powershell && parameterDepth == 0 {
					if top := activeCase(); top != nil {
						switch top.state {
						case caseSubject, caseNeedIn:
							caseStack = caseStack[:len(caseStack)-1]
						case casePattern:
							abortCasePattern()
						}
					}
				}
				if i+1 < len(command) && command[i+1] == '>' {
					b.writeSpan(i, i+2)
					wordStart = false
					if parameterDepth == 0 {
						cmdPos = false
						afterTime = false
						funcHeader = 0
						markTokNonLiteral()
					}
					i++
					continue
				}
				// Keep fd-duplication redirections (2>&1, >&-) in the
				// surrounding invocation. A redirection is not a command
				// boundary; splitting here would make the prefix look
				// malformed and hide its executable from policy checks.
				if i > 0 && command[i-1] == '>' {
					b.writeSpan(i, i+1)
					continue
				}
				if i+1 < len(command) && command[i+1] == '&' {
					i++
					lastClosedGroupID = 0
					lastClosedGroupStart = 0
					flush(And)
				} else if i > 0 && command[i-1] == '|' && pendingPipelineEdge != 0 && b.isBlank() {
					// |& pipes standard error too. It stays a Background separator for the other guards, and the next
					// command records the edge it reads.
					edge := pendingPipelineEdge
					flush(Background)
					pendingBackground, pendingStderrEdge = false, edge
				} else {
					flush(Background)
				}
				cmdPos = true
				afterTime = false
				funcHeader = 0
				resetTok()
				continue
			case '<', '>':
				if parameterDepth == 0 {
					if !powershell {
						if top := activeCase(); top != nil {
							switch top.state {
							case caseSubject, caseNeedIn:
								caseStack = caseStack[:len(caseStack)-1]
							case casePattern:
								abortCasePattern()
							}
						}
					}
					b.writeSpan(i, i+1)
					wordStart = false
					cmdPos = false
					afterTime = false
					funcHeader = 0
					markTokNonLiteral()
					continue
				}
			}
		}
		wordStart = false
		b.writeSpan(i, i+1)
		if !inDouble {
			appendCurTok(c)
			if !powershell && parameterDepth == 0 {
				if top := activeCase(); top != nil && top.state == casePattern {
					top.patternHasToken = true
					top.lastPatternByte = c
					top.lastPatternByteRaw = true
				}
			}
		}
	}
	flushAtEOF := true
	if !powershell {
		if top := activeCase(); top != nil {
			switch {
			case top.state == caseNeedIn && !inSingle && !inDouble && parameterDepth == 0 && curTokStarted && curTokLiteral && curTokEquals("in"):
				flush(Sequence)
				top.state = casePattern
			case (top.state == casePattern || top.state == caseBody) && !inSingle && !inDouble && parameterDepth == 0 && matchesEsac(top):
				caseStack = caseStack[:len(caseStack)-1]
			}
		}
		if top := activeCase(); top != nil {
			switch top.state {
			case caseSubject, caseNeedIn:
				if parameterDepth > 0 {
					if idx := flush(Sequence); idx >= 0 {
						segments[idx].unterminated = true
					}
					flushAtEOF = false
				} else {
					caseStack = caseStack[:len(caseStack)-1]
				}
			case casePattern:
				if inSingle || inDouble || unterminatedANSI || parameterDepth > 0 {
					if idx := flush(Sequence); parameterDepth > 0 && idx >= 0 {
						segments[idx].unterminated = true
					}
				} else {
					b.reset()
					pendingFill = -1
				}
				flushAtEOF = false
			}
		}
	}
	if flushAtEOF {
		flush(Sequence)
	}
	// A substitution that never closes leaves its word's segment
	// reserved and empty. Restore the text so the segment lexes as the
	// unterminated word it is and the guards keep failing closed on it.
	for len(frames) > 0 {
		last := frames[len(frames)-1]
		frames = frames[:len(frames)-1]
		if last.substitution && segments[last.reserved].raw == "" {
			if !last.outerDirty {
				if last.outerStart < 0 {
					segments[last.reserved].raw = command[last.openAt:]
				} else if last.outerEnd == last.openAt {
					segments[last.reserved].raw = command[last.outerStart:]
				} else {
					segments[last.reserved].raw = command[last.outerStart:last.outerEnd] + command[last.openAt:]
				}
			} else {
				segments[last.reserved].raw = last.outerText + command[last.openAt:]
			}
		}
	}
	return segments
}

// stripHeredocBodies removes shell data regions before executable segments
// are split. The command line that declares each heredoc remains inspectable.
func stripHeredocBodies(command string) string {
	return (*parserWork)(nil).stripHeredocBodies(command)
}

func (work *parserWork) stripHeredocBodies(command string) string {
	// Every parse calls this, and a text without << opens no heredoc, so it skips the extents walk.
	if !work.contains(command, "<<") {
		return command
	}
	return work.readHeredocExtentsMode(command, false).stripBodiesWithWork(command, work)
}

// maskHeredocData preserves only executable substitution spans from an
// unquoted heredoc. The remaining body is data, even when another line in the
// same heredoc contains a substitution that must be inspected.
func (work *parserWork) maskHeredocData(line string) string {
	if work != nil {
		work.rescans.submit(len(line))
	}
	masked := []byte(line)
	for i, c := range masked {
		if work != nil {
			work.rescans.visits++
		}
		if c != '\n' && c != '\r' {
			masked[i] = ' '
		}
	}
	if work != nil {
		work.rescans.submit(len(line))
	}
	for i := 0; i < len(line); {
		if work != nil {
			work.rescans.visits++
		}
		start, end := -1, -1
		if line[i] == '\\' && i+1 < len(line) {
			i += 2
			continue
		}
		if i+1 < len(line) && line[i] == '$' && line[i+1] == '(' {
			start, end = i, work.heredocDollarParenEnd(line, i)
		} else if line[i] == '`' {
			start, end = i, work.heredocBacktickEnd(line, i)
		}
		if start < 0 {
			i++
			continue
		}
		if end <= start {
			end = len(line)
		}
		copy(masked[start:end], line[start:end])
		// A heredoc expands command output into data; it does not execute
		// that output. Retain only a group containing the inner commands.
		if line[start] == '$' {
			masked[start] = ' '
		} else {
			masked[start] = '('
			if line[end-1] == '`' {
				masked[end-1] = ')'
			}
		}
		i = end
	}
	return string(masked)
}

func (work *parserWork) heredocBacktickEnd(text string, start int) int {
	if work != nil {
		work.rescans.submit(len(text) - start)
	}
	for i := start + 1; i < len(text); i++ {
		if work != nil {
			work.rescans.visits++
		}
		if text[i] == '\\' && i+1 < len(text) {
			i++
			continue
		}
		if text[i] == '`' {
			return i + 1
		}
	}
	return -1
}

func (work *parserWork) heredocDollarParenEnd(text string, start int) int {
	if work != nil {
		work.rescans.submit(len(text) - start)
	}
	type frame struct {
		depth              int
		inSingle, inDouble bool
		inBacktick         bool
		wordStart          bool
	}
	frames := []frame{{depth: 1, wordStart: true}}
	for i := start + 2; i < len(text); i++ {
		if work != nil {
			work.rescans.visits++
		}
		c := text[i]
		current := &frames[len(frames)-1]
		if current.inSingle {
			if c == '\'' {
				current.inSingle = false
			}
			continue
		}
		if current.inBacktick {
			if c == '\\' && i+1 < len(text) {
				i++
				continue
			}
			if c == '`' {
				current.inBacktick = false
			}
			continue
		}
		if c == '\\' && i+1 < len(text) {
			i++
			current.wordStart = false
			continue
		}
		if current.inDouble {
			if c == '"' {
				current.inDouble = false
			}
			if c == '$' && i+1 < len(text) && text[i+1] == '(' {
				frames = append(frames, frame{depth: 1, wordStart: true})
				i++
			}
			continue
		}
		if c == '$' && i+1 < len(text) && text[i+1] == '\'' {
			i = ansiCEnd(text, i) - 1
			current.wordStart = false
			continue
		}
		// An unquoted hash at the start of a word begins a shell comment
		// that runs to the end of the line; a ')' inside it is comment
		// data, not the substitution's close. This mirrors splitSegments'
		// comment handling so both scanners agree on where a substitution
		// ends, even when the comment body contains a stray ')'.
		if c == '#' && current.wordStart {
			for i+1 < len(text) && text[i+1] != '\n' {
				if work != nil {
					work.rescans.visits++
				}
				i++
			}
			current.wordStart = false
			continue
		}
		switch c {
		case ' ', '\t', '\n':
			current.wordStart = true
		case '\'':
			current.inSingle = true
			current.wordStart = false
		case '"':
			current.inDouble = true
			current.wordStart = false
		case '`':
			current.inBacktick = true
			current.wordStart = false
		case '$':
			current.wordStart = false
			if i+1 < len(text) && text[i+1] == '(' {
				frames = append(frames, frame{depth: 1, wordStart: true})
				i++
			}
		case '(':
			current.depth++
			current.wordStart = false
		case ')':
			current.depth--
			if current.depth == 0 {
				frames = frames[:len(frames)-1]
				if len(frames) == 0 {
					return i + 1
				}
				frames[len(frames)-1].wordStart = false
			} else {
				current.wordStart = false
			}
		default:
			current.wordStart = false
		}
	}
	return -1
}

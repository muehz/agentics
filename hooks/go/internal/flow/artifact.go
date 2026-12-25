package flow

import (
	"bytes"
	"os"
	"path/filepath"
)

// cachedArtifact holds the bytes, parsed lines, and computed text hash of one
// artifact in a work folder for the lifetime of a single read command.
type cachedArtifact struct {
	regular    bool
	err        error
	body       []byte
	lines      []artifactLine
	linesReady bool
	hash       string
	hashReady  bool
}

type artifactCache struct {
	dir   string
	files map[string]*cachedArtifact
}

func newArtifactCache(dir string) *artifactCache {
	return &artifactCache{dir: dir}
}

func (c *artifactCache) load(artifact string) *cachedArtifact {
	if c.files == nil {
		c.files = make(map[string]*cachedArtifact)
	}
	if a, ok := c.files[artifact]; ok {
		return a
	}
	a := &cachedArtifact{}
	file := filepath.Join(c.dir, artifact)
	if info, err := os.Stat(file); err == nil && info.Mode().IsRegular() {
		a.regular = true
		a.body, a.err = os.ReadFile(file)
	}
	c.files[artifact] = a
	return a
}

func (c *artifactCache) readRegular(artifact string) ([]byte, bool, error) {
	a := c.load(artifact)
	if !a.regular {
		return nil, false, nil
	}
	return a.body, true, a.err
}

func (c *artifactCache) linesOf(artifact string) ([]artifactLine, bool) {
	a := c.load(artifact)
	if !a.regular || a.err != nil {
		return nil, false
	}
	if !a.linesReady {
		a.lines = artifactLines(a.body)
		a.linesReady = true
	}
	return a.lines, true
}

func (c *artifactCache) textHashAndBytes(artifact string) (string, []byte) {
	a := c.load(artifact)
	if !a.regular || a.err != nil {
		return "", nil
	}
	if !a.hashReady {
		if !a.linesReady {
			a.lines = artifactLines(a.body)
			a.linesReady = true
		}
		a.hash = textHashLines(artifact, a.lines)
		a.hashReady = true
	}
	return a.hash, a.body
}

func (c *artifactCache) hasRegular(artifact string) bool {
	return c.load(artifact).regular
}

// artifactLine is one line of an artifact body as artifactLines reads it.
type artifactLine struct {
	text            []byte
	fenced, section bool
}

// artifactLines reads body once into the lines that hashing and entry reading
// share. Lines split on LF, so a body with a final newline ends in one empty
// line. text is the line without its CR, trailing blanks, or tabs. fenced is
// set for a line inside a fenced code block or delimiting one, as codeFence.step
// reads text. section is set for a line that is not fenced and starts "## "
// as written, before the trim, so "## " followed only by blanks is a section
// whose text is "##" while an indented "## x" is none.
func artifactLines(body []byte) []artifactLine {
	raw := bytes.Split(body, []byte{'\n'})
	lines := make([]artifactLine, len(raw))
	var fence codeFence
	for i, line := range raw {
		text := bytes.TrimRight(bytes.TrimSuffix(line, []byte{'\r'}), " \t")
		fenced := fence.step(text)
		lines[i] = artifactLine{
			text:    text,
			fenced:  fenced,
			section: !fenced && bytes.HasPrefix(line, []byte("## ")),
		}
	}
	return lines
}

// codeFence follows the fenced code blocks of a Markdown file line by line.
// The zero value is outside any block. Indentation before a fence is not
// limited, so that a block inside a list item counts too; a block left open
// runs to the end of the file, as Markdown renders it.
type codeFence struct {
	char byte
	size int
}

// step reads the next line, with trailing blanks removed, and reports whether
// it lies inside a fenced code block or delimits one.
func (f *codeFence) step(line []byte) bool {
	text := bytes.TrimLeft(line, " \t")
	run := 0
	for run < len(text) && (text[0] == '`' || text[0] == '~') && text[run] == text[0] {
		run++
	}
	if f.size > 0 {
		// Only a run of the opening character, at least as long and with
		// nothing after it, closes the block.
		if run >= f.size && text[0] == f.char && run == len(text) {
			*f = codeFence{}
		}
		return true
	}
	// A backtick fence's info string cannot hold a backtick, or the line would be inline code.
	if run < 3 || (text[0] == '`' && bytes.IndexByte(text[run:], '`') >= 0) {
		return false
	}
	*f = codeFence{text[0], run}
	return true
}

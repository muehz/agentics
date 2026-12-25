package shellwords

// Bitmask classes for hot ASCII byte checks across the shell lexers and scanners.
// Using one 256-byte L1-resident table replaces repeated strings.IndexByte /
// strings.ContainsRune calls on small constant ASCII sets.
const (
	bcSpace       uint8 = 1 << iota // ' ', '\t', '\n', '\r'
	bcWordEnd                       // " \t\n\r;&|)}"
	bcWordStart                     // " \t\n\r;&|({"
	bcCmdSep                        // ";&|\n({"
	bcAssignBreak                   // " \t\n;&|(){}\"'`"
	bcAssignBad                     // "\"'`\\"
	bcHeredocWS                     // " \t;|&()<>"
	bcKeywordEnd                    // " \t\n;&|)"
)

var byteClass = func() [256]uint8 {
	var t [256]uint8
	set := func(chars string, bit uint8) {
		for i := 0; i < len(chars); i++ {
			t[chars[i]] |= bit
		}
	}
	set(" \t\n\r", bcSpace)
	set(" \t\n\r;&|)}", bcWordEnd)
	set(" \t\n\r;&|({", bcWordStart)
	set(";&|\n({", bcCmdSep)
	set(" \t\n;&|(){}\"'`", bcAssignBreak)
	set("\"'`\\", bcAssignBad)
	set(" \t;|&()<>", bcHeredocWS)
	set(" \t\n;&|)", bcKeywordEnd)
	return t
}()

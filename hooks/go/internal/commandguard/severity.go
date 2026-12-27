package commandguard

// commandSeverity is ordered from advisory to critical. Zero is invalid so
// an omitted severity cannot make a blocking rule advisory.
type commandSeverity uint8

const (
	severityInfo commandSeverity = iota + 1
	severityMedium
	severityHigh
	severityCritical
)

func (s commandSeverity) valid() bool {
	return s >= severityInfo && s <= severityCritical
}

// String gives the diagnostic and guard.log spelling of a command severity.
func (s commandSeverity) String() string {
	switch s {
	case severityInfo:
		return "info"
	case severityMedium:
		return "medium"
	case severityHigh:
		return "high"
	case severityCritical:
		return "critical"
	default:
		return "invalid"
	}
}

// An invalid rule must still lead a denial. Panicking here would produce
// an error outcome, which some providers allow through.
func severityRank(s commandSeverity) int {
	if !s.valid() {
		return 4
	}
	return int(s - severityInfo)
}

// mostSevere returns the first threat of the highest severity rank in
// threats, so the deny reason (block mode) and the context message (warn
// mode) name the most severe threat detected, not merely the first one rule
// order happened to report. Ties break by rule order: the first threat at
// the winning rank wins. threats must be non-empty.
func mostSevere(threats []threat) threat {
	best := threats[0]
	for _, t := range threats[1:] {
		if severityRank(t.rule.severity) > severityRank(best.rule.severity) {
			best = t
		}
	}
	return best
}

package secretpatterns

import (
	"os"
	"strings"
	"testing"
)

func benchmarkBenignGo64KB() string {
	const line = "func add(a, b int) int { return a + b } // arithmetic helper\n"
	return strings.Repeat(line, (64<<10)/len(line)+1)
}

func BenchmarkScanAllBenignGo64KB(b *testing.B) {
	src := benchmarkBenignGo64KB()
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if matches := ScanAll(src); len(matches) != 0 {
			b.Fatalf("unexpected matches: %v", matches)
		}
	}
}

func BenchmarkScanAllRealGo64KB(b *testing.B) {
	data, err := os.ReadFile("../commandguard/commandguard.go")
	if err != nil {
		b.Fatal(err)
	}
	src := string(data)
	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		_ = ScanAll(src)
	}
}

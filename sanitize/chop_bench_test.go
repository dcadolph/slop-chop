package sanitize

import (
	"fmt"
	"os"
	"strings"
	"testing"
)

// BenchmarkChopLong measures one editor chop of a long page nobody has read yet: the reading of the
// page, the fix, and the reading of what the fix leaves.
func BenchmarkChopLong(b *testing.B) {
	page, err := os.ReadFile("../docs/TELLS.md")
	if err != nil {
		b.Fatal(err)
	}
	s, err := New(DefaultProfile())
	if err != nil {
		b.Fatal(err)
	}
	text := strings.Repeat("In summary, we delve into a robust plan and utilize it.\n\n", 40) + string(page)
	b.SetBytes(int64(len(text)))
	r := NewReader(s)
	for i := 0; b.Loop(); i++ {
		r.ReviewBody(fmt.Sprintf("%s\n\nThe kettle was on by %d that day.\n", text, i))
	}
}

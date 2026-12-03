package nm

import (
	"bytes"
	"context"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Одновременно выполняется не больше MaxConcurrent запросов; остальные ждут и тоже получают ответ.
func TestServeConcurrencyLimit(t *testing.T) {
	const total = 40
	var in bytes.Buffer
	for i := 1; i <= total; i++ {
		Write(&in, []byte(fmt.Sprintf(`{"id":%d,"cmd":"slow"}`, i)))
	}
	var now, peak atomic.Int32
	h := func(ctx context.Context, req *Request) (any, error) {
		n := now.Add(1)
		for {
			p := peak.Load()
			if n <= p || peak.CompareAndSwap(p, n) {
				break
			}
		}
		time.Sleep(30 * time.Millisecond)
		now.Add(-1)
		return "ok", nil
	}
	var out syncBuffer
	if err := Serve(context.Background(), &in, &out, h); err != nil {
		t.Fatal(err)
	}
	// Serve вернулся, когда прочитал всё; последние запросы ещё могут выполняться.
	deadline := time.Now().Add(5 * time.Second)
	for out.count() < total && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if p := peak.Load(); p > MaxConcurrent {
		t.Errorf("одновременно выполнялось %d запросов, предел %d", p, MaxConcurrent)
	}
	if n := out.count(); n != total {
		t.Errorf("ответов %d из %d", n, total)
	}
}

// syncBuffer — выход Serve, который можно читать, пока в него пишут.
type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	r := bytes.NewReader(s.b.Bytes())
	n := 0
	for {
		if _, err := Read(r); err != nil {
			return n
		}
		n++
	}
}

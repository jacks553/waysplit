package links

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"waysplit/host/internal/hostlog"
)

// Ключ неизвестного параметра ссылки раскодируется (%0A — перевод строки) и попадает
// в host.log. Он не должен начинать новую (поддельную) запись журнала.
func TestUnknownParamKeyStaysOneLogLine(t *testing.T) {
	dir := t.TempDir()
	hostlog.Close()
	if err := hostlog.Open(dir); err != nil {
		t.Fatal(err)
	}
	defer hostlog.Close()
	link := "vless://11111111-1111-4222-8333-444444444444@h.example.com:443?security=none&zz%0A2026-12-02%2000:00:00%20FAKE%20LINE=1#Name"
	if res := ParseText(link); len(res.Servers) != 1 {
		t.Fatalf("записи %+v", res.Errors)
	}
	hostlog.Close()
	data, err := os.ReadFile(filepath.Join(dir, "host.log"))
	if err != nil {
		t.Fatal(err)
	}
	if n := strings.Count(string(data), "\n"); n != 1 {
		t.Errorf("в журнале %d строк, ожидалась одна:\n%s", n, data)
	}
}

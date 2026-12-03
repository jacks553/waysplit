package hostlog

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Имя сервера из ссылки попадает в журнал через MaskLink. Перевод строки в имени не должен
// начинать новую строку журнала (так подделывают записи), ESC и знаки направления текста
// тоже убираются.
func TestMaskLinkNameStaysOneLine(t *testing.T) {
	link := "vless://11111111-1111-4222-8333-444444444444@h.example.com:443?zz=1#A%00B%E2%80%AEevil%0A2026-12-02%2000:00:00%20FAKE%20LOG%20LINE%1B%5B31m%E2%81%A6%C2%9B"
	want := "vless://1111…@h.example.com:443?…#ABevil 2026-12-02 00:00:00 FAKE LOG LINE[31m"
	if got := MaskLink(link); got != want {
		t.Errorf("MaskLink = %q, ожидалось %q", got, want)
	}
	dir := t.TempDir()
	Close()
	if err := Open(dir); err != nil {
		t.Fatal(err)
	}
	Printf("%s: неизвестные параметры пропущены: zz", MaskLink(link))
	Close()
	data, err := os.ReadFile(filepath.Join(dir, "host.log"))
	if err != nil {
		t.Fatal(err)
	}
	if n := strings.Count(string(data), "\n"); n != 1 {
		t.Errorf("в журнале %d строк, ожидалась одна:\n%s", n, data)
	}
}

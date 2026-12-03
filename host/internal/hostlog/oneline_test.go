package hostlog

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"unicode"
)

// Запись журнала — одна строка с датой и временем в начале. Перевод строки в данных (ключ
// параметра ссылки, текст ошибки, вывод программы) иначе начал бы поддельную запись, а ESC
// и знаки направления текста искажают журнал при просмотре.
func TestPrintfOneLine(t *testing.T) {
	dir := t.TempDir()
	Close()
	if err := Open(dir); err != nil {
		t.Fatal(err)
	}
	Printf("ключ %s", "zz\n2026-12-02 00:00:00 FAKE1")
	Printf("ошибка: %v", errors.New("a\r\n2026-12-02 00:00:00 FAKE2"))
	Printf("вывод: %s", []byte("b\r2026-12-02 00:00:00 FAKE3 FAKE4 FAKE5\u0085FAKE6\x1b[31m‮X\x00"))
	Close()
	data, err := os.ReadFile(filepath.Join(dir, "host.log"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
	if len(lines) != 3 {
		t.Fatalf("в журнале %d строк, ожидалось 3:\n%s", len(lines), data)
	}
	for _, l := range lines {
		if strings.HasPrefix(l, "2026-12-02") {
			t.Errorf("поддельная запись: %q", l)
		}
		if i := strings.IndexFunc(l, func(r rune) bool {
			return unicode.IsControl(r) || r == 0x2028 || r == 0x2029 || r == 0x202e
		}); i >= 0 {
			t.Errorf("в записи остался управляющий символ %q: %q", []rune(l[i:])[0], l)
		}
	}
}

package links

import (
	"strings"
	"testing"
	"unicode"
)

// badNameRune — символ, которого не должно быть в имени сервера: управляющий (C0, DEL, C1)
// или знак направления текста (им можно развернуть строку в окне).
func badNameRune(r rune) bool {
	return unicode.IsControl(r) || r == 0x061c || r == 0x200e || r == 0x200f ||
		(r >= 0x202a && r <= 0x202e) || (r >= 0x2066 && r <= 0x2069)
}

// Имя сервера приходит от провайдера. Перевод строки, нулевой байт, ESC и знаки направления
// текста уходят в окно и в host.log: можно подделать строку журнала или развернуть текст.
func TestServerNameControlChars(t *testing.T) {
	const head = "vless://11111111-1111-4222-8333-444444444444@h.example.com:443?security=none#"
	for frag, want := range map[string]string{
		"Amsterdam%0ANL":                        "Amsterdam NL",
		"EU%09%7C%09LTE":                        "EU | LTE",
		"A%00B":                                 "AB",
		"%E2%80%AEevil":                         "evil",
		"%E2%81%A6x%E2%81%A9%E2%80%8E%E2%80%8F": "x",
		"red%1B%5B31m":                          "red[31m",
		"del%7F%C2%85c1":                        "del c1",
		"%0D%0AСервер%0A":                       "Сервер",
		"Обычное имя 🇳🇱":                        "Обычное имя 🇳🇱",
	} {
		s, err := Parse(head + frag)
		if err != nil {
			t.Fatalf("%s: %v", frag, err)
		}
		if s.Name != want {
			t.Errorf("имя из %q = %q, ожидалось %q", frag, s.Name, want)
		}
	}

	link := head + "A%00B%E2%80%AEevil%0A2026-12-02%2000:00:00%20FAKE%20LOG%20LINE%1B%5B31m"
	s, err := Parse(link)
	if err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{s.Name, Preview(link)} {
		if strings.IndexFunc(text, badNameRune) >= 0 {
			t.Errorf("в имени остались управляющие символы: %q", text)
		}
	}
}

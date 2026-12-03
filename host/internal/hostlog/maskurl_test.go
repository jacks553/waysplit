package hostlog

import (
	"strings"
	"testing"
)

// Адрес подписки показывается без логина и пароля: они видны в журнале и отчётах.
func TestMaskURLHidesUserinfo(t *testing.T) {
	for in, want := range map[string]string{
		"https://user:PASSSECRET99@sub.example.com/api/sub/TOKEN": "https://sub.example.com/…",
		"http://user:PASSSECRET99@127.0.0.1:8080/sub":             "http://127.0.0.1:8080/…",
		"https://PASSSECRET99@sub.example.com":                    "https://sub.example.com",
		"https://a@b:PASSSECRET99@sub.example.com/x":              "https://sub.example.com/…",
		"https://sub.example.com;PASSSECRET99/x":                  "https://sub.example.com/…",
		"HTTPS://Sub.Example.com:8443?token=PASSSECRET99":         "HTTPS://Sub.Example.com:8443/…",
		// Незакодированные «#», «?», «/» в пароле: где кончается хост, не понять, и адрес
		// не показывается совсем (иначе видны логин и начало пароля).
		"https://user:PASS#SECRET99@sub.example.com/x": "https://***/…",
		"https://user:PASS?SECRET99@sub.example.com":   "https://***/…",
		"https://user:PASS/SECRET99@sub.example.com/x": "https://***/…",
		"https://sub.example.com/sub?mail=a@b.example": "https://sub.example.com/…",
		"https://[::1]:8443/sub":                       "https://[::1]:8443/…",
	} {
		got := MaskURL(in)
		if got != want {
			t.Errorf("MaskURL(%q) = %q, ожидалось %q", in, got, want)
		}
		if strings.Contains(got, "PASSSECRET99") {
			t.Errorf("MaskURL(%q) показал пароль: %q", in, got)
		}
	}
}

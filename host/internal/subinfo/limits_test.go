package subinfo

import (
	"fmt"
	"strings"
	"testing"
)

// JSON и YAML больше 3 МБ проверка подписки не разбирает (как и само скачивание подписки):
// в отчёте — понятный формат, а не разбор на сотни мегабайт памяти.
func TestAnalyzeStructuredTooBig(t *testing.T) {
	one := `{"remarks": "A", "outbounds": [{"protocol": "vless", "settings": {"vnext": [{"address": "a.example.com", "port": 443, "users": [{"id": "` + uuid + `"}]}]}}]}`
	big := 3<<20 + 512<<10
	json := "[" + one + strings.Repeat(" ", big) + "]"
	yaml := "proxies:\n  - {name: A, type: vless, server: a.example.com, port: 443, uuid: " + uuid + "}\n#" + strings.Repeat("x", big)
	for name, body := range map[string]string{"json-too-big": json, "yaml-too-big": yaml} {
		b := Analyze([]byte(body), "")
		if b.Format != name || b.Servers != 0 || !strings.Contains(b.FormatText, "3 МБ") {
			t.Errorf("%s: формат %q (%s), серверов %d", name, b.Format, b.FormatText, b.Servers)
		}
		if r := Report([]Result{{Client: "v2rayN", Status: 200, Body: b}}, Options{}); strings.Contains(r, "Серверов: 0") {
			t.Errorf("%s: в отчёте «Серверов: 0»:\n%s", name, r)
		}
	}
}

// Серверов больше, чем вмещает Waysplit, — отчёт об этом говорит.
func TestReportTooManyServers(t *testing.T) {
	var b strings.Builder
	for i := 0; i < 250; i++ {
		fmt.Fprintf(&b, "vless://%s@h%d.example.com:443?security=tls#S%d\n", uuid, i, i)
	}
	body := Analyze([]byte(b.String()), "")
	r := Report([]Result{{Client: "v2rayN", Status: 200, Body: body}}, Options{})
	if body.Usable != 250 || !strings.Contains(r, "Waysplit принимает не больше 199 серверов") {
		t.Errorf("запустим %d, отчёт:\n%s", body.Usable, r)
	}
}

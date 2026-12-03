package links

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"waysplit/host/internal/msg"
)

// bigJSON — Xray JSON с одним сервером, раздутый до size байт пробелами внутри массива.
func bigJSON(size int) string {
	one := `{"remarks": "A", "outbounds": [{"protocol": "vless", "settings": {"vnext": [{"address": "a.example.com", "port": 443,
	  "users": [{"id": "` + uuid + `", "encryption": "none"}]}]}, "streamSettings": {"network": "tcp", "security": "tls"}}]}`
	return "[" + one + strings.Repeat(" ", max(0, size-len(one)-2)) + "]"
}

// bigYAML — Clash YAML с одним сервером и длинным комментарием до size байт.
func bigYAML(size int) string {
	head := "proxies:\n  - {name: A, type: vless, server: a.example.com, port: 443, uuid: " + uuid + ", tls: true}\n"
	return head + "#" + strings.Repeat("x", max(0, size-len(head)-1))
}

// JSON и YAML больше 3 МБ не разбираются (их разбор берёт в памяти в десятки раз больше
// самого текста), обычный список ссылок того же размера — разбирается.
func TestConvertBodyStructuredLimit(t *testing.T) {
	const big = 3<<20 + 512<<10 // 3,5 МБ
	for name, body := range map[string]string{"JSON": bigJSON(big), "YAML": bigYAML(big)} {
		_, _, _, err := ConvertBody(body, "")
		ph, ok := msg.Of(err)
		if !ok || ph.ID != "sub_too_big_format" || ph.Params["format"] != name || ph.Params["mb"] != 3 {
			t.Errorf("%s 3,5 МБ: ожидалась фраза sub_too_big_format, получено %v (%+v)", name, err, ph)
		}
	}
	// Меньше предела — разбирается как раньше.
	if _, format, _, err := ConvertBody(bigJSON(2<<20), ""); err != nil || format != FormatXray {
		t.Errorf("JSON 2 МБ: формат %q, ошибка %v", format, err)
	}
	if _, format, _, err := ConvertBody(bigYAML(2<<20), ""); err != nil || format != FormatClash {
		t.Errorf("YAML 2 МБ: формат %q, ошибка %v", format, err)
	}
	// Ссылки — прежний предел 10 МБ.
	var b strings.Builder
	for i := 0; b.Len() < big; i++ {
		fmt.Fprintf(&b, "vless://%s@h%d.example.com:443?security=tls#S%d\n", uuid, i, i)
	}
	if out, format, _, err := ConvertBody(b.String(), ""); err != nil || format != "" || out != b.String() {
		t.Errorf("ссылки 3,5 МБ: формат %q, ошибка %v", format, err)
	}
}

// Скачанная подписка JSON 3,5 МБ — понятная фраза, а не разбор.
func TestFetchStructuredTooBig(t *testing.T) {
	body := bigJSON(3<<20 + 512<<10)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, body)
	}))
	defer srv.Close()
	_, err := FetchWith(context.Background(), srv.URL, "", nil, nil)
	if ph, ok := msg.Of(err); !ok || ph.ID != "sub_too_big_format" {
		t.Errorf("ожидалась фраза sub_too_big_format, получено %v", err)
	}
}

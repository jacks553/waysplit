package links

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Сервер из Clash YAML (или Xray / sing-box JSON), который не стал ссылкой, уходит в окно
// списком пропущенных: имя и протокол пишет провайдер. Знаки направления текста и переводы
// строки в них убираются так же, как в имени принятого сервера.
func TestSkippedServerNamesClean(t *testing.T) {
	body := "proxies:\n" +
		"  - name: \"Bad‮evil\\nFAKE\"\n" +
		"    type: \"unknown⁦proto\\r\\n\"\n" +
		"    server: a.example.com\n" +
		"    port: 443\n"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/yaml")
		w.Write([]byte(body))
	}))
	defer srv.Close()
	sub, err := FetchWith(context.Background(), srv.URL+"/sub/token", "", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(sub.Errors) != 1 {
		t.Fatalf("пропущенных %d, ожидался один: %+v", len(sub.Errors), sub.Errors)
	}
	e := sub.Errors[0]
	if e.Text != "Badevil FAKE" {
		t.Errorf("имя пропущенного сервера %q, ожидалось %q", e.Text, "Badevil FAKE")
	}
	all := e.Text + e.Reason + fmt.Sprint(e.Params)
	if strings.IndexFunc(all, badNameRune) >= 0 {
		t.Errorf("в пропущенном сервере остались управляющие символы: %q", all)
	}
}

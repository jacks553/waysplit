package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"waysplit/host/internal/nm"
)

// Ответ, в котором нет ни одного сервера, — чужие данные (страница, служба в локальной сети):
// его строки расширению не уходят, только причины. Есть серверы — строки с причинами как раньше.
func TestFetchSubscriptionHidesForeignLines(t *testing.T) {
	const uuid = "d47d7dee-9073-46b1-a078-dc5be5c1524b"
	// Без серверов компаньон повторяет запрос с идентификатором устройства: он — во временной папке.
	t.Setenv("LOCALAPPDATA", t.TempDir())
	foreign := "root:x:0:0 local secret line one\nsecond secret line token=abcdef0123456789\n"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/mixed" {
			fmt.Fprintf(w, "vless://%s@nl.example.com:443?security=tls#NL\n%s", uuid, foreign)
			return
		}
		fmt.Fprint(w, foreign)
	}))
	defer srv.Close()
	fetch := func(path string) *subscriptionResult {
		t.Helper()
		raw, _ := json.Marshal(map[string]any{"url": srv.URL + path})
		res, err := (&nmHost{}).fetchSubscription(context.Background(), &nm.Request{Cmd: "fetch_subscription", Raw: raw})
		if err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		return res
	}
	res := fetch("/foreign")
	if len(res.Servers) != 0 || len(res.Errors) != 2 {
		t.Fatalf("серверов %d, пропущенных %d", len(res.Servers), len(res.Errors))
	}
	for _, e := range res.Errors {
		if e.Text != "" || e.Reason == "" {
			t.Errorf("строка чужого ответа ушла расширению: %+v", e)
		}
	}
	if data, _ := json.Marshal(res); strings.Contains(string(data), "secret") {
		t.Errorf("в ответе строки чужого ответа: %s", data)
	}
	res = fetch("/mixed")
	if len(res.Servers) != 1 || len(res.Errors) != 2 || res.Errors[0].Text == "" {
		t.Errorf("подписка с сервером: серверов %d, пропущенные %+v", len(res.Servers), res.Errors)
	}
}

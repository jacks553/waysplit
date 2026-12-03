package links

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Заголовки устройства — только хосту подписки: при перенаправлении на другой хост их нет,
// на тот же хост (другой путь) — есть.
func TestGetDeviceHeadersStayOnHost(t *testing.T) {
	dev := http.Header{}
	dev.Set("x-hwid", "abcdefghij123")
	dev.Set("x-device-os", "Windows")
	dev.Set("x-ver-os", "10.0.26100")
	dev.Set("x-device-model", "Chrome")
	var seen http.Header
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = r.Header.Clone()
	}))
	defer other.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/other":
			// Тот же компьютер, но другое имя хоста: 127.0.0.1 → localhost.
			http.Redirect(w, r, strings.Replace(other.URL, "127.0.0.1", "localhost", 1)+"/x", http.StatusFound)
		case "/same":
			http.Redirect(w, r, "/final", http.StatusFound)
		default:
			seen = r.Header.Clone()
		}
	}))
	defer srv.Close()
	if !strings.Contains(other.URL, "127.0.0.1") {
		t.Fatalf("тестовый сервер не на 127.0.0.1: %s", other.URL)
	}

	seen = nil
	if _, err := Get(context.Background(), Request{URL: srv.URL + "/other", Header: dev}); err != nil {
		t.Fatal(err)
	}
	if seen == nil {
		t.Fatal("второй хост не получил запрос")
	}
	for _, k := range []string{"X-Hwid", "X-Device-Os", "X-Ver-Os", "X-Device-Model"} {
		if v := seen.Get(k); v != "" {
			t.Errorf("другой хост получил %s=%q", k, v)
		}
	}
	// Referer Go ставит сам, и в нём прежний адрес целиком: адрес подписки с секретом.
	if v := seen.Get("Referer"); v != "" {
		t.Errorf("другой хост получил Referer=%q", v)
	}

	seen = nil
	if _, err := Get(context.Background(), Request{URL: srv.URL + "/same", Header: dev}); err != nil {
		t.Fatal(err)
	}
	if seen.Get("X-Hwid") != "abcdefghij123" || seen.Get("X-Device-Model") != "Chrome" {
		t.Errorf("тот же хост не получил заголовки устройства: %v", seen)
	}
}

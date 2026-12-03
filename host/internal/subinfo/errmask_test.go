package subinfo

import (
	"context"
	"errors"
	"net"
	"strings"
	"testing"

	"waysplit/host/internal/links"
)

// Текст сетевой ошибки способа уходит в окно и в отчёт. В нём бывает хост подписки
// («адрес сервера подписки не найден (хост)»), а ключ подписки бывает и в поддомене.
func TestRunErrorMasked(t *testing.T) {
	const host = "k3y9secret77.sub.example.com"
	withGet(t, func(_ context.Context, r links.Request) (*links.Response, error) {
		if r.UserAgent == Clients[0].UserAgent {
			return &links.Response{}, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
		}
		return &links.Response{Status: 200, Header: map[string][]string{}, ReadErr: errors.New("read tcp " + host + ":443: wsarecv: reset")}, nil
	})
	results := Run(context.Background(), "https://"+host+"/sub", Options{Clients: Clients[:2]})
	if len(results) != 2 || results[0].Error == "" || results[1].Error == "" {
		t.Fatalf("результаты %+v", results)
	}
	for _, r := range results {
		if strings.Contains(r.Error, "k3y9secret77") {
			t.Errorf("способ %s: хост подписки в тексте ошибки: %q", r.Client, r.Error)
		}
	}
	if !strings.HasPrefix(results[0].Error, "адрес сервера подписки не найден") {
		t.Errorf("причина %q", results[0].Error)
	}
}

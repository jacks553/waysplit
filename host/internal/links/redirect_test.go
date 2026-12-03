package links

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"testing"
)

// Перенаправление с внешнего адреса на этот компьютер или в локальную сеть запрещено: внешний
// сервер подписки не должен заставить компаньон сходить в локальную службу и вернуть её ответ.
// Оба тестовых сервера на 127.0.0.1, поэтому «внешний» — по порту (классификатор подменяется).
func TestGetRedirectToLocal(t *testing.T) {
	asked := 0
	local := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked++
		fmt.Fprint(w, "local secret\n")
	}))
	defer local.Close()
	public := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, local.URL+"/admin", http.StatusFound)
	}))
	defer public.Close()
	publicPort := netip.MustParseAddrPort(public.Listener.Addr().String()).Port()
	defer func(f func(netip.AddrPort) bool) { isLocalAddr = f }(isLocalAddr)
	isLocalAddr = func(a netip.AddrPort) bool { return a.Port() != publicPort }

	_, err := FetchWith(context.Background(), public.URL+"/sub", "", nil, nil)
	if !errors.Is(err, ErrRedirectLocal) {
		t.Errorf("внешний → локальный: ожидалась ErrRedirectLocal, получено %v", err)
	}
	if asked != 0 {
		t.Errorf("локальный сервер получил %d запросов", asked)
	}

	// Сама подписка на локальном адресе — перенаправления на локальные адреса можно.
	isLocalAddr = func(netip.AddrPort) bool { return true }
	if _, err := Get(context.Background(), Request{URL: public.URL + "/sub"}); err != nil || asked != 1 {
		t.Errorf("локальная подписка: ошибка %v, запросов к локальному %d", err, asked)
	}

	// Через прокси (через VPN) адреса не проверяются: соединение идёт к прокси, а не к ним.
	checked := 0
	isLocalAddr = func(netip.AddrPort) bool { checked++; return true }
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "через прокси\n")
	}))
	defer proxy.Close()
	pu, _ := url.Parse(proxy.URL)
	if _, err := Get(context.Background(), Request{URL: "http://sub.example.invalid/sub", Proxy: pu}); err != nil || checked != 0 {
		t.Errorf("через прокси: ошибка %v, проверок адреса %d", err, checked)
	}
}

func TestIsLocalAddr(t *testing.T) {
	for addr, want := range map[string]bool{
		"127.0.0.1:80": true, "127.8.9.10:80": true, "[::1]:80": true, "10.1.2.3:80": true, "172.16.0.1:80": true,
		"172.31.255.255:80": true, "192.168.1.1:80": true, "169.254.169.254:80": true, "[fc00::1]:80": true,
		"[fd12::1]:80": true, "[fe80::1]:80": true, "0.0.0.0:80": true, "[::ffff:127.0.0.1]:80": true,
		"8.8.8.8:443": false, "172.32.0.1:443": false, "[2001:4860::8888]:443": false, "100.64.0.1:443": false,
	} {
		if got := isLocalAddr(netip.MustParseAddrPort(addr)); got != want {
			t.Errorf("%s: %v, ожидалось %v", addr, got, want)
		}
	}
}

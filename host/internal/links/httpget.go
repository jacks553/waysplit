package links

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync/atomic"
	"syscall"
	"time"

	"waysplit/host/internal/msg"
)

// Request — запрос к адресу подписки.
type Request struct {
	URL       string
	UserAgent string        // "" — DefaultUserAgent
	Proxy     *url.URL      // nil — напрямую; иначе через локальный прокси (порт сервера в ядре)
	Header    http.Header   // свои заголовки (например, устройства: x-hwid… — только по https и только хосту подписки)
	Timeout   time.Duration // на весь запрос; 0 — 50 с
}

// Response — ответ сервера подписки. Тело — не больше 10 МБ (TooBig — было больше); ReadErr —
// тело оборвалось на середине. Redirects — сколько было перенаправлений.
type Response struct {
	Status     int
	StatusLine string // «404 Not Found»
	Header     http.Header
	Body       []byte
	TooBig     bool
	ReadErr    error
	Redirects  int
}

// ErrBadURL — адрес подписки не разобрать.
var ErrBadURL = msg.E("bad_sub_url")

// ErrRedirectLocal — внешний сервер подписки перенаправил на этот компьютер или в локальную сеть.
var ErrRedirectLocal = msg.E("sub_net", "reason", msg.New("net_redirect_local"))

// isLocalAddr — адрес этого компьютера или локальной сети: 127.0.0.0/8, ::1, 10/8, 172.16/12,
// 192.168/16, fc00::/7, 169.254/16, fe80::/10 и 0.0.0.0 (он ведёт на этот же компьютер).
// Переменная — чтобы тест подменил её: тестовые серверы все на 127.0.0.1.
var isLocalAddr = func(a netip.AddrPort) bool {
	ip := a.Addr().Unmap()
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsUnspecified()
}

// Get — общее для скачивания подписки (FetchWith) и её проверки (пакет subinfo): запрос,
// перенаправления (не больше 10; заголовки Go переносит на новый адрес, поэтому идентификатор
// устройства — только по https и после перенаправлений, а на другой хост свои заголовки не
// уходят), чтение не больше 10 МБ.
// Ошибка — ответа не было вовсе (адрес, сеть, ErrDeviceInsecure); код не 200 — не ошибка.
func Get(ctx context.Context, r Request) (*Response, error) {
	ua := r.UserAgent
	if ua == "" {
		ua = DefaultUserAgent
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimSpace(r.URL), nil)
	if err != nil {
		return nil, ErrBadURL
	}
	for k, v := range r.Header {
		req.Header[k] = v
	}
	device := hasDevice(req.Header)
	if device && !SecureForDevice(req.URL) {
		return nil, ErrDeviceInsecure
	}
	req.Header.Set("User-Agent", ua)
	timeout := r.Timeout
	if timeout <= 0 {
		timeout = 50 * time.Second
	}
	tr := &http.Transport{TLSHandshakeTimeout: 15 * time.Second, ResponseHeaderTimeout: min(timeout, 30*time.Second)}
	// Внешний сервер подписки не должен заставить компаньон сходить в службу на этом компьютере
	// или в локальной сети и вернуть её ответ в окно. Сама подписка на локальном адресе — можно
	// всё. Через прокси (через VPN) соединение идёт к прокси: проверять нечего.
	var redirected, localFirst atomic.Bool
	if r.Proxy != nil {
		tr.Proxy = http.ProxyURL(r.Proxy)
	} else {
		d := &net.Dialer{Control: func(_, address string, _ syscall.RawConn) error {
			a, err := netip.ParseAddrPort(address)
			if err != nil || !isLocalAddr(a) {
				return nil
			}
			if !redirected.Load() {
				localFirst.Store(true)
				return nil
			}
			if !localFirst.Load() {
				return ErrRedirectLocal
			}
			return nil
		}}
		tr.DialContext = d.DialContext
		tr.ForceAttemptHTTP2 = true // свой DialContext иначе выключает HTTP/2, а раньше он был
	}
	defer tr.CloseIdleConnections()
	out := &Response{}
	first := req.URL.Hostname()
	left := false // было перенаправление на другой хост
	client := &http.Client{Transport: tr, Timeout: timeout, CheckRedirect: func(next *http.Request, via []*http.Request) error {
		out.Redirects = len(via)
		if len(via) >= 10 {
			return errors.New("слишком много перенаправлений")
		}
		redirected.Store(true)
		if device && !SecureForDevice(next.URL) {
			return ErrDeviceInsecure
		}
		// Свои заголовки (устройства: x-hwid…) — только хосту подписки. Go переносит их на любой
		// новый адрес, а идентификатор устройства чужому хосту знать незачем. Один раз ушли на
		// другой хост — дальше их нет и при возврате.
		if !strings.EqualFold(next.URL.Hostname(), first) {
			left = true
		}
		if left {
			for k := range r.Header {
				next.Header.Del(k)
			}
		}
		// Referer Go ставит сам, и в нём прежний адрес целиком: адрес подписки с секретом, по
		// которому любой скачает весь список серверов. Компаньону Referer не нужен ни на каком хосте.
		next.Header.Del("Referer")
		return nil
	}}
	resp, err := client.Do(req)
	if errors.Is(err, ErrDeviceInsecure) {
		return out, ErrDeviceInsecure
	}
	if errors.Is(err, ErrRedirectLocal) {
		return out, ErrRedirectLocal
	}
	if err != nil {
		return out, err
	}
	defer resp.Body.Close()
	out.Status, out.StatusLine, out.Header = resp.StatusCode, resp.Status, resp.Header
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	if len(body) > maxBody {
		body, out.TooBig = body[:maxBody], true
	}
	out.Body, out.ReadErr = body, err
	return out, nil
}

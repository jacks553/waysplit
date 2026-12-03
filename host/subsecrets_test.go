package main

import (
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"waysplit/host/internal/hostlog"
	"waysplit/host/internal/nm"
)

// askHost отправляет команду компаньону так же, как Chrome (через nm.Serve), и возвращает
// ответ целиком: что увидит расширение.
func askHost(t *testing.T, h *nmHost, cmd, subURL string) string {
	t.Helper()
	data, _ := json.Marshal(map[string]any{"id": 1, "cmd": cmd, "url": subURL})
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	done := make(chan struct{})
	go func() {
		nm.Serve(context.Background(), inR, outW, h.handle)
		close(done)
	}()
	if err := nm.Write(inW, data); err != nil {
		t.Fatal(err)
	}
	resp, err := nm.Read(outR)
	if err != nil {
		t.Fatal(err)
	}
	inW.Close()
	<-done
	return string(resp)
}

// dropServer — сервер, который читает начало запроса и закрывает соединение: так обрывается
// связь с подпиской. У клиента EOF и по http, и по https (обрыв во время рукопожатия TLS).
func dropServer(t *testing.T) string {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { l.Close() })
	go func() {
		for {
			c, err := l.Accept()
			if err != nil {
				return
			}
			c.SetReadDeadline(time.Now().Add(2 * time.Second))
			c.Read(make([]byte, 64<<10))
			c.Close()
		}
	}()
	return l.Addr().String()
}

// Связь с подпиской оборвалась. Адрес подписки с ключом не должен попасть ни в ответ
// расширению (оттуда он идёт в окно, журнал событий и «Сообщить об ошибке»), ни в host.log,
// ни в отчёт «Проверить подписку». Маска знает только исходную строку адреса, а сетевая
// ошибка Go пишет адрес по-своему: после перенаправления, без пароля, с %XX вместо пробела,
// а адрес перенаправления, который не разобрать, — в саму причину.
func TestSubscriptionNetErrorHidesURL(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("LOCALAPPDATA", tmp)
	hostlog.Close()
	if err := hostlog.Open(filepath.Join(tmp, "Waysplit")); err != nil {
		t.Fatal(err)
	}
	defer hostlog.Close()
	logPath := filepath.Join(tmp, "Waysplit", "host.log")

	drop := dropServer(t)
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/tls/") {
			http.Redirect(w, r, "https://"+drop+"/api/sub/TLSTOKEN-abcdef123456", http.StatusFound)
			return
		}
		// Адрес, который Go не разбирает: он попадает в саму причину ошибки, а не в *url.Error.
		if strings.HasPrefix(r.URL.Path, "/badloc/") {
			w.Header().Set("Location", "http://sub.example.com/api/sub/LOCKEY-abcdef123456%zz")
			w.WriteHeader(http.StatusFound)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/badspace/") {
			w.Header().Set("Location", "http://sub.example.com/api/sub/LOCSPACE KEYPART-abcdef123456%zz")
			w.WriteHeader(http.StatusFound)
			return
		}
		http.Redirect(w, r, "http://"+drop+"/api/sub/REDIRTOKEN-abcdef123456?key=REDIRQUERY-zzzzzz99", http.StatusFound)
	}))
	defer redirect.Close()

	cases := []struct {
		name, url string
		secrets   []string
	}{
		{"обрыв", "http://" + drop + "/api/sub/PLAINTOKEN-abcdef123456", []string{"PLAINTOKEN"}},
		{"перенаправление", redirect.URL + "/s/SHORTCODE77", []string{"REDIRTOKEN", "REDIRQUERY", "SHORTCODE77"}},
		{"перенаправление с http на https", redirect.URL + "/tls/SHORTCODE88", []string{"TLSTOKEN", "SHORTCODE88"}},
		{"перенаправление на адрес, который не разобрать", redirect.URL + "/badloc/SHORTCODE66", []string{"LOCKEY", "SHORTCODE66"}},
		{"то же с пробелом в адресе", redirect.URL + "/badspace/SHORTCODE55", []string{"LOCSPACE", "KEYPART", "SHORTCODE55"}},
		{"логин и пароль в адресе", "http://user:PASSSECRET99@" + drop + "/api/sub/USERINFOTOKEN-123456", []string{"USERINFOTOKEN", "PASSSECRET99"}},
		{"схема заглавными", "HTTP://" + drop + "/api/sub/UPPERTOKEN-123456", []string{"UPPERTOKEN"}},
		{"пробел в пути", "http://" + drop + "/api/sub/SPACE TOKEN-123456", []string{"SPACE", "TOKEN-123456"}},
		{"кириллица в пути", "http://" + drop + "/api/sub/ТОКЕН-секрет-123456", []string{"секрет", "%D1%81%D0%B5%D0%BA"}},
		{"фрагмент", "http://" + drop + "/api/sub/FRAGTOKEN-123456#frag", []string{"FRAGTOKEN"}},
		{"ключ в параметре", "http://" + drop + "/sub?token=QUERYTOKEN-123456&x=1", []string{"QUERYTOKEN"}},
		{"a/../ в пути", "http://" + drop + "/a/../sub/DOTTOKEN-123456", []string{"DOTTOKEN"}},
	}
	seen := 0
	newLog := func() string {
		data, _ := os.ReadFile(logPath)
		s := string(data[min(seen, len(data)):])
		seen = len(data)
		return s
	}
	check := func(caseName, where, text string, secrets []string) {
		t.Helper()
		for _, s := range secrets {
			if strings.Contains(text, s) {
				t.Errorf("%s: в %s остался %q:\n%s", caseName, where, s, text)
			}
		}
	}
	for _, c := range cases {
		resp := askHost(t, &nmHost{}, "fetch_subscription", c.url)
		if !strings.Contains(resp, `"msg":"sub_net"`) {
			t.Errorf("%s: ожидалась сетевая ошибка sub_net: %s", c.name, resp)
		}
		check(c.name, "ответе на fetch_subscription", resp, c.secrets)
		check(c.name, "host.log после fetch_subscription", newLog(), c.secrets)

		resp = askHost(t, &nmHost{}, "sub_info", c.url)
		if !strings.Contains(resp, "Ответа нет") {
			t.Errorf("%s: в отчёте нет строки «Ответа нет»: %s", c.name, resp)
		}
		check(c.name, "отчёте sub_info", resp, c.secrets)
		check(c.name, "host.log после sub_info", newLog(), c.secrets)
	}

	// Проверили одну подписку, потом не скачалась другая подписка того же провайдера:
	// хост и части первого адреса уже запомнены как секреты.
	h := &nmHost{}
	askHost(t, h, "sub_info", "http://"+drop+"/api/sub/FIRSTTOKEN-abcdef123456")
	newLog()
	resp := askHost(t, h, "fetch_subscription", "http://"+drop+"/api/sub/SECONDTOKEN-abcdef123456")
	check("вторая подписка на том же хосте", "ответе на fetch_subscription", resp, []string{"SECONDTOKEN"})
	check("вторая подписка на том же хосте", "host.log", newLog(), []string{"SECONDTOKEN"})
}

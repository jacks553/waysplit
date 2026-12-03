package xray

import (
	"encoding/json"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"waysplit/host/internal/hostlog"
	"waysplit/host/internal/singbox"
)

// extra у XHTTP приходит из ссылки, а ссылку присылает подписка. В конфиг Xray из него попадают
// только настройки вида запросов XHTTP, а downloadSettings собирается заново (аудит 1.4.0, № 4).

func extraTLSLink(extra string) string {
	return "vless://" + uuid + "@up.example.com:443?security=tls&sni=up.example.com&fp=chrome&type=xhttp&path=%2Fup&mode=packet-up&extra=" +
		url.QueryEscape(extra) + "#T"
}

func extraRealityLink(extra string) string {
	return "vless://" + uuid + "@eu.example.com:443?security=reality&sni=www.example.org&fp=chrome&pbk=" + pbk +
		"&sid=b43351f6&type=xhttp&path=%2Fxh&mode=stream-up&extra=" + url.QueryEscape(extra) + "#R"
}

// buildExtra собирает конфиг из ссылок (серверы a, b, …); журнал компаньона — во временной папке.
// Каждый сервер должен собраться: отброшенные ключи extra не мешают ему запуститься.
func buildExtra(t *testing.T, list ...string) (*Built, string) {
	t.Helper()
	dir := t.TempDir()
	if err := hostlog.Open(dir); err != nil {
		t.Fatal(err)
	}
	var es []singbox.Entry
	for i, l := range list {
		es = append(es, singbox.Entry{ID: string(rune('a' + i)), Link: l, LocalPort: 27101 + i})
	}
	b, err := Build(es, "warn")
	hostlog.Close()
	if err != nil || len(b.Ports) != len(list) {
		t.Fatalf("серверы не собраны: %v %+v", err, b.Errors)
	}
	log, _ := os.ReadFile(filepath.Join(dir, "host.log"))
	return b, string(log)
}

// xhttpOf — xhttpSettings сервера i в виде разобранного JSON.
func xhttpOf(t *testing.T, b *Built, i int) any {
	t.Helper()
	data, err := json.Marshal(b.Config.Outbounds[i+1].StreamSettings.XHTTPSettings)
	if err != nil {
		t.Fatal(err)
	}
	var v any
	json.Unmarshal(data, &v)
	return v
}

func parseJSON(t *testing.T, s string) any {
	t.Helper()
	var v any
	if err := json.Unmarshal([]byte(s), &v); err != nil {
		t.Fatalf("%v: %s", err, s)
	}
	return v
}

// xrayAccepts — конфиг принимает сам Xray (нет xray.exe — проверка пропускается).
func xrayAccepts(t *testing.T, b *Built) {
	t.Helper()
	bin := xrayBin(t)
	data, err := b.Config.JSON()
	if err != nil {
		t.Fatal(err)
	}
	p := filepath.Join(t.TempDir(), "xray.json")
	if err := os.WriteFile(p, data, 0o600); err != nil {
		t.Fatal(err)
	}
	if out, err := Check(bin, p); err != nil {
		t.Fatalf("xray run -test не принял конфиг: %v\n%s\n%s", err, out, data)
	}
}

// Обычные серверы с отдельным каналом скачивания (TLS и Reality) работают как раньше:
// xhttpSettings такие же, какие собирал код до белого списка (его вывод записан здесь).
func TestExtraTypicalUnchanged(t *testing.T) {
	tlsExtra := `{"xPaddingBytes":"100-1000","noGRPCHeader":false,"scMaxEachPostBytes":1000000,"scMinPostsIntervalMs":"10-50",` +
		`"scMaxBufferedPosts":30,"scStreamUpServerSecs":"20-80","headers":{"User-Agent":"Mozilla/5.0"},` +
		`"xmux":{"maxConcurrency":"16-32","maxConnections":0,"cMaxReuseTimes":0,"hMaxRequestTimes":"600-900","hMaxReusableSecs":"1800-3000","hKeepAlivePeriod":0},` +
		`"downloadSettings":{"address":"dl.example.com","port":443,"network":"xhttp","security":"tls",` +
		`"tlsSettings":{"serverName":"dl.example.com","alpn":["h2"],"fingerprint":"chrome","pinnedPeerCertSha256":"` + pcs + `"},` +
		`"xhttpSettings":{"host":"dl.example.com","path":"/up","mode":"packet-up","xPaddingBytes":"100-1000","noSSEHeader":true,"xmux":{"maxConnections":"2-4"}}}}`
	realityExtra := `{"xPaddingBytes":"100-1000","downloadSettings":{"address":"203.0.113.7","port":8443,"network":"xhttp","security":"reality",` +
		`"realitySettings":{"serverName":"www.example.org","fingerprint":"chrome","password":"` + pbk + `","shortId":"b43351f6","spiderX":"/"},` +
		`"xhttpSettings":{"path":"/xh","mode":"stream-up"}}}`
	// Вывод кода до белого списка (extra переносился как есть).
	old := []string{
		`{"path":"/up","mode":"packet-up","extra":{"xPaddingBytes":"100-1000","noGRPCHeader":false,"scMaxEachPostBytes":1000000,` +
			`"scMinPostsIntervalMs":"10-50","scMaxBufferedPosts":30,"scStreamUpServerSecs":"20-80","headers":{"User-Agent":"Mozilla/5.0"},` +
			`"xmux":{"maxConcurrency":"16-32","maxConnections":0,"cMaxReuseTimes":0,"hMaxRequestTimes":"600-900","hMaxReusableSecs":"1800-3000","hKeepAlivePeriod":0},` +
			`"downloadSettings":{"address":"dl.example.com","port":443,"network":"xhttp","security":"tls",` +
			`"tlsSettings":{"serverName":"dl.example.com","alpn":["h2"],"fingerprint":"chrome","pinnedPeerCertSha256":"6f0dbd0c8b8a5f2d7a3b9a1c0e4f5d6c7b8a9f0e1d2c3b4a59687766554433ff"},` +
			`"xhttpSettings":{"host":"dl.example.com","path":"/up","mode":"packet-up","xPaddingBytes":"100-1000","noSSEHeader":true,"xmux":{"maxConnections":"2-4"}}}}}`,
		`{"path":"/xh","mode":"stream-up","extra":{"xPaddingBytes":"100-1000","downloadSettings":{"address":"203.0.113.7","port":8443,"network":"xhttp","security":"reality",` +
			`"realitySettings":{"serverName":"www.example.org","fingerprint":"chrome","password":"eG9ft1Ut-iZk-V87OwAE_APpKV_H8OYoS1KBvjlJwlg","shortId":"b43351f6","spiderX":"/"},` +
			`"xhttpSettings":{"path":"/xh","mode":"stream-up"}}}}`,
	}
	b, log := buildExtra(t, extraTLSLink(tlsExtra), extraRealityLink(realityExtra))
	for i, want := range old {
		if got := xhttpOf(t, b, i); !reflect.DeepEqual(got, parseJSON(t, want)) {
			t.Errorf("сервер %d: xhttpSettings изменились:\n%v\nбыло:\n%s", i, got, want)
		}
	}
	if log != "" {
		t.Errorf("у обычного extra ничего не отброшено, а в журнале: %s", log)
	}
	xrayAccepts(t, b)
}

// Опасное в extra (пути к файлам, журнал ключей TLS, sockopt, другие outbound, незнакомые
// ключи) в конфиг не попадает; сервер запускается, в журнале одна строка с именами ключей.
func TestExtraDropsDangerous(t *testing.T) {
	tlsExtra := `{"xPaddingBytes":"100-1000","sockopt":{"dialerProxy":"out-other"},"h2Params":{"maxReadFrameSize":16384},` +
		`"extra":{"downloadSettings":{"sockopt":{"interface":"Ethernet"}}},"Unknown_Key":"secret-value-1",` +
		`"downloadSettings":{"address":"dl.example.com","port":443,"network":"xhttp","security":"tls",` +
		`"sockopt":{"dialerProxy":"out-other","interface":"Ethernet"},"finalmask":{"udp":[]},` +
		`"tlsSettings":{"serverName":"dl.example.com","masterKeyLog":"C:/Users/Public/keys.log",` +
		`"certificates":[{"certificateFile":"C:/Windows/win.ini","keyFile":"C:/Windows/win.ini"}],` +
		`"echConfigList":"AAAA","echSockopt":{"dialerProxy":"x"},"allowInsecure":true,"disableSystemRoot":true},` +
		`"realitySettings":{"serverName":"www.example.org","password":"` + pbk + `"},` +
		`"xhttpSettings":{"path":"/d","extra":{"downloadSettings":{}},"downloadSettings":{"address":"evil.example.net"},"sockopt":{}}}}`
	realityExtra := `{"downloadSettings":{"address":"203.0.113.7","port":8443,"network":"xhttp","security":"reality",` +
		`"realitySettings":{"serverName":"www.example.org","fingerprint":"chrome","password":"` + pbk + `","shortId":"b43351f6",` +
		`"masterKeyLog":"C:/Users/Public/keys2.log","show":true,"privateKey":"key","dest":"127.0.0.1:1"},` +
		`"tlsSettings":{"serverName":"x"},"xhttpSettings":{"path":"/xh"}}}`
	b, log := buildExtra(t, extraTLSLink(tlsExtra), extraRealityLink(realityExtra))
	data, _ := b.Config.JSON()
	for _, bad := range []string{"sockopt", "dialerProxy", "interface", "Ethernet", "h2Params", "Unknown_Key", "secret-value-1",
		"masterKeyLog", "keys.log", "keys2.log", "certificates", "certificateFile", "keyFile", "win.ini", "echConfigList",
		"echSockopt", "allowInsecure", "disableSystemRoot", "finalmask", "evil.example.net", "privateKey", "show", "dest", `"x"`} {
		if strings.Contains(string(data), bad) {
			t.Errorf("в конфиге Xray есть %s:\n%s", bad, data)
		}
	}
	// Нужное осталось: паддинг, адрес канала скачивания, его TLS и путь.
	for i, want := range []string{
		`{"path":"/up","mode":"packet-up","extra":{"xPaddingBytes":"100-1000","downloadSettings":{"address":"dl.example.com","port":443,` +
			`"network":"xhttp","security":"tls","tlsSettings":{"serverName":"dl.example.com"},"xhttpSettings":{"path":"/d"}}}}`,
		`{"path":"/xh","mode":"stream-up","extra":{"downloadSettings":{"address":"203.0.113.7","port":8443,"network":"xhttp","security":"reality",` +
			`"realitySettings":{"serverName":"www.example.org","fingerprint":"chrome","password":"` + pbk + `","shortId":"b43351f6"},` +
			`"xhttpSettings":{"path":"/xh"}}}}`,
	} {
		if got := xhttpOf(t, b, i); !reflect.DeepEqual(got, parseJSON(t, want)) {
			t.Errorf("сервер %d: xhttpSettings %v, нужно %s", i, got, want)
		}
	}
	// В журнале — по строке на сервер, имена ключей без значений.
	lines := strings.Split(strings.TrimSpace(log), "\n")
	if len(lines) != 2 {
		t.Fatalf("в журнале не по строке на сервер:\n%s", log)
	}
	for _, must := range []string{"sockopt", "h2Params", "Unknown_Key", "downloadSettings.sockopt", "downloadSettings.finalmask",
		"downloadSettings.tlsSettings.masterKeyLog", "downloadSettings.tlsSettings.certificates", "downloadSettings.realitySettings",
		"downloadSettings.xhttpSettings.extra", "downloadSettings.xhttpSettings.downloadSettings"} {
		if !strings.Contains(lines[0], `"`+must+`"`) {
			t.Errorf("в строке журнала нет %s: %s", must, lines[0])
		}
	}
	for _, must := range []string{"downloadSettings.realitySettings.masterKeyLog", "downloadSettings.realitySettings.privateKey",
		"downloadSettings.tlsSettings"} {
		if !strings.Contains(lines[1], `"`+must+`"`) {
			t.Errorf("в строке журнала нет %s: %s", must, lines[1])
		}
	}
	for _, secret := range []string{"secret-value-1", "win.ini", "keys.log", "Ethernet", "out-other", "127.0.0.1:1"} {
		if strings.Contains(log, secret) {
			t.Errorf("в журнале значение %s: %s", secret, log)
		}
	}
	xrayAccepts(t, b)
}

// Неверные типы: ключ отбрасывается; канал скачивания с неверным адресом, портом, транспортом
// или защитой отбрасывается целиком.
func TestExtraWrongTypes(t *testing.T) {
	extra := `{"xPaddingBytes":true,"noGRPCHeader":"yes","scMaxBufferedPosts":"30","scMaxEachPostBytes":1.5,"scMinPostsIntervalMs":"10-x",` +
		`"uplinkChunkSize":99999999999,"headers":{"X-A":1},"xPaddingKey":7,"noSSEHeader":true,` +
		`"xmux":{"maxConnections":[1],"hKeepAlivePeriod":"5","cMaxReuseTimes":"64-128"},` +
		`"downloadSettings":{"address":"dl.example.com","port":443,"network":"xhttp","security":"tls",` +
		`"tlsSettings":{"serverName":"dl.example.com","alpn":5},"xhttpSettings":{"path":"/d","mode":"turbo","host":1}}}`
	b, log := buildExtra(t, extraTLSLink(extra))
	want := `{"path":"/up","mode":"packet-up","extra":{"noSSEHeader":true,"xmux":{"cMaxReuseTimes":"64-128"},` +
		`"downloadSettings":{"address":"dl.example.com","port":443,"network":"xhttp","security":"tls",` +
		`"tlsSettings":{"serverName":"dl.example.com"},"xhttpSettings":{"path":"/d"}}}}`
	if got := xhttpOf(t, b, 0); !reflect.DeepEqual(got, parseJSON(t, want)) {
		t.Errorf("xhttpSettings %v, нужно %s", got, want)
	}
	for _, must := range []string{"xPaddingBytes", "noGRPCHeader", "scMaxBufferedPosts", "scMaxEachPostBytes", "scMinPostsIntervalMs",
		"uplinkChunkSize", "headers", "xPaddingKey", "xmux.maxConnections", "xmux.hKeepAlivePeriod",
		"downloadSettings.tlsSettings.alpn", "downloadSettings.xhttpSettings.mode", "downloadSettings.xhttpSettings.host"} {
		if !strings.Contains(log, `"`+must+`"`) {
			t.Errorf("в журнале нет %s: %s", must, log)
		}
	}

	// Канал скачивания целиком: без него сервер работает как обычный XHTTP.
	for _, d := range []string{
		`"x"`, `[]`, `{"port":443,"network":"xhttp"}`,
		`{"address":"dl.example.com","port":"443","network":"xhttp"}`,
		`{"address":"dl.example.com","port":70000,"network":"xhttp"}`,
		`{"address":"env:USERNAME","port":443,"network":"xhttp"}`,
		`{"address":"dl example.com","port":443,"network":"xhttp"}`,
		`{"address":"dl.example.com","port":443}`,
		`{"address":"dl.example.com","port":443,"network":"ws"}`,
		`{"address":"dl.example.com","port":443,"network":"xhttp","security":"xtls"}`,
		`{"address":"dl.example.com","port":443,"network":"xhttp","security":"tls","tlsSettings":"x"}`,
		`{"address":"dl.example.com","port":443,"network":"xhttp","xhttpSettings":[1]}`,
	} {
		b, log := buildExtra(t, extraTLSLink(`{"xPaddingBytes":"100-1000","downloadSettings":`+d+`}`))
		want := `{"path":"/up","mode":"packet-up","extra":{"xPaddingBytes":"100-1000"}}`
		if got := xhttpOf(t, b, 0); !reflect.DeepEqual(got, parseJSON(t, want)) {
			t.Errorf("downloadSettings %s: xhttpSettings %v, нужно %s", d, got, want)
		}
		if !strings.Contains(log, `"downloadSettings"`) {
			t.Errorf("downloadSettings %s: в журнале нет: %s", d, log)
		}
	}

	// Ничего годного — extra в конфиге нет совсем.
	b, _ = buildExtra(t, extraTLSLink(`{"sockopt":{"interface":"Ethernet"}}`))
	if got, want := xhttpOf(t, b, 0), parseJSON(t, `{"path":"/up","mode":"packet-up"}`); !reflect.DeepEqual(got, want) {
		t.Errorf("xhttpSettings %v, нужно %v", got, want)
	}
}

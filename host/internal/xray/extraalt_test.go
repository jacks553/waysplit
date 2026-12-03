package xray

import (
	"reflect"
	"strings"
	"testing"
)

// Xray понимает в downloadSettings и запасные имена (infra/conf/transport_internet.go, StreamConfig,
// v26.10.31 и v26.11.9): method вместо network, и если есть оба, берёт method; splithttpSettings
// вместо xhttpSettings, и если есть оба, берёт xhttpSettings. Адрес не IP Xray берёт как домен
// любой строкой (common/net/address.go, ParseAddress): с точкой в конце и не латиницей тоже.
// Такие каналы скачивания Waysplit принимает так же, как с основными именами.
func TestExtraDownloadAltNames(t *testing.T) {
	const base = `"port":443,"security":"none"`
	cases := []struct{ dl, want string }{
		{`{"address":"dl.example.com",` + base + `,"method":"xhttp","splithttpSettings":{"path":"/d"}}`,
			`{"address":"dl.example.com","port":443,"network":"xhttp","security":"none","xhttpSettings":{"path":"/d"}}`},
		{`{"address":"dl.example.com",` + base + `,"network":"ws","method":"splithttp"}`,
			`{"address":"dl.example.com","port":443,"network":"xhttp","security":"none"}`},
		{`{"address":"dl.example.com",` + base + `,"network":"xhttp","method":null,"xhttpSettings":null,"splithttpSettings":{"path":"/s"}}`,
			`{"address":"dl.example.com","port":443,"network":"xhttp","security":"none","xhttpSettings":{"path":"/s"}}`},
		{`{"address":"dl.example.com",` + base + `,"network":"xhttp","xhttpSettings":{"path":"/x"},"splithttpSettings":{"path":"/s"}}`,
			`{"address":"dl.example.com","port":443,"network":"xhttp","security":"none","xhttpSettings":{"path":"/x"}}`},
		{`{"address":"dl.example.com.",` + base + `,"network":"xhttp"}`,
			`{"address":"dl.example.com.","port":443,"network":"xhttp","security":"none"}`},
		{`{"address":"загрузка.пример.рф",` + base + `,"network":"xhttp"}`,
			`{"address":"загрузка.пример.рф","port":443,"network":"xhttp","security":"none"}`},
	}
	var list []string
	for _, c := range cases {
		list = append(list, extraTLSLink(`{"xPaddingBytes":"100-1000","downloadSettings":`+c.dl+`}`))
	}
	b, log := buildExtra(t, list...)
	for i, c := range cases {
		want := `{"path":"/up","mode":"packet-up","extra":{"xPaddingBytes":"100-1000","downloadSettings":` + c.want + `}}`
		if got := xhttpOf(t, b, i); !reflect.DeepEqual(got, parseJSON(t, want)) {
			t.Errorf("downloadSettings %s:\n%v\nнужно %s", c.dl, got, want)
		}
	}
	// Запасное имя рядом с основным Xray не читает: оно отброшено и записано в журнал.
	if strings.Count(log, `"downloadSettings.splithttpSettings"`) != 1 {
		t.Errorf("в журнале нет splithttpSettings: %s", log)
	}

	// Не годятся по-прежнему: method главнее network, и это не XHTTP; method не строка; адрес
	// с пробелом, со знаком направления текста, из переменной окружения, IP с точкой в конце.
	for _, d := range []string{
		`{"address":"dl.example.com",` + base + `,"network":"xhttp","method":"ws"}`,
		`{"address":"dl.example.com",` + base + `,"network":"xhttp","method":5}`,
		`{"address":"dl.example.com",` + base + `,"splithttpSettings":{"path":"/s"}}`,
		`{"address":"dl example.com",` + base + `,"network":"xhttp"}`,
		`{"address":"dl\u202e.example.com",` + base + `,"network":"xhttp"}`,
		`{"address":"env:USERNAME",` + base + `,"network":"xhttp"}`,
		`{"address":".example.com",` + base + `,"network":"xhttp"}`,
		`{"address":"203.0.113.7.",` + base + `,"network":"xhttp"}`,
		`{"address":"dl.example.com..",` + base + `,"network":"xhttp"}`,
	} {
		bad, log := buildExtra(t, extraTLSLink(`{"xPaddingBytes":"100-1000","downloadSettings":`+d+`}`))
		want := `{"path":"/up","mode":"packet-up","extra":{"xPaddingBytes":"100-1000"}}`
		if got := xhttpOf(t, bad, 0); !reflect.DeepEqual(got, parseJSON(t, want)) {
			t.Errorf("downloadSettings %s: xhttpSettings %v, нужно %s", d, got, want)
		}
		if !strings.Contains(log, `"downloadSettings"`) {
			t.Errorf("downloadSettings %s: в журнале нет: %s", d, log)
		}
	}
	xrayAccepts(t, b) // в конце: без xray.exe проверка пропускается вместе с остатком теста
}

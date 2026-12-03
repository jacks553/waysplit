package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"testing"

	"waysplit/host/internal/links"
	"waysplit/host/internal/nm"
)

// longLinks — n ссылок XHTTP на хосты <host><номер>.example.com, у каждой в extra заголовок
// из pad символов (данные вымышленные).
func longLinks(host string, n, pad int) string {
	extra := url.QueryEscape(`{"headers":{"X-Pad":"` + strings.Repeat("a", pad) + `"}}`)
	var b strings.Builder
	for i := 0; i < n; i++ {
		fmt.Fprintf(&b, "vless://%s@%s%d.example.com:443?security=tls&sni=%s%d.example.com&type=xhttp&path=%%2Fx&mode=packet-up&extra=%s#S%d\n",
			limitsUUID, host, i, host, i, extra, i)
	}
	return b.String()
}

// replySize — размер ответа компаньона с этим результатом (как его соберёт nm.Serve).
func replySize(t *testing.T, result any) int {
	t.Helper()
	data, err := json.Marshal(map[string]any{"id": 1, "ok": true, "result": result})
	if err != nil {
		t.Fatal(err)
	}
	return len(data)
}

// 199 серверов XHTTP с большим extra, около 6 КБ на ссылку: вместе больше 1 МБ. Раньше nm.Serve
// заменял такой ответ ошибкой RESULT_TOO_BIG, и человек не получал ни одного сервера. Теперь
// серверы идут, пока ответ помещается, а за остальные — одна запись с их числом.
func TestDescribeReplySize(t *testing.T) {
	res := describe(links.ParseText(longLinks("h", links.MaxServers, 6000)))
	if n := replySize(t, res); n >= nm.MaxOut {
		t.Fatalf("ответ %d байт, предел %d", n, nm.MaxOut)
	}
	if len(res.Servers) == 0 || len(res.Servers) == links.MaxServers {
		t.Fatalf("серверов %d: ожидались первые, сколько поместится", len(res.Servers))
	}
	if res.Servers[0].Name != "S0" {
		t.Errorf("первый сервер %q, ожидался S0", res.Servers[0].Name)
	}
	if n := phraseCount(res.Errors, "servers_no_room"); n != 1 {
		t.Fatalf("записей о том, что не поместилось, %d: %+v", n, res.Errors)
	}
	last := res.Errors[len(res.Errors)-1]
	if more := links.MaxServers - len(res.Servers); last.Msg != "servers_no_room" || last.Count != more || last.Params["more"] != more {
		t.Errorf("запись %+v, ожидалось %d не вошедших", last, more)
	}
	if n := countSkipped(res.Errors); n != links.MaxServers-len(res.Servers) {
		t.Errorf("пропущенных по count %d", n)
	}

	// То же в ответе fetch_subscription.
	sub := &subscriptionResult{parseResult: res, Title: "Тестовый VPN", Announce: strings.Repeat("я", 500)}
	if n := replySize(t, sub); n >= nm.MaxOut {
		t.Errorf("ответ fetch_subscription %d байт", n)
	}

	// Обычные ссылки помещаются все, без записи.
	if res := describe(links.ParseText(manyServers(links.MaxServers))); len(res.Servers) != links.MaxServers || phraseCount(res.Errors, "servers_no_room") != 0 {
		t.Errorf("199 обычных серверов: %d, записи %+v", len(res.Servers), res.Errors)
	}
}

// Ссылка длиннее 16 КБ не добавляется: отдельная запись с причиной, остальные серверы на месте.
func TestDescribeLinkTooLong(t *testing.T) {
	text := manyServers(1) + longLinks("big", 1, 20000) + longLinks("x", 2, 1000)
	res := describe(links.ParseText(text))
	if len(res.Servers) != 3 {
		t.Fatalf("серверов %d, ожидалось 3: %+v", len(res.Servers), res.Errors)
	}
	if len(res.Errors) != 1 || res.Errors[0].Msg != "link_too_long" || res.Errors[0].Line != 2 || res.Errors[0].Params["kb"] != 16 {
		t.Fatalf("записи %+v", res.Errors)
	}
	if e := res.Errors[0]; len(e.Text) > 400 || strings.Contains(e.Text, limitsUUID) || e.Reason == "" {
		t.Errorf("строка в записи: %q, причина %q", e.Text, e.Reason)
	}
}

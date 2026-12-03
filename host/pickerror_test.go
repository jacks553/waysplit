package main

import (
	"fmt"
	"strings"
	"testing"

	"waysplit/host/internal/hostlog"
	"waysplit/host/internal/links"
)

// Сервер, который не запустит ни одно ядро: причина со значением из ссылки (flow) идёт в окно
// фразой и без управляющих символов и знаков направления текста, как остальные пропущенные строки.
func TestDescribePickErrorClean(t *testing.T) {
	link := "vless://" + limitsUUID + "@h.example.com:443?security=tls&sni=h.example.com&flow=ab%E2%80%AE%0Acd#S"
	res := describe(links.ParseText(link))
	if len(res.Servers) != 0 || len(res.Errors) != 1 {
		t.Fatalf("серверов %d, записи %+v", len(res.Servers), res.Errors)
	}
	e := res.Errors[0]
	if e.Msg != "sb_flow" || e.Line != 1 {
		t.Errorf("запись %+v, ожидалась фраза sb_flow", e)
	}
	if all := e.Text + e.Reason + fmt.Sprint(e.Params); hostlog.HasControl(all) || !strings.Contains(e.Reason, "ab cd") {
		t.Errorf("в записи остались управляющие символы: %q", all)
	}
}

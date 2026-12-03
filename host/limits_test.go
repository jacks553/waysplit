package main

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"waysplit/host/internal/links"
	"waysplit/host/internal/nm"
)

// Данные вымышленные.
const limitsUUID = "d47d7dee-9073-46b1-a078-dc5be5c1524b"

func manyServers(n int) string {
	var b strings.Builder
	for i := 0; i < n; i++ {
		fmt.Fprintf(&b, "vless://%s@h%d.example.com:443?security=tls&sni=h%d.example.com#S%d\n", limitsUUID, i, i, i)
	}
	return b.String()
}

func phraseCount(errs []links.LineError, id string) int {
	n := 0
	for _, e := range errs {
		if e.Msg == id {
			n++
		}
	}
	return n
}

// Серверов больше, чем вмещает расширение (PORT_RANGE), — первые 199 и одна запись о том,
// что остальные не добавлены.
func TestDescribeServerLimit(t *testing.T) {
	text := manyServers(500)
	text += strings.SplitN(text, "\n", 2)[0] + "\n" // повтор первого: отсеивается до подсчёта
	res := describe(links.ParseText(text))
	if len(res.Servers) != links.MaxServers {
		t.Fatalf("серверов %d, ожидалось %d", len(res.Servers), links.MaxServers)
	}
	if res.Servers[0].Name != "S0" || res.Servers[links.MaxServers-1].Name != fmt.Sprintf("S%d", links.MaxServers-1) {
		t.Errorf("не первые по порядку: %q … %q", res.Servers[0].Name, res.Servers[links.MaxServers-1].Name)
	}
	if n := phraseCount(res.Errors, "too_many_servers"); n != 1 {
		t.Errorf("записей о пределе серверов %d: %+v", n, res.Errors)
	}
	// За записью стоят все серверы сверх предела: окно считает пропущенных по count.
	if last := res.Errors[len(res.Errors)-1]; last.Msg != "too_many_servers" || last.Count != 500-links.MaxServers {
		t.Errorf("запись о пределе серверов %+v, ожидался count %d", last, 500-links.MaxServers)
	}
	if n := phraseCount(res.Errors, "duplicate_line"); n != 1 {
		t.Errorf("повторов %d", n)
	}
	// Ровно 199 — без записи.
	if res := describe(links.ParseText(manyServers(links.MaxServers))); len(res.Servers) != links.MaxServers || phraseCount(res.Errors, "too_many_servers") != 0 {
		t.Errorf("199 серверов: %d, ошибки %+v", len(res.Servers), res.Errors)
	}
}

// 50 000 мусорных строк: пропущенных в ответе не больше 100 и одна итоговая запись, ответ
// меньше предела native messaging (иначе человек увидит RESULT_TOO_BIG).
func TestDescribeErrorLimit(t *testing.T) {
	var b strings.Builder
	for i := 0; i < 50000; i++ {
		fmt.Fprintf(&b, "мусорная строка номер %d, совсем не ссылка на сервер\n", i)
	}
	text := manyServers(500) + b.String()
	res := describe(links.ParseText(text))
	if len(res.Errors) > maxErrors+2 {
		t.Errorf("пропущенных в ответе %d", len(res.Errors))
	}
	if phraseCount(res.Errors, "skipped_more") != 1 || phraseCount(res.Errors, "too_many_servers") != 1 {
		t.Errorf("итоговые записи: %+v", res.Errors[len(res.Errors)-2:])
	}
	data, err := json.Marshal(map[string]any{"id": 1, "ok": true, "result": res})
	if err != nil || len(data) >= nm.MaxOut {
		t.Errorf("ответ %d байт, ошибка %v", len(data), err)
	}

	res = describe(links.ParseText(b.String()))
	if len(res.Errors) != maxErrors+1 {
		t.Errorf("только мусор: пропущенных в ответе %d", len(res.Errors))
	}
	last := res.Errors[len(res.Errors)-1]
	// Итоговая запись стоит за все остальные строки: 100 в списке и ещё 49 900 — всего 50 000.
	if last.Msg != "skipped_more" || last.Params["more"] != 50000-maxErrors || last.Count != 50000-maxErrors {
		t.Errorf("итоговая запись %+v", last)
	}
	if n := countSkipped(res.Errors); n != 50000 {
		t.Errorf("пропущенных по count %d, ожидалось 50000", n)
	}
}

// countSkipped — сколько строк пропущено по ответу: запись стоит за count строк, без count — за одну
// (так же считает окно расширения).
func countSkipped(errs []links.LineError) int {
	n := 0
	for _, e := range errs {
		n += max(e.Count, 1)
	}
	return n
}

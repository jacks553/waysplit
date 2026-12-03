package links

import (
	"fmt"
	"strings"
	"testing"

	"waysplit/host/internal/hostlog"
)

// Текст на 50 001 сервер заполняет потолок секретов серверов. Раньше сверх потолка новые секреты
// не запоминались: адрес следующей подписки и пароль нового сервера оставались в журнале как есть.
// Теперь адреса подписок запоминаются всегда, а секреты серверов вытесняют самые старые.
func TestSecretsAfterHugeText(t *testing.T) {
	const n = 50001
	var b strings.Builder
	for i := 0; i < n; i++ {
		fmt.Fprintf(&b, "hysteria2://pass-%06d-secret@h%d.example.com:443#S%d\n", i, i, i)
	}
	if res := ParseText(b.String()); len(res.Servers) != n {
		t.Fatalf("серверов %d, ожидалось %d (ошибок %d)", len(res.Servers), n, len(res.Errors))
	}

	sub := "https://sub.example.com/api/sub/NEWSUBTOKEN-abcdef"
	res := ParseText(sub + "\nhysteria2://NEWPASS-abcdef@new.example.com:443#New\n")
	if len(res.Subscriptions) != 1 || len(res.Servers) != 1 {
		t.Fatalf("подписок %d, серверов %d", len(res.Subscriptions), len(res.Servers))
	}
	got := hostlog.Mask("подписка " + sub + ", пароль NEWPASS-abcdef, прежний pass-050000-secret")
	for _, leak := range []string{"NEWSUBTOKEN", "NEWPASS", "pass-050000"} {
		if strings.Contains(got, leak) {
			t.Errorf("в тексте остался %s: %s", leak, got)
		}
	}
}

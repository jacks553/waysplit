package links

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"waysplit/host/internal/hostlog"
)

// Большая подписка, где у каждой ссылки есть незнакомый параметр: каждая ссылка запоминает
// свой uuid (а раньше и писала строку в журнал). Раньше каждая строка журнала проходила по всем
// запомненным секретам, и 20 000 ссылок разбирались 16 секунд.
func TestParseManyLinksWithUnknownParamIsFast(t *testing.T) {
	dir := t.TempDir()
	hostlog.Close()
	if err := hostlog.Open(dir); err != nil {
		t.Fatal(err)
	}
	defer hostlog.Close()

	const n = 20000
	var b strings.Builder
	for i := 0; i < n; i++ {
		fmt.Fprintf(&b, "vless://%08x-1111-4222-8333-444444444444@h%d.example.com:443?security=tls&sni=a.example.com&type=ws&path=%%2Fws&zzz=1#Srv%%20%d\n", i, i, i)
	}
	start := time.Now()
	res := ParseText(b.String())
	took := time.Since(start)
	if len(res.Servers) != n {
		t.Fatalf("серверов %d, ожидалось %d (ошибок %d)", len(res.Servers), n, len(res.Errors))
	}
	t.Logf("%d ссылок: %v", n, took)
	if took > 1500*time.Millisecond {
		t.Errorf("%d ссылок разбирались %v, ожидалось меньше 1,5 с", n, took)
	}
	hostlog.Close()
	for _, name := range []string{"host.log", "host.log.old"} {
		data, _ := os.ReadFile(filepath.Join(dir, name))
		if strings.Contains(string(data), "-1111-4222-8333-444444444444") {
			t.Errorf("в %s остался uuid", name)
		}
	}
}

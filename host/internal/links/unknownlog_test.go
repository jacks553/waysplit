package links

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"waysplit/host/internal/hostlog"
)

// Неизвестные параметры ссылок — одна сводная строка журнала на разбор: имена и в скольких
// ссылках, без значений. Раньше строка шла на каждую ссылку, и 20 000 таких ссылок вытесняли
// из журнала всё прежнее (host.log переезжает в host.log.old после 1 МБ).
func TestUnknownParamsOneLogLine(t *testing.T) {
	dir := t.TempDir()
	hostlog.Close()
	if err := hostlog.Open(dir); err != nil {
		t.Fatal(err)
	}
	defer hostlog.Close()
	const n = 20000
	var b strings.Builder
	for i := 0; i < n; i++ {
		fmt.Fprintf(&b, "vless://11111111-1111-4222-8333-%012d@h%d.example.com:443?security=none&zzz=VALUE-%d&yyy=1", i, i, i)
		if i%2 == 0 {
			b.WriteString("&xxx=2")
		}
		b.WriteString("#S\n")
	}
	b.WriteString("vless://11111111-1111-4222-8333-444444444444@known.example.com:443?security=none#K\n")
	if res := ParseText(b.String()); len(res.Servers) != n+1 {
		t.Fatalf("серверов %d", len(res.Servers))
	}
	hostlog.Close()
	if _, err := os.Stat(filepath.Join(dir, "host.log.old")); err == nil {
		t.Error("журнал переполнился и переехал в host.log.old")
	}
	data, _ := os.ReadFile(filepath.Join(dir, "host.log"))
	log := string(data)
	if c := strings.Count(log, "неизвестные параметры"); c != 1 {
		t.Fatalf("строк о неизвестных параметрах %d, ожидалась одна:\n%.500s", c, log)
	}
	want := fmt.Sprintf("неизвестные параметры пропущены в %d ссылках: yyy (%d), zzz (%d), xxx (%d)", n, n, n, n/2)
	if !strings.Contains(log, want) {
		t.Errorf("в журнале нет %q:\n%s", want, log)
	}
	if strings.Contains(log, "VALUE-") {
		t.Errorf("в журнале значения параметров:\n%s", log)
	}
}

//go:build !release

package corebin

import (
	"os"
	"path/filepath"
	"testing"
)

// Отладочная сборка (без тега release): путь к ядру из переменной окружения — как раньше,
// так проверка в Chrome подкладывает свои ядра.
func TestFindEnvDebug(t *testing.T) {
	p := filepath.Join(t.TempDir(), "my-core.exe")
	if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("COREBIN_TEST_CORE", p)
	if got := Find("COREBIN_TEST_CORE", "no-such-core.exe"); got != p {
		t.Errorf("Find = %q, ожидался путь из переменной %q", got, p)
	}
}

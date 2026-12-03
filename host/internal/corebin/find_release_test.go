//go:build release

package corebin

import (
	"os"
	"path/filepath"
	"testing"
)

// Выпускная сборка (-tags release, tools/release): переменная окружения не подменяет ядро —
// только файл рядом с компаньоном. Запуск: go test -tags release ./internal/corebin (tools/ci.ps1).
func TestFindEnvRelease(t *testing.T) {
	p := filepath.Join(t.TempDir(), "my-core.exe")
	if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("COREBIN_TEST_CORE", p)
	if got := Find("COREBIN_TEST_CORE", "no-such-core.exe"); got != "" {
		t.Errorf("выпускная сборка взяла ядро из переменной: %q", got)
	}
}

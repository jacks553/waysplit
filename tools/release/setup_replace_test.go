package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Установщик компаньона ставит новую версию поверх работающей (VPN включён: компаньон и ядра
// запущены из папки программы). Работающий exe нельзя перезаписать, но можно переименовать:
// ReplaceFiles отодвигает старые файлы и кладёт новые, StopOurs потом завершает старые процессы,
// RemoveAside убирает отодвинутое. Раньше установщик сначала завершал процессы, а Chrome через
// секунду снова запускал старый компаньон из той же папки — и копирование падало на занятом файле.
// Тест запускает настоящие функции tools/companion/waysplit-setup.ps1 во временной папке:
// реестр и настоящая установка не трогаются.
func TestSetupReplacesRunningCompanion(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("только Windows")
	}
	ps, err := exec.LookPath("powershell.exe")
	if err != nil {
		t.Skip("нет powershell.exe")
	}
	script, err := filepath.Abs(filepath.Join("..", "companion", "waysplit-setup.ps1"))
	if err != nil {
		t.Fatal(err)
	}
	// Длинный путь, как у настоящей установки: Chrome запускает компаньон по пути из регистрации,
	// а он длинный. На GitHub временная папка задана коротким именем (C:\Users\RUNNER~1\...),
	// и процесс, запущенный по такому пути, Windows показывает с коротким путём.
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	app, src := filepath.Join(dir, "app"), filepath.Join(dir, "src")
	for _, d := range []string{app, src} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	// «Старый компаньон»: копия ping.exe под именем компаньона, запущенная из папки программы.
	ping, err := os.ReadFile(filepath.Join(os.Getenv("SystemRoot"), "System32", "PING.EXE"))
	if err != nil {
		t.Skip("нет PING.EXE")
	}
	files := []string{"waysplit-host.exe", "sing-box.exe", "CORES.txt"}
	for _, f := range files {
		if err := os.WriteFile(filepath.Join(app, f), ping, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(src, f), []byte("new "+f), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	old := exec.Command(filepath.Join(app, "waysplit-host.exe"), "-n", "120", "127.0.0.1")
	if err := old.Start(); err != nil {
		t.Fatal(err)
	}
	exited := make(chan error, 1)
	go func() { exited <- old.Wait() }()
	t.Cleanup(func() { _ = old.Process.Kill() }) // свой процесс, по PID
	time.Sleep(300 * time.Millisecond)

	// Перезаписать работающий exe нельзя — ради этого и нужен ReplaceFiles.
	if err := os.WriteFile(filepath.Join(app, "waysplit-host.exe"), []byte("x"), 0o755); err == nil {
		t.Fatal("работающий exe перезаписался — тест не проверяет то, что должен")
	}

	quote := func(s string) string { return "'" + strings.ReplaceAll(s, "'", "''") + "'" }
	cmd := exec.Command(ps, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
		"$env:WAYSPLIT_SETUP_FUNCS = '1'; . "+quote(script)+" -Lang en; "+
			"$App = "+quote(app)+"; $AppFiles = @('waysplit-host.exe', 'sing-box.exe', 'CORES.txt'); "+
			"ReplaceFiles "+quote(src)+"; StopOurs; RemoveAside; 'done'")
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	if err := cmd.Run(); err != nil || !strings.Contains(out.String(), "done") {
		t.Fatalf("установщик: %v\n%s", err, out.String())
	}
	select {
	case <-exited:
	case <-time.After(10 * time.Second):
		t.Fatal("старый компаньон не завершён")
	}
	for _, f := range files {
		data, err := os.ReadFile(filepath.Join(app, f))
		if err != nil || string(data) != "new "+f {
			t.Errorf("%s: %q, %v", f, data, err)
		}
	}
	left, _ := filepath.Glob(filepath.Join(app, "*.old-*"))
	if len(left) > 0 {
		t.Errorf("остались отодвинутые файлы: %v", left)
	}
}

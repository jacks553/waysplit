package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"waysplit/host/internal/nm"
)

// Компаньон пускает только свои расширения: ID из аргумента chrome-extension://ID/ сверяется со
// списком (тем же, что в allowed_origins). Чужой — запись в host.log и выход с ошибкой, сообщения
// не читаются и ответа нет.
func TestNativeMessagingForeignOrigin(t *testing.T) {
	data := t.TempDir()
	cmd := exec.Command(os.Args[0], "chrome-extension://"+strings.Repeat("a", 32)+"/", "--parent-window=0")
	cmd.Env = append(os.Environ(), "WAYSPLIT_TEST_NM=1", "LOCALAPPDATA="+data)
	stdin, _ := cmd.StdinPipe()
	var stdout bytes.Buffer
	cmd.Stdout = &stdout
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	nm.Write(stdin, []byte(`{"id":1,"cmd":"hello"}`))
	stdin.Close()
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		if err == nil {
			t.Error("чужое расширение: компаньон завершился без ошибки")
		}
	case <-time.After(10 * time.Second):
		cmd.Process.Kill()
		t.Fatal("компаньон не завершился")
	}
	if stdout.Len() != 0 {
		t.Errorf("чужому расширению ответили: %q", stdout.String())
	}
	log, _ := os.ReadFile(filepath.Join(data, "Waysplit", "host.log"))
	if !strings.Contains(string(log), "не в списке разрешённых") {
		t.Errorf("в host.log нет записи об отказе:\n%s", log)
	}
}

func TestAllowedOrigin(t *testing.T) {
	for origin, want := range map[string]bool{
		"chrome-extension://" + extensionID + "/":             true,
		"chrome-extension://" + storeExtensionID + "/":        true,
		"chrome-extension://" + extensionID:                   true,
		"chrome-extension://" + strings.Repeat("a", 32) + "/": false,
		"chrome-extension:///":                                false,
		"chrome-extension://" + extensionID + "x/":            false,
	} {
		if got := allowedOrigin(origin); got != want {
			t.Errorf("%s: %v, ожидалось %v", origin, got, want)
		}
	}
}

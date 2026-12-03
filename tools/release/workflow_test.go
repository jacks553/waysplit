package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// Действия в выпуске закреплены по полному хешу коммита (аудит 1.4.0, № 19): метку @v7 владелец
// действия может перевесить на другой коммит, а у выпуска есть право писать в репозиторий.
// Комментарий с версией — чтобы было видно, что обновлять.
func TestWorkflowActionsPinned(t *testing.T) {
	data, err := os.ReadFile(filepath.Join("..", "..", ".github", "workflows", "release.yml"))
	if err != nil {
		t.Fatal(err)
	}
	usesRe := regexp.MustCompile(`^\s*(?:-\s+)?uses:\s*(\S+)(.*)$`)
	pinnedRe := regexp.MustCompile(`^[\w.-]+/[\w.-]+@[0-9a-f]{40}$`)
	versionRe := regexp.MustCompile(`^\s*#\s*v\d+\.\d+\.\d+\s*$`)
	n := 0
	for i, line := range strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n") {
		m := usesRe.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		n++
		if !pinnedRe.MatchString(m[1]) {
			t.Errorf("release.yml:%d: %s не закреплено по хешу коммита", i+1, m[1])
		}
		if !versionRe.MatchString(m[2]) {
			t.Errorf("release.yml:%d: после %s нет комментария вида # v7.1.0", i+1, m[1])
		}
	}
	if n == 0 {
		t.Fatal("в release.yml не нашлось ни одного uses:")
	}
	// Go в выпуске тот же, что в host/go.mod: его проверяет TestGoVersionFloor.
	if !strings.Contains(string(data), "go-version-file: host/go.mod") {
		t.Error("release.yml: Go должен браться из host/go.mod")
	}
}

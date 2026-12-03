package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// TestPublicMessageCoAuthor — у коммитов публичного репозитория один автор: строка Co-Authored-By
// в сообщении (в любом регистре, из -message или в сообщении по умолчанию «Waysplit <версия>»)
// даёт ошибку до выгрузки. Коммит не создаётся, клон публичного репозитория не трогается
// (аудит перед 1.4.0, № 20: две такие строки уже попали в публичную историю).
func TestPublicMessageCoAuthor(t *testing.T) {
	// mySecrets читает идентификатор устройства из %LOCALAPPDATA%\Waysplit: тесту он не нужен.
	t.Setenv("LOCALAPPDATA", t.TempDir())
	git := func(dir string, args ...string) string {
		t.Helper()
		full := append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false"}, args...)
		b, err := exec.Command("git", full...).CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, b)
		}
		return strings.TrimSpace(string(b))
	}
	// project — проект из одного коммита с этой версией в manifest.json.
	project := func(version string) string {
		t.Helper()
		root := t.TempDir()
		for name, text := range map[string]string{
			".gitattributes":          "* text=auto eol=lf\n",
			"README.md":               "первая версия\n",
			"extension/manifest.json": `{"version": "` + version + `"}`,
		} {
			p := filepath.Join(root, filepath.FromSlash(name))
			os.MkdirAll(filepath.Dir(p), 0o755)
			if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		git(root, "init", "-q", "-b", "main")
		git(root, "add", "-A")
		git(root, "commit", "-q", "-m", "один")
		return root
	}
	const author = "tester <1+tester@users.noreply.github.com>"
	coAuthor := "Co-Authored-By: " + "Helper <helper@example.com>"

	// Первый коммит: соавтор в -message в разном регистре и с переводами строк Windows.
	root := project("1.0.0")
	for _, msg := range []string{
		"Waysplit 1.0.0\n\n" + coAuthor,
		"Waysplit 1.0.0\r\n\r\n" + strings.ToLower(coAuthor),
		strings.ToUpper(coAuthor),
	} {
		out := filepath.Join(t.TempDir(), "public")
		err := buildPublic(root, out, author, msg)
		if err == nil || !strings.Contains(err.Error(), "Co-Authored-By") {
			t.Errorf("%q: нужна ошибка про Co-Authored-By, а не %v", msg, err)
		}
		if _, err := os.Stat(out); err == nil {
			t.Errorf("%q: при ошибке в сообщении выгрузка всё равно записана в %s", msg, out)
		}
	}

	// Сообщение по умолчанию проверяется так же (версия из manifest.json попадает в него как есть).
	odd := project(`1.0.0\n` + coAuthor)
	out := filepath.Join(t.TempDir(), "public")
	if err := buildPublic(odd, out, author, ""); err == nil || !strings.Contains(err.Error(), "Co-Authored-By") {
		t.Errorf("сообщение по умолчанию с Co-Authored-By: нужна ошибка, а не %v", err)
	}

	// Коммит поверх истории публичного репозитория: с соавтором — ошибка, история та же; без него — коммит.
	out = filepath.Join(t.TempDir(), "public")
	if err := buildPublic(root, out, author, ""); err != nil {
		t.Fatal(err)
	}
	first := git(out, "rev-parse", "HEAD")
	if msg := git(out, "log", "-1", "--format=%B"); msg != "Waysplit 1.0.0" {
		t.Errorf("сообщение первого коммита: %q", msg)
	}
	os.WriteFile(filepath.Join(root, "README.md"), []byte("вторая версия\n"), 0o644)
	git(root, "commit", "-q", "-am", "два")
	if err := buildPublic(root, out, author, "Документация\n\n"+coAuthor); err == nil || !strings.Contains(err.Error(), "Co-Authored-By") {
		t.Errorf("коммит поверх истории с Co-Authored-By: нужна ошибка, а не %v", err)
	}
	if head := git(out, "rev-parse", "HEAD"); head != first {
		t.Errorf("появился коммит %s поверх %s", head, first)
	}
	if b, _ := os.ReadFile(filepath.Join(out, "README.md")); string(b) != "первая версия\n" {
		t.Errorf("клон публичного репозитория тронут при ошибке: README.md %q", b)
	}
	if err := buildPublic(root, out, author, "Документация: соавторов нет"); err != nil {
		t.Fatal(err)
	}
	if got := git(out, "log", "-1", "--format=%B"); got != "Документация: соавторов нет" {
		t.Errorf("последний коммит: %q", got)
	}
}

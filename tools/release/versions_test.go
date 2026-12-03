package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// Нижняя граница версий ядер и Go (аудит 1.4.0, № 18): в этих выпусках исправления, которых нет
// в прошлых. Граница не мешает обновляться дальше, но ловит случайный откат, например
// cores.json или go.mod из старой ветки при слиянии.
var minVersions = map[string]string{
	"sing-box":  "1.14.7",
	"Xray-core": "26.11.9",
	"go":        "1.27.4",
}

// versionLess — сравнение версий вида 1.14.7 и 26.11.9 по числам, а не по строкам.
func versionLess(t *testing.T, a, b string) bool {
	t.Helper()
	pa, pb := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < len(pa) || i < len(pb); i++ {
		var x, y int
		var err error
		if i < len(pa) {
			if x, err = strconv.Atoi(pa[i]); err != nil {
				t.Fatalf("версия %q: %v", a, err)
			}
		}
		if i < len(pb) {
			if y, err = strconv.Atoi(pb[i]); err != nil {
				t.Fatalf("версия %q: %v", b, err)
			}
		}
		if x != y {
			return x < y
		}
	}
	return false
}

func TestVersionLess(t *testing.T) {
	for _, c := range []struct {
		a, b string
		less bool
	}{
		{"1.14.4", "1.14.7", true},
		{"1.14.10", "1.14.7", false},
		{"26.10.31", "26.11.9", true},
		{"1.27.4", "1.27.4", false},
		{"1.27", "1.27.1", true},
	} {
		if got := versionLess(t, c.a, c.b); got != c.less {
			t.Errorf("versionLess(%q, %q) = %v", c.a, c.b, got)
		}
	}
}

// Ядра в tools/cores.json не старше нижней границы, и все поля, где записана версия, про одну
// и ту же версию: при обновлении легко поправить адрес и забыть имя архива исходников или папку
// внутри zip.
func TestCoresVersionFloor(t *testing.T) {
	cores, err := loadCores(filepath.Join("..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, c := range cores {
		seen[c.Name] = true
		floor, ok := minVersions[c.Name]
		if !ok {
			t.Errorf("%s: нет нижней границы версии в minVersions", c.Name)
		} else if versionLess(t, c.Version, floor) {
			t.Errorf("%s %s старше %s", c.Name, c.Version, floor)
		}
		if !strings.Contains(c.SourceName, c.Version) {
			t.Errorf("%s: sourceName %q не на версию %s", c.Name, c.SourceName, c.Version)
		}
		for _, f := range c.Files {
			// У sing-box файлы лежат в папке с версией в имени, у Xray — в корне архива.
			if dir, _, ok := strings.Cut(f.From, "/"); ok && !strings.Contains(dir, c.Version) {
				t.Errorf("%s: путь %q в архиве не на версию %s", c.Name, f.From, c.Version)
			}
		}
	}
	for _, name := range []string{"sing-box", "Xray-core"} {
		if !seen[name] {
			t.Errorf("в tools/cores.json нет %s", name)
		}
	}
}

// host и tools собираются одним Go (выпуск берёт версию из host/go.mod), и он не старше границы.
func TestGoVersionFloor(t *testing.T) {
	re := regexp.MustCompile(`(?m)^go (\d+(?:\.\d+)*)\s*$`)
	var got []string
	for _, mod := range []string{"host", "tools"} {
		data, err := os.ReadFile(filepath.Join("..", "..", mod, "go.mod"))
		if err != nil {
			t.Fatal(err)
		}
		m := re.FindSubmatch(data)
		if m == nil {
			t.Fatalf("%s/go.mod: нет строки go", mod)
		}
		v := string(m[1])
		got = append(got, v)
		if versionLess(t, v, minVersions["go"]) {
			t.Errorf("%s/go.mod: go %s старше %s", mod, v, minVersions["go"])
		}
	}
	if got[0] != got[1] {
		t.Errorf("go в host/go.mod %s, в tools/go.mod %s: должна быть одна версия", got[0], got[1])
	}
}

// Кадры окна (tools/shots-lib.js) показывают в настройках и диагностике версии ядер: те же, что
// идут в архиве компаньона.
func TestShotsCoreVersions(t *testing.T) {
	cores, err := loadCores(filepath.Join("..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join("..", "shots-lib.js"))
	if err != nil {
		t.Fatal(err)
	}
	field := map[string]string{"sing-box": "singboxVersion", "Xray-core": "xrayVersion"}
	for _, c := range cores {
		key, ok := field[c.Name]
		if !ok {
			continue
		}
		m := regexp.MustCompile(key + `: '([^']*)'`).FindSubmatch(data)
		if m == nil {
			t.Errorf("tools/shots-lib.js: нет %s", key)
		} else if string(m[1]) != c.Version {
			t.Errorf("tools/shots-lib.js: %s %q, в cores.json %s", key, m[1], c.Version)
		}
	}
}

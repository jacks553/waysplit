package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// Установщик и пути с [ ]. Для команд PowerShell путь в -Path или без имени параметра — шаблон:
// [ ] в нём выбирают символ. Путь из переменной (папка пользователя, папка с распакованным архивом)
// может содержать [ ], и тогда Test-Path говорит «нет», Remove-Item ничего не удаляет, а
// Set-Location уходит в другую папку (проверено в Windows PowerShell 5.1). Поэтому путь из
// переменной — только через -LiteralPath (аудит перед 1.4.0, раздел «Сомнения»).
//
// New-Item и Join-Path в списке нет: -LiteralPath у них нет, а их -Path как шаблон не читается.

// psPathCmdlets — команды с параметром -LiteralPath (есть в Windows PowerShell 5.1) и их псевдонимы.
var psPathCmdlets = []string{
	"Test-Path", "Remove-Item", "Copy-Item", "Move-Item", "Rename-Item", "Get-Item", "Get-ChildItem", "Clear-Item",
	"Invoke-Item", "Get-ItemProperty", "Set-ItemProperty", "Remove-ItemProperty", "New-ItemProperty",
	"Get-Content", "Set-Content", "Add-Content", "Clear-Content", "Out-File", "Get-FileHash", "Unblock-File",
	"Set-Location", "Push-Location", "Resolve-Path", "Convert-Path", "Split-Path", "Select-String",
	"Get-Acl", "Set-Acl", "Expand-Archive", "Compress-Archive", "Import-Csv", "Export-Csv",
	"cd", "chdir", "sl", "pushd", "dir", "ls", "gci", "gi", "rm", "del", "erase", "rd", "rmdir", "ri",
	"cp", "copy", "cpi", "mv", "move", "mi", "ren", "rni", "cat", "gc", "type", "sc", "ac", "rvpa",
}

// psValueParams — параметры этих команд со значением: следующее слово — их значение, а не путь.
var psValueParams = map[string]bool{
	"literalpath": true, "destination": true, "filter": true, "include": true, "exclude": true,
	"erroraction": true, "warningaction": true, "errorvariable": true, "outvariable": true,
	"algorithm": true, "encoding": true, "value": true, "itemtype": true, "name": true, "newname": true,
	"stream": true, "credential": true, "depth": true, "pathtype": true, "totalcount": true, "tail": true,
	"readcount": true, "delimiter": true, "propertytype": true,
}

var psCmdRe = regexp.MustCompile(`(?i)(?:^|[\s({|;=!,])(` + strings.Join(psPathCmdlets, "|") + `)(?:$|[\s)])`)

// psCode — строки кода скрипта: без комментариев, текст в кавычках заменён пустыми кавычками того
// же вида, а текст в двойных кавычках с переменной — на "$": такой текст — путь из переменной.
// Строки, которые продолжаются обратной кавычкой в конце, склеены.
func psCode(script string) []string {
	var out []string
	pending := ""
	inBlock := false // <# … #>
	for _, raw := range strings.Split(strings.ReplaceAll(script, "\r\n", "\n"), "\n") {
		line := []rune(raw)
		var b strings.Builder
		next := false // строка продолжается на следующей
		for i := 0; i < len(line); i++ {
			c := line[i]
			if inBlock {
				if c == '#' && i+1 < len(line) && line[i+1] == '>' {
					inBlock = false
					i++
				}
				continue
			}
			switch {
			case c == '<' && i+1 < len(line) && line[i+1] == '#':
				inBlock = true
				i++
			case c == '#':
				i = len(line)
			case c == '\'':
				j := i + 1
				for j < len(line) && line[j] != '\'' {
					j++
				}
				b.WriteString("''")
				i = j
			case c == '"':
				j, variable := i+1, false
				for j < len(line) && line[j] != '"' {
					if line[j] == '`' {
						j++
					} else if line[j] == '$' {
						variable = true
					}
					j++
				}
				if variable {
					b.WriteString(`"$"`)
				} else {
					b.WriteString(`""`)
				}
				i = j
			case c == '`' && i == len(line)-1:
				b.WriteString(" ")
				next = true
			default:
				b.WriteRune(c)
			}
		}
		pending += b.String()
		if !next {
			out = append(out, pending)
			pending = ""
		}
	}
	if pending != "" {
		out = append(out, pending)
	}
	return out
}

// psArgs — слова команды после её имени до конца команды: |, ;, } или ) без пары. Скобки и
// фигурные скобки внутри слова — часть слова: (Join-Path $a $b) — одно слово.
func psArgs(rest string) []string {
	var words []string
	var cur strings.Builder
	depth := 0
	flush := func() {
		if cur.Len() > 0 {
			words = append(words, cur.String())
			cur.Reset()
		}
	}
	for _, c := range rest {
		switch {
		case c == '(' || c == '{':
			depth++
		case (c == ')' || c == '}') && depth == 0, (c == '|' || c == ';') && depth == 0:
			flush()
			return words
		case c == ')' || c == '}':
			depth--
		case (c == ' ' || c == '\t') && depth == 0:
			flush()
			continue
		}
		cur.WriteRune(c)
	}
	flush()
	return words
}

// psPathProblems — команды с путём из переменной в -Path или без имени параметра. Путь из
// конвейера (Get-ChildItem -LiteralPath … | Remove-Item) — не ошибка: он передаётся как
// LiteralPath. checked — сколько команд проверено и какие встретились.
func psPathProblems(script string) (problems []string, checked map[string]int) {
	checked = map[string]int{}
	for _, line := range psCode(script) {
		for _, m := range psCmdRe.FindAllStringSubmatchIndex(line, -1) {
			name := line[m[2]:m[3]]
			checked[strings.ToLower(name)]++
			words := psArgs(line[m[3]:])
			for i := 0; i < len(words); i++ {
				w := words[i]
				if strings.HasPrefix(w, "-") && len(w) > 1 && !strings.HasPrefix(w, "-$") {
					param, _, inline := strings.Cut(strings.ToLower(w[1:]), ":")
					if param == "path" || param == "filepath" || param == "pspath" {
						problems = append(problems, name+" "+strings.Join(words, " ")+": путь через -"+param+", нужен -LiteralPath")
					}
					if psValueParams[param] && !inline {
						i++ // значение параметра
					}
					continue
				}
				if strings.Contains(w, "$") || strings.HasPrefix(w, "(") {
					problems = append(problems, name+" "+strings.Join(words, " ")+": "+w+" без имени параметра, нужен -LiteralPath (или -Destination)")
				}
			}
		}
	}
	return problems, checked
}

// Проверка самой проверки: ловит путь без имени и через -Path, не путает его с параметрами,
// путём из конвейера, комментариями и текстом в кавычках.
func TestPSPathProblems(t *testing.T) {
	bad := []string{
		`$hadId = Test-Path $idFile`,
		`if (Test-Path $exe) { & $exe uninstall | Out-Null }`,
		`Remove-Item $App -Recurse -Force -ErrorAction SilentlyContinue`,
		`Remove-Item -Recurse -Force $App`,
		`Set-Location $env:TEMP # выйти из папки`,
		`Copy-Item -LiteralPath (Join-Path $src $f) $to -Force`,
		`Get-ChildItem -Path $Data -Force | Where-Object { $_.Name -ne 'x' }`,
		`Get-Content -Path:$list`,
		`Test-Path "$dir\x.txt"`,
		`rm $App -Recurse`,
		"Remove-Item `\n  $App -Recurse",
		`$ok = @(Get-Item (Join-Path $a 'b'))`,
	}
	for _, s := range bad {
		if p, _ := psPathProblems(s); len(p) == 0 {
			t.Errorf("не нашлось: %s", s)
		}
	}
	good := []string{
		`$hadId = Test-Path -LiteralPath $idFile`,
		`if (-not (Test-Path -LiteralPath $list)) { Fail (T 'noSums' $again) }`,
		`Copy-Item -LiteralPath (Join-Path $src $f) -Destination $to -Force`,
		`Get-ChildItem -LiteralPath $Data -Force | Where-Object { $_.Name -ne 'device-id' } |`,
		`  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue`,
		`(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLower() -ne $sums[$f]`,
		`foreach ($line in (Get-Content -LiteralPath $list -Encoding UTF8)) {`,
		`New-Item -ItemType Directory -Force $App | Out-Null`,
		`# Test-Path $x — в комментарии`,
		`Say 'Remove-Item $App'`,
		`Write-Host "Copy-Item $a $b"`,
		`Set-Location -LiteralPath $env:TEMP`,
		`Test-Path 'C:\Windows'`,
		`$copyFail = $removed`,
	}
	for _, s := range good {
		if p, _ := psPathProblems(s); len(p) > 0 {
			t.Errorf("ложное срабатывание: %s\n  %v", s, p)
		}
	}
}

// В установщике каждая команда с путём из переменной — через -LiteralPath.
func TestSetupLiteralPaths(t *testing.T) {
	script, err := os.ReadFile(filepath.Join("..", "companion", "waysplit-setup.ps1"))
	if err != nil {
		t.Fatal(err)
	}
	problems, checked := psPathProblems(string(script))
	for _, p := range problems {
		t.Errorf("waysplit-setup.ps1: %s", p)
	}
	// Проверка видит команды скрипта: иначе она прошла бы и на пустом месте.
	total := 0
	for _, n := range checked {
		total += n
	}
	for _, name := range []string{"test-path", "remove-item", "copy-item", "get-childitem", "set-location"} {
		if checked[name] == 0 {
			t.Errorf("в waysplit-setup.ps1 не нашлось ни одной команды %s: проверка разбирает скрипт неверно (%v)", name, checked)
		}
	}
	if total < 20 {
		t.Errorf("проверено команд с путём: %d (%v), ждали не меньше 20", total, checked)
	}
	t.Logf("проверено команд с путём: %d %v", total, checked)
}

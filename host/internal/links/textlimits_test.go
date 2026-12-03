package links

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"waysplit/host/internal/msg"
)

// Сообщение провайдера (announce) показывается в окне: знаки направления текста переворачивали бы
// строку. Переводы строки при этом нужны и остаются.
func TestCleanAnnounceBidi(t *testing.T) {
	marks := []string{"‎", "‏", "؜", "‪", "‫", "‬", "‭", "‮", "⁦", "⁧", "⁨", "⁩"}
	in := "Срок" + strings.Join(marks, "") + " до 1 мая\nПродлите"
	got := CleanAnnounce(in)
	for _, m := range marks {
		if strings.Contains(got, m) {
			t.Fatalf("знак %U остался: %q", []rune(m)[0], got)
		}
	}
	if got != "Срок до 1 мая\nПродлите" {
		t.Fatalf("текст: %q", got)
	}
}

// Строки ошибок в ответе компаньона не длиннее предела: иначе сотня строк с огромным «портом» или
// «адресом» вывела бы ответ за 1 МБ, и расширение получило бы RESULT_TOO_BIG вместо причин.
func TestLineErrorFieldsLimited(t *testing.T) {
	huge := strings.Repeat("9", 10000)
	le := NewLineError(1, "vless://x@h:"+huge, msg.E("bad_port", "port", huge))
	if n := len([]rune(le.Reason)); n > maxErrorField+1 {
		t.Fatalf("причина %d знаков", n)
	}
	for k, v := range le.Params {
		if s, ok := v.(string); ok && len([]rune(s)) > maxErrorField+1 {
			t.Fatalf("вставка %s: %d знаков", k, len([]rune(s)))
		}
	}
	plain := NewLineError(2, "x", errors.New(huge))
	if n := len([]rune(plain.Reason)); n > maxErrorField+1 {
		t.Fatalf("причина без фразы %d знаков", n)
	}

	var text strings.Builder
	for i := 0; i < 100; i++ {
		text.WriteString("vless://d47d7dee-9a7c-4f2e-8a3b-2c1d0e9f8a7b@h" + strings.Repeat("a", 10) + ".example.com:" + huge + "?security=tls#S\n")
	}
	res := ParseText(text.String())
	data, err := json.Marshal(res)
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Errors) == 0 || len(data) > 200<<10 {
		t.Fatalf("ошибок %d, ответ %d байт", len(res.Errors), len(data))
	}
}

package links

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"waysplit/host/internal/msg"
)

// hasBad — в тексте есть управляющий символ или знак направления текста.
func hasBad(s string) bool { return strings.IndexFunc(s, badNameRune) >= 0 }

// Адрес сервера с управляющими символами или знаками направления текста — неверный адрес:
// такой адрес ушёл бы в окно и в журнал, а знаком направления можно развернуть строку.
func TestServerAddressControlChars(t *testing.T) {
	const tail = ":443?security=tls&sni=a.example.com#S"
	for _, host := range []string{"evil‮com.example", "a\x00b.example.com", "x⁦y.example.com", "a‏b.example.com", "a\x1bb.example.com", "a\u0085b.example.com"} {
		_, err := Parse("vless://11111111-1111-4222-8333-444444444444@" + host + tail)
		var me *msg.Error
		if err == nil || !errors.As(err, &me) || me.Text.ID != "bad_address" {
			t.Errorf("адрес %q: ошибка %v, ожидалась bad_address", host, err)
			continue
		}
		le := NewLineError(1, "строка", err)
		if hasBad(le.Text + le.Reason + fmt.Sprint(le.Params)) {
			t.Errorf("адрес %q: в записи остались управляющие символы: %+v", host, le)
		}
	}
	if _, err := Parse("vless://11111111-1111-4222-8333-444444444444@пример.рф" + tail); err != nil {
		t.Errorf("адрес не латиницей: %v", err)
	}
}

// Запись о пропущенной строке уходит в окно: строка, причина и значения вставок — без
// управляющих символов и знаков направления текста, откуда бы ни пришли.
func TestLineErrorClean(t *testing.T) {
	le := NewLineError(3, "мусор‮\nстрока", msg.E("bad_port", "port", "44‮3\n"))
	if le.Msg != "bad_port" {
		t.Fatalf("фраза %+v", le)
	}
	if hasBad(le.Text) || hasBad(le.Reason) || hasBad(fmt.Sprint(le.Params)) {
		t.Errorf("в записи остались управляющие символы: %+v", le)
	}
	if le.Text != "мусор строка" || le.Params["port"] != "443" {
		t.Errorf("запись %+v", le)
	}
	// Вложенная фраза тоже.
	le = NewLineError(1, "", msg.E("link_bad", "error", msg.New("bad_address", "host", "a‮b")))
	if hasBad(le.Reason) || hasBad(fmt.Sprint(le.Params)) {
		t.Errorf("во вложенной фразе остались управляющие символы: %+v", le)
	}
	// Ошибка без фразы — только причина.
	le = NewLineError(1, "", errors.New("сбой⁦\nстрока"))
	if hasBad(le.Reason) {
		t.Errorf("причина %q", le.Reason)
	}

	for _, line := range []string{
		"мусор‮строка\x1b[31m",
		"vless://11111111-1111-4222-8333-444444444444@h‮.example.com:443?x=1#S",
		"https://sub.example.com‮/sub",
	} {
		if p := Preview(line); hasBad(p) {
			t.Errorf("Preview(%q) = %q", line, p)
		}
	}
	res := ParseText("мусор‮строка\nvless://11111111-1111-4222-8333-444444444444@h⁧x.example.com:443#S\n")
	if len(res.Errors) != 2 {
		t.Fatalf("записи %+v", res.Errors)
	}
	for _, e := range res.Errors {
		if hasBad(e.Text + e.Reason + fmt.Sprint(e.Params)) {
			t.Errorf("в записи остались управляющие символы: %+v", e)
		}
	}
}

// Название подписки (Profile-Title) пишет провайдер, оно идёт в окно.
func TestSubscriptionTitleClean(t *testing.T) {
	title := "Мой‮VPN\nподдельная строка\x00"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Profile-Title", "base64:"+base64.StdEncoding.EncodeToString([]byte(title)))
		fmt.Fprint(w, "vless://11111111-1111-4222-8333-444444444444@h.example.com:443?security=tls&sni=h.example.com#S\n")
	}))
	defer srv.Close()
	sub, err := FetchWith(context.Background(), srv.URL+"/sub/token", "", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if sub.Title != "МойVPN поддельная строка" {
		t.Errorf("название %q", sub.Title)
	}
}

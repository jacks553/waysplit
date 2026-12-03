package hostlog

import (
	"fmt"
	"strings"
	"testing"
	"time"
)

// Вторая подписка того же провайдера после «Проверить подписку»: хост уже запомнен.
// Если заменить его раньше полного адреса, адрес второй подписки больше не совпадёт
// целиком и ключ из пути останется в тексте.
func TestMaskLongestSecretFirst(t *testing.T) {
	first := "http://127.0.0.1:8080/api/sub/FIRSTTOKEN-abcdef123456"
	second := "http://127.0.0.1:8080/api/sub/SECONDTOKEN-abcdef123456"
	for _, s := range []string{first, "127.0.0.1:8080", "127.0.0.1", "FIRSTTOKEN-abcdef123456", second} {
		AddSecret(s)
	}
	got := Mask(`Get "` + second + `": EOF`)
	if strings.Contains(got, "SECONDTOKEN") || strings.Contains(got, "127.0.0.1") {
		t.Errorf("в тексте остался адрес второй подписки: %s", got)
	}
	if got != `Get "***": EOF` {
		t.Errorf("Mask = %q, ожидалось %q", got, `Get "***": EOF`)
	}
}

// Большая подписка: десятки тысяч секретов, и каждая ссылка пишет строку в журнал. Раньше
// каждая строка проходила по всем секретам и запоминание сравнивало с каждым, время росло
// как квадрат числа ссылок.
func TestMaskManySecretsIsFast(t *testing.T) {
	const n = 40000
	start := time.Now()
	for i := 0; i < n; i++ {
		AddSecret(fmt.Sprintf("pass-%06d-secret", i))
	}
	for i := 0; i < n; i += 2 {
		line := Mask(fmt.Sprintf("сервер %d: пароль pass-%06d-secret, адрес h%d.example.com:443", i, i, i))
		if strings.Contains(line, "pass-") {
			t.Fatalf("пароль остался: %s", line)
		}
	}
	limit := time.Second
	if raceDetector { // с -race код медленнее в 5–20 раз: проверяем только, что нет квадратичного роста
		limit = 20 * time.Second
	}
	if took := time.Since(start); took > limit {
		t.Errorf("%d секретов и %d строк: %v, ожидалось меньше %v", n, n/2, took, limit)
	}
}

// withEmptySecrets — тест со своим пустым списком секретов; общий вернётся после теста.
func withEmptySecrets(t *testing.T) {
	secMu.Lock()
	oldSecrets, oldHeads, oldUse, oldOrder, oldCount := secrets, heads, headUse, serverOrder, serverCount
	secrets, heads, headUse, serverOrder, serverCount = map[string]bool{}, map[string][]int{}, map[headKey]int{}, nil, 0
	secMu.Unlock()
	t.Cleanup(func() {
		secMu.Lock()
		secrets, heads, headUse, serverOrder, serverCount = oldSecrets, oldHeads, oldUse, oldOrder, oldCount
		secMu.Unlock()
	})
}

// Повтор не запоминается второй раз. Сверх потолка секрет сервера вытесняет самый старый секрет
// сервера, а адреса подписок остаются все, сколько бы их ни было, и в потолок не входят.
func TestAddSecretLimit(t *testing.T) {
	withEmptySecrets(t)
	first := "https://sub.example.com/api/sub/FIRSTTOKEN-abcdef123456"
	for range 3 {
		AddSecret(first)
	}
	if len(secrets) != 1 {
		t.Fatalf("секретов %d после трёх одинаковых, ожидался 1", len(secrets))
	}
	// Пароль сервера, который потом оказался и частью адреса подписки, — навсегда.
	AddServerSecret("shared-0000001")
	AddSecret("shared-0000001")
	for i := range maxServerSecrets + 10 {
		AddServerSecret(fmt.Sprintf("secret-%06d", i))
		AddServerSecret(fmt.Sprintf("secret-%06d", i)) // повтор не двигает очередь
	}
	if serverCount != maxServerSecrets || len(secrets) != maxServerSecrets+2 {
		t.Errorf("секретов серверов %d, всего %d, потолок %d", serverCount, len(secrets), maxServerSecrets)
	}
	last := fmt.Sprintf("secret-%06d", maxServerSecrets+9)
	if got := Mask("адрес " + first + ", shared-0000001, secret-000010 и " + last); got != "адрес ***, ***, *** и ***" {
		t.Errorf("Mask = %q", got)
	}
	// Вытеснены самые старые: secret-000000 … secret-000009.
	if got := Mask("secret-000000 secret-000009"); got != "secret-000000 secret-000009" {
		t.Errorf("старые секреты не вытеснены: %q", got)
	}
	for i := range 20 {
		AddSecret(fmt.Sprintf("https://sub%d.example.com/sub/TOKEN-%06d", i, i))
	}
	if serverCount != maxServerSecrets || !strings.Contains(Mask("secret-000010"), "***") {
		t.Errorf("адреса подписок вытеснили секреты серверов: секретов серверов %d", serverCount)
	}
	if got := Mask("https://sub19.example.com/sub/TOKEN-000019"); got != "***" {
		t.Errorf("Mask = %q", got)
	}
	// В heads остаются только длины живых секретов: вытесненные Mask больше не проверяет.
	for h, sizes := range heads {
		for _, n := range sizes {
			if headUse[headKey{h, n}] == 0 {
				t.Fatalf("в heads длина %d у %q без секретов", n, h)
			}
		}
	}
}

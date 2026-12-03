package subinfo

import (
	"context"
	"testing"

	"waysplit/host/internal/links"
)

// withGet — запросы проверки идут в f вместо сети; прежний links.Get вернётся после теста.
func withGet(t *testing.T, f func(context.Context, links.Request) (*links.Response, error)) {
	old := get
	get = f
	t.Cleanup(func() { get = old })
}

// Сервер подписки перенаправил на этот компьютер или в локальную сеть: это ответ, а не сбой
// сети. Способ помечен, причина — в отчёте.
func TestRunRedirectLocal(t *testing.T) {
	withGet(t, func(context.Context, links.Request) (*links.Response, error) {
		return &links.Response{Redirects: 1}, links.ErrRedirectLocal
	})
	results := Run(context.Background(), "https://sub.example.com/sub/TOKEN-123456", Options{Clients: Clients[:2]})
	for _, r := range results {
		if !r.RedirectLocal || r.Status != 0 || r.Error != links.ErrRedirectLocal.Error() {
			t.Errorf("способ %s: %+v", r.Client, r)
		}
	}
}

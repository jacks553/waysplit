package main

import (
	"testing"

	"waysplit/host/internal/links"
	"waysplit/host/internal/subinfo"
)

// Перенаправление на локальный адрес — отказ, а не сбой сети: проверку подписки через VPN
// не повторяем (как и скачивание подписки), причина остаётся в отчёте.
func TestNoAnswerRedirectLocal(t *testing.T) {
	timeout := subinfo.Result{Client: "v2rayN", Error: "сервер подписки не ответил вовремя"}
	local := subinfo.Result{Client: "Happ", Error: links.ErrRedirectLocal.Error(), RedirectLocal: true}
	if !noAnswer([]subinfo.Result{timeout, timeout}) {
		t.Error("ни одного ответа: нужно повторить через VPN")
	}
	if noAnswer([]subinfo.Result{timeout, local}) || noAnswer([]subinfo.Result{local}) {
		t.Error("перенаправление на локальный адрес: через VPN повторять не нужно")
	}
}

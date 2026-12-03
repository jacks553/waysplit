package main

import (
	"reflect"
	"strings"
	"testing"
)

// ping: повторы id убираются (порядок первых сохраняется), иначе один запрос с тысячей
// одинаковых id мерил бы один сервер тысячу раз.
func TestUniqueIDs(t *testing.T) {
	if got := uniqueIDs([]string{"s_1", "s_2", "s_1", "s_3", "s_2"}); !reflect.DeepEqual(got, []string{"s_1", "s_2", "s_3"}) {
		t.Errorf("uniqueIDs = %v", got)
	}
	if got := uniqueIDs(strings.Split(strings.Repeat("s_1,", 10000)+"s_1", ",")); len(got) != 1 {
		t.Errorf("10 001 одинаковых: %d", len(got))
	}
	if got := uniqueIDs(nil); len(got) != 0 {
		t.Errorf("пусто: %v", got)
	}
}

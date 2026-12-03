//go:build !release

package corebin

// envOverride — путь к ядру можно задать переменной окружения (WAYSPLIT_SINGBOX, WAYSPLIT_XRAY):
// так отладочная сборка и проверка в Chrome подкладывают свои ядра. В выпуске — нет (env_release.go).
const envOverride = true

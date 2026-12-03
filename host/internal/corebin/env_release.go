//go:build release

package corebin

// envOverride — в выпускной сборке (tools/release собирает с -tags release) переменные
// окружения ядро не подменяют: компаньон запускает только ядра рядом с собой.
const envOverride = false

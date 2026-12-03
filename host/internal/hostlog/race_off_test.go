//go:build !race

package hostlog

// raceDetector — тесты собраны с -race: код в разы медленнее, пороги скорости шире.
const raceDetector = false

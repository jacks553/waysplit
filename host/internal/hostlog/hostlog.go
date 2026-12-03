// Package hostlog — журнал компаньона (%LOCALAPPDATA%\Waysplit\host.log) и маскировка секретов.
//
// В stdout пакет ничего не пишет: в режиме native messaging там только сообщения для Chrome.
package hostlog

import (
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

// maxSize — после стольких байт журнал переезжает в host.log.old и начинается заново.
const maxSize = 1 << 20

var (
	mu      sync.Mutex
	out     *os.File
	outPath string
	written int64

	secMu sync.RWMutex
	// secrets — запомненные секреты (повтор не добавляется): true — навсегда (адрес подписки
	// и его части, AddSecret), false — секрет сервера (AddServerSecret), его вытесняют новые.
	// heads — первые headLen байт секрета → длины секретов с таким началом: по ним Mask находит
	// в тексте только те секреты, что там есть, а не перебирает все (в большой подписке их
	// десятки тысяч). headUse — сколько секретов с таким началом и длиной: длина уходит из heads
	// вместе с последним из них.
	secrets = map[string]bool{}
	heads   = map[string][]int{}
	headUse = map[headKey]int{}
	// serverOrder — секреты серверов в порядке запоминания, самый старый первым. Секрет, который
	// потом запомнили навсегда, остаётся здесь, но вытеснять его нельзя. serverCount — сколько
	// в secrets секретов серверов.
	serverOrder []string
	serverCount int
)

type headKey struct {
	head string
	size int
}

// headLen — по стольким первым байтам ищутся секреты. Короче 4 символов секретов нет,
// а символ — хотя бы байт.
const headLen = 4

// maxServerSecrets — больше стольких секретов серверов не держим, чтобы память компаньона не
// росла без конца. 199 серверов по 2–3 секрета — несколько сотен, большая подписка на тысячи
// серверов — несколько тысяч: потолок с большим запасом. Сверх него новый секрет вытесняет
// самый старый: старый скорее всего из прежнего разбора, а новый сейчас пойдёт в журнал. uuid
// и ссылки серверов маска узнаёт и без списка. Адреса подписок и их части (AddSecret) в потолок
// не входят и не вытесняются: их единицы, а без них ключ подписки попал бы в журнал.
const maxServerSecrets = 50000

// Open открывает журнал host.log в папке dir. Без журнала компаньон тоже работает,
// поэтому ошибку можно только показать.
func Open(dir string) error {
	mu.Lock()
	defer mu.Unlock()
	if out != nil {
		return nil
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	outPath = filepath.Join(dir, "host.log")
	if fi, err := os.Stat(outPath); err == nil && fi.Size() > maxSize {
		os.Rename(outPath, outPath+".old")
	}
	f, err := os.OpenFile(outPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	if fi, err := f.Stat(); err == nil {
		written = fi.Size()
	}
	out = f
	return nil
}

// Close закрывает журнал.
func Close() {
	mu.Lock()
	defer mu.Unlock()
	if out != nil {
		out.Close()
		out = nil
	}
}

// Printf пишет запись в журнал, предварительно спрятав секреты. Запись — одна строка
// с датой и временем в начале: перевод строки в данных (ключ параметра ссылки, текст
// ошибки, вывод ядра) начал бы поддельную запись, поэтому он становится пробелом,
// как и в имени сервера (lineRune). Стек при сбое тоже пишется одной строкой.
func Printf(format string, args ...any) {
	text := strings.Map(lineRune, Mask(fmt.Sprintf(format, args...)))
	line := time.Now().Format("2006-01-02 15:04:05") + " " + text + "\n"
	mu.Lock()
	defer mu.Unlock()
	if out == nil {
		return
	}
	if written+int64(len(line)) > maxSize {
		out.Close()
		os.Rename(outPath, outPath+".old")
		f, err := os.OpenFile(outPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o644)
		if err != nil {
			out = nil
			return
		}
		out, written = f, 0
	}
	n, _ := out.WriteString(line)
	written += int64(n)
}

// AddSecret запоминает навсегда строку, которую нельзя показывать в журнале и отчётах: адрес
// подписки и его части (хост, токен из пути и параметров). Слишком короткие строки не
// запоминаются: они замаскировали бы лишнее.
func AddSecret(s string) { addSecret(s, true) }

// AddServerSecret запоминает секрет сервера (пароль, uuid, ключ). Их бывают десятки тысяч, поэтому
// держим не больше maxServerSecrets: сверх потолка новый вытесняет самый старый.
func AddServerSecret(s string) { addSecret(s, false) }

func addSecret(s string, keep bool) {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) < 4 {
		return
	}
	secMu.Lock()
	defer secMu.Unlock()
	if kept, ok := secrets[s]; ok {
		if keep && !kept {
			secrets[s] = true
			serverCount--
		}
		return
	}
	if !keep {
		for serverCount >= maxServerSecrets && len(serverOrder) > 0 {
			old := serverOrder[0]
			serverOrder[0] = ""
			serverOrder = serverOrder[1:]
			if kept, ok := secrets[old]; ok && !kept {
				forgetSecret(old)
				serverCount--
			}
		}
		serverOrder = append(serverOrder, s)
		serverCount++
	}
	secrets[s] = keep
	k := headKey{s[:headLen], len(s)}
	if headUse[k] == 0 {
		heads[k.head] = append(heads[k.head], k.size)
	}
	headUse[k]++
}

// forgetSecret убирает секрет из secrets и heads (под secMu).
func forgetSecret(s string) {
	delete(secrets, s)
	k := headKey{s[:headLen], len(s)}
	if headUse[k]--; headUse[k] > 0 {
		return
	}
	delete(headUse, k)
	heads[k.head] = slices.DeleteFunc(heads[k.head], func(n int) bool { return n == k.size })
	if len(heads[k.head]) == 0 {
		delete(heads, k.head)
	}
}

var (
	linkRe = regexp.MustCompile(`(?i)\b(vless|vmess|trojan|ss|hysteria2|hy2|hysteria|tuic|happ)://[^\s"'<>]+`)
	uuidRe = regexp.MustCompile(`(?i)\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b`)
	// happKindRe — вид ссылки Happ (crypt, crypt4, add…): его показываем, остальное — нет.
	happKindRe = regexp.MustCompile(`^[A-Za-z0-9]{1,12}$`)
)

// Mask прячет секреты: запомненные через AddSecret, ссылки серверов и всё, что похоже на uuid.
func Mask(s string) string {
	s = linkRe.ReplaceAllStringFunc(s, MaskLink)
	s = maskSecrets(s)
	return uuidRe.ReplaceAllStringFunc(s, func(u string) string { return u[:4] + "…" })
}

// maskSecrets заменяет запомненные секреты на «***», начиная с самых длинных. Иначе у второй
// подписки того же провайдера сначала заменился бы её хост (его запомнила проверка первой
// подписки), полный адрес больше не совпал бы и ключ из пути остался бы в тексте.
func maskSecrets(s string) string {
	var found []string
	secMu.RLock()
	if len(heads) > 0 {
		for i := 0; i+headLen <= len(s); i++ {
			for _, n := range heads[s[i:i+headLen]] {
				if i+n > len(s) {
					continue
				}
				if x := s[i : i+n]; !slices.Contains(found, x) {
					if _, ok := secrets[x]; ok {
						found = append(found, x)
					}
				}
			}
		}
	}
	secMu.RUnlock()
	slices.SortFunc(found, func(a, b string) int { return len(b) - len(a) })
	for _, x := range found {
		s = strings.ReplaceAll(s, x, "***")
	}
	return s
}

// MaskLink показывает ссылку сервера без секретов: протокол, адрес и имя остаются,
// uuid сокращается до первых 4 символов, пароль и параметры (?…) скрываются.
//
//	vless://d47d7dee-…@vpn.example.com:443?pbk=…#Имя → vless://d47d…@vpn.example.com:443?…#Имя
//
// Ссылки приложения Happ — только вид: happ://crypt4/<шифровка> → happ://crypt4/…,
// happ://add/<адрес подписки> → happ://add/… (после вида — только секреты).
func MaskLink(link string) string {
	i := strings.Index(link, "://")
	if i < 0 {
		return "***"
	}
	scheme, rest := link[:i], link[i+3:]
	if strings.EqualFold(scheme, "happ") {
		kind := rest
		if j := strings.IndexAny(kind, "/?#"); j >= 0 {
			kind = kind[:j]
		}
		if !happKindRe.MatchString(kind) {
			return scheme + "://…"
		}
		return scheme + "://" + kind + "/…"
	}
	name := ""
	if j := strings.IndexByte(rest, '#'); j >= 0 {
		name, rest = rest[j+1:], rest[:j]
		if d, err := url.PathUnescape(name); err == nil {
			name = d
		}
		if name = CleanName(name); name != "" {
			name = "#" + name
		}
	}
	query := ""
	if j := strings.IndexByte(rest, '?'); j >= 0 {
		query, rest = "?…", rest[:j]
	}
	at := strings.LastIndexByte(rest, '@')
	if at < 0 {
		// Нет «uuid@адрес» — значит, всё внутри одним куском (vmess://, ss:// в base64),
		// вместе с секретами. Показываем только протокол и имя.
		return scheme + "://…" + name
	}
	user := rest[:at]
	if strings.EqualFold(scheme, "vless") && len(user) >= 8 {
		user = user[:4] + "…"
	} else {
		user = "***"
	}
	return scheme + "://" + user + "@" + rest[at+1:] + query + name
}

// CleanName — имя сервера (его пишет провайдер) без управляющих символов (C0, DEL, C1)
// и знаков направления текста. Перевод строки в имени начал бы в журнале новую строку,
// так подделывают записи; знаками направления разворачивают текст в окне.
func CleanName(s string) string {
	return strings.TrimSpace(strings.Map(lineRune, s))
}

// HasControl — в строке есть управляющие символы (C0, DEL, C1) или знаки направления текста:
// то, что убирает или заменяет CleanName.
func HasControl(s string) bool {
	return strings.ContainsFunc(s, func(r rune) bool { return lineRune(r) != r })
}

// lineRune — символ текста, который должен остаться одной строкой (имя сервера, запись
// журнала): переводы строки и табуляция становятся пробелом, остальные управляющие символы
// и знаки направления текста убираются.
func lineRune(r rune) rune {
	switch {
	// Переводы строки: \t \n \v \f \r, NEL, разделители строк и абзацев U+2028, U+2029.
	case r >= 0x09 && r <= 0x0d, r == 0x85, r == 0x2028, r == 0x2029:
		return ' '
	// Остальные управляющие и знаки направления: ALM, LRM, RLM, U+202A–U+202E, U+2066–U+2069.
	case unicode.IsControl(r), r == 0x061c, r == 0x200e, r == 0x200f,
		r >= 0x202a && r <= 0x202e, r >= 0x2066 && r <= 0x2069:
		return -1
	}
	return r
}

// MaskURL показывает адрес подписки без секретной части: https://sub.example.com/…
// Остаются только схема и хост с портом: логин и пароль (user:pass@) и всё, что после
// хоста (путь, параметры, «;ключ»), — секреты.
func MaskURL(u string) string {
	i := strings.Index(u, "://")
	if i < 0 {
		return "***"
	}
	rest := u[i+3:]
	host, tail := rest, false
	if j := strings.IndexAny(host, "/\\"); j >= 0 {
		host, tail = host[:j], true
	}
	if j := strings.IndexAny(host, "?#"); j >= 0 {
		// «@» после «?» или «#», но до пути — это незакодированный пароль («user:pa#ss@хост»),
		// а не параметр: где кончается хост, не понять, и показать можно только схему.
		if strings.Contains(host[j:], "@") {
			return u[:i+3] + "***/…"
		}
		host, tail = host[:j], true
	}
	if j := strings.LastIndexByte(host, '@'); j >= 0 {
		host = host[j+1:]
	}
	if j := strings.IndexFunc(host, func(r rune) bool { return !hostRune(r) }); j >= 0 {
		host, tail = host[:j], true
	}
	// Порт не из цифр («user:pa» перед «/ss@хост») — значит, это логин и начало пароля.
	if !portOK(host) {
		return u[:i+3] + "***/…"
	}
	if tail {
		return u[:i+3] + host + "/…"
	}
	return u[:i+3] + host
}

// hostRune — символ, который бывает в имени хоста с портом (и в IPv6 в скобках).
func hostRune(r rune) bool {
	return unicode.IsLetter(r) || unicode.IsDigit(r) || strings.ContainsRune(".-_:[]", r)
}

// portOK — после хоста нет порта или порт из цифр. У IPv6 порт — после «]».
func portOK(host string) bool {
	if j := strings.LastIndexByte(host, ']'); j >= 0 {
		host = host[j+1:]
	}
	j := strings.LastIndexByte(host, ':')
	return j < 0 || strings.Trim(host[j+1:], "0123456789") == ""
}

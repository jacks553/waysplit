// Package links разбирает ссылки серверов (vless://, hysteria2:// и hy2://) и подписки.
//
// Разбор проверяет только саму ссылку. Поддерживает ли её конкретное ядро (sing-box),
// решает пакет singbox: так позже можно будет отдать часть серверов другому ядру.
// Новый протокол — это функция разбора в таблице parsers.
package links

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"waysplit/host/internal/hostlog"
	"waysplit/host/internal/msg"
)

// Server — разобранная ссылка сервера. Поля с json-тегами уходят в расширение,
// остальные нужны только для сборки конфига (расширение хранит саму ссылку).
type Server struct {
	Protocol  string   `json:"protocol"`  // "vless" | "hysteria2"
	Name      string   `json:"name"`      // из #фрагмента
	Address   string   `json:"address"`   // домен или IP (IPv6 без скобок)
	Port      int      `json:"port"`      // основной порт
	Transport string   `json:"transport"` // vless: tcp, ws, grpc, httpupgrade, http, xhttp…; hysteria2: udp
	Security  string   `json:"security"`  // none | tls | reality
	Link      string   `json:"link"`
	Warnings  []string `json:"warnings,omitempty"`

	// VLESS
	UUID       string `json:"-"`
	Flow       string `json:"-"`
	Encryption string `json:"-"`
	// Hysteria2
	Password     string      `json:"-"`
	Ports        []PortRange `json:"-"` // все порты и диапазоны, если их больше одного
	Obfs         string      `json:"-"`
	ObfsPassword string      `json:"-"`
	PinSHA256    string      `json:"-"`
	// TLS и Reality
	SNI         string   `json:"-"`
	ALPN        []string `json:"-"`
	Fingerprint string   `json:"-"` // fp
	Insecure    bool     `json:"-"`
	PublicKey   string   `json:"-"` // pbk
	ShortID     string   `json:"-"` // sid
	PQV         string   `json:"-"`
	SpiderX     string   `json:"-"` // spx (Reality)
	PinnedCert  string   `json:"-"` // pcs — SHA-256 сертификата (Xray: pinnedPeerCertSha256)
	VerifyName  string   `json:"-"` // vcn — имя для проверки сертификата (Xray: verifyPeerCertByName)
	// Транспорт
	HeaderType  string `json:"-"`
	Path        string `json:"-"`
	Host        string `json:"-"`
	ServiceName string `json:"-"`
	EarlyData   int    `json:"-"` // ?ed= из path у ws
	Mode        string `json:"-"` // xhttp: auto | packet-up | stream-up | stream-one
	Extra       string `json:"-"` // xhttp: JSON с дополнительными настройками (из ссылки, уже раскодирован)

	Ignored []string `json:"-"` // параметры, которые разбор не знает (ParseText пишет их в журнал)
	Line    int      `json:"-"` // номер строки в тексте, откуда взят сервер
}

// PortRange — порт или диапазон портов (From == To для одного порта).
type PortRange struct{ From, To int }

// HostPort — «адрес:порт», IPv6 в квадратных скобках.
func (s *Server) HostPort() string {
	if strings.Contains(s.Address, ":") {
		return "[" + s.Address + "]:" + strconv.Itoa(s.Port)
	}
	return s.Address + ":" + strconv.Itoa(s.Port)
}

// Key — по нему ищутся дубликаты и одинаковые серверы при обновлении подписки:
// протокол + адрес + порт + uuid/пароль.
func (s *Server) Key() string {
	secret := s.UUID
	if s.Protocol == "hysteria2" {
		secret = s.Password
	}
	return s.Protocol + "|" + strings.ToLower(s.Address) + "|" + strconv.Itoa(s.Port) + "|" + secret
}

// KeyHash — Key без секретов (16 hex-символов SHA-256): его хранит расширение, чтобы
// находить повторы и тот же сервер при обновлении подписки.
func (s *Server) KeyHash() string {
	sum := sha256.Sum256([]byte(s.Key()))
	return hex.EncodeToString(sum[:8])
}

type parseFunc func(r *rawLink, link string) (*Server, error)

var parsers = map[string]parseFunc{
	"vless":     parseVLESS,
	"hysteria2": parseHysteria2,
	"hy2":       parseHysteria2,
}

// Протоколы, которые узнаём, но пока не поддерживаем (SPEC, раздел 9).
var notYet = map[string]any{
	"vmess": "VMess", "trojan": "Trojan", "ss": "Shadowsocks", "ssr": "ShadowsocksR",
	"tuic": "TUIC", "hysteria": msg.New("proto_hysteria1"), "wireguard": "WireGuard", "wg": "WireGuard",
	"socks": "SOCKS", "socks5": "SOCKS", "anytls": "AnyTLS", "naive+https": "Naive",
}

// ErrSubscription — строка оказалась адресом подписки, а не ссылкой сервера.
var ErrSubscription = msg.E("link_subscription")

// ErrHapp — ссылка приложения Happ (код закрыт): зашифрованные happ://crypt… (crypt, crypt2 …
// crypt5) открывает только Happ, их не расшифровываем. Из ссылок happ:// понимаем только
// happ://add/https://… (HappSubscription); любая другая — эта причина.
var ErrHapp = msg.E("happ_link")

// HappSubscription — адрес подписки из ссылки happ://add/<адрес>, если адрес — обычный https://…
// (такую строку добавляем как подписку, как будто вставили сам адрес); иначе ok = false.
func HappSubscription(line string) (addr string, ok bool) {
	link := cleanLine(line)
	const prefix = "happ://add/"
	if len(link) <= len(prefix) || !strings.EqualFold(link[:len(prefix)], prefix) {
		return "", false
	}
	addr = link[len(prefix):]
	u, err := url.Parse(addr)
	if err != nil || !strings.EqualFold(u.Scheme, "https") || u.Host == "" || strings.ContainsAny(addr, " \t") {
		return "", false
	}
	return addr, true
}

// Parse разбирает одну ссылку сервера.
func Parse(line string) (*Server, error) {
	link := cleanLine(line)
	if link == "" {
		return nil, msg.E("empty_line")
	}
	if IsSubscriptionURL(link) {
		return nil, ErrSubscription
	}
	scheme, _, ok := strings.Cut(link, "://")
	if !ok || scheme == "" {
		return nil, msg.E("not_a_link")
	}
	if strings.EqualFold(scheme, "happ") {
		if _, sub := HappSubscription(link); sub {
			return nil, ErrSubscription
		}
		return nil, ErrHapp
	}
	p := parsers[strings.ToLower(scheme)]
	if p == nil {
		if name, ok := notYet[strings.ToLower(scheme)]; ok {
			return nil, msg.E("proto_unsupported", "proto", name)
		}
		return nil, msg.E("link_unknown")
	}
	r, err := splitLink(link)
	if err != nil {
		return nil, err
	}
	s, err := p(r, link)
	if err != nil {
		return nil, err
	}
	hostlog.AddServerSecret(s.UUID)
	hostlog.AddServerSecret(s.Password)
	hostlog.AddServerSecret(s.ObfsPassword)
	return s, nil
}

// IsSubscriptionURL — строка начинается с http:// или https://.
func IsSubscriptionURL(s string) bool {
	s = strings.ToLower(strings.TrimSpace(s))
	return strings.HasPrefix(s, "http://") || strings.HasPrefix(s, "https://")
}

// LineError — строка, которую не удалось добавить, и причина.
type LineError struct {
	Line   int            `json:"line"`             // номер строки, с 1
	Text   string         `json:"text"`             // строка без секретов, укороченная
	Reason string         `json:"reason"`           // понятная причина по-русски
	Msg    string         `json:"msg,omitempty"`    // она же — код фразы (пакет msg)
	Params map[string]any `json:"params,omitempty"` // и значения вставок
	// Count — за итоговой записью («и ещё 49900, подробностей нет», «принимает не больше 199 серверов»)
	// стоит столько пропущенных строк; 0 — обычная запись, одна строка. По нему окно считает,
	// сколько пропущено, иначе число в окне — число записей, а не строк.
	Count int `json:"count,omitempty"`
}

// NewLineError — строка не стала сервером: причина из ошибки (текст и фраза). Строка, причина
// и строки во вставках — без управляющих символов и знаков направления текста (hostlog.CleanName):
// их пишет провайдер, а запись идёт в окно.
func NewLineError(line int, text string, err error) LineError {
	le := LineError{Line: line, Text: hostlog.CleanName(text), Reason: clipField(hostlog.CleanName(err.Error()))}
	if t, ok := msg.Of(err); ok && t.Ru() == err.Error() {
		t = t.Map(func(s string) string { return clipField(hostlog.CleanName(s)) })
		le.Reason, le.Msg, le.Params = clipField(t.Ru()), t.ID, t.Params
	}
	return le
}

// maxErrorField — предел длины причины и вставок в записи об ошибке. Значение из ссылки (порт, адрес)
// бывает любой длины; сотня таких строк вывела бы ответ компаньона за 1 МБ, и расширение получило бы
// RESULT_TOO_BIG вместо причин.
const maxErrorField = 200

func clipField(s string) string {
	if r := []rune(s); len(r) > maxErrorField {
		return string(r[:maxErrorField]) + "…"
	}
	return s
}

// MaxServers — больше серверов компаньон расширению не отдаёт (parse_links, fetch_subscription):
// у расширения столько локальных портов (PORT_RANGE в extension/lib/storage.js), лишние серверы
// оно всё равно пропустило бы. Числа сверяет tests/limits.test.js.
const MaxServers = 199

// TextResult — итог разбора нескольких строк.
type TextResult struct {
	Servers       []*Server   `json:"servers"`
	Errors        []LineError `json:"errors"`
	Subscriptions []string    `json:"subscriptions,omitempty"` // адреса подписок из текста
}

// ParseText разбирает текст, где на каждой строке ссылка. Пустые строки и строки,
// начинающиеся с «#» или «//», пропускаются. Повторы одного сервера не добавляются.
func ParseText(text string) *TextResult {
	res := &TextResult{Servers: []*Server{}, Errors: []LineError{}}
	seen := map[string]int{}
	unknown, withUnknown := map[string]int{}, 0 // имя неизвестного параметра → в скольких ссылках
	defer func() { logUnknown(withUnknown, unknown) }()
	for i, line := range strings.Split(strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(text), "\n") {
		line = cleanLine(line)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, "//") {
			continue
		}
		if IsSubscriptionURL(line) {
			hostlog.AddSecret(line)
			res.Subscriptions = append(res.Subscriptions, line)
			continue
		}
		if addr, ok := HappSubscription(line); ok { // happ://add/https://… — как сам адрес
			hostlog.AddSecret(addr)
			res.Subscriptions = append(res.Subscriptions, addr)
			continue
		}
		s, err := Parse(line)
		if err != nil {
			res.Errors = append(res.Errors, NewLineError(i+1, Preview(line), err))
			continue
		}
		if len(s.Ignored) > 0 {
			withUnknown++
			for _, k := range s.Ignored {
				unknown[k]++
			}
		}
		if first, dup := seen[s.Key()]; dup {
			res.Errors = append(res.Errors, NewLineError(i+1, Preview(line), msg.E("duplicate_line", "line", first)))
			continue
		}
		seen[s.Key()] = i + 1
		s.Line = i + 1
		res.Servers = append(res.Servers, s)
	}
	return res
}

// logUnknown — одна строка журнала на разбор о неизвестных параметрах ссылок: в скольких ссылках
// они были, имена (самые частые, не больше 20) и в скольких ссылках каждое. Значения не пишутся.
// Строка на каждую ссылку в большой подписке вытеснила бы из журнала всё прежнее.
func logUnknown(n int, names map[string]int) {
	if n == 0 {
		return
	}
	keys := make([]string, 0, len(names))
	for k := range names {
		keys = append(keys, k)
	}
	slices.SortFunc(keys, func(a, b string) int {
		if c := cmp.Compare(names[b], names[a]); c != 0 {
			return c
		}
		return strings.Compare(a, b)
	})
	var parts []string
	for i, k := range keys {
		if i == 20 {
			parts = append(parts, fmt.Sprintf("и ещё %d", len(keys)-i))
			break
		}
		name := k
		if r := []rune(name); len(r) > 40 {
			name = string(r[:40]) + "…"
		}
		parts = append(parts, fmt.Sprintf("%s (%d)", name, names[k]))
	}
	hostlog.Printf("неизвестные параметры пропущены в %d ссылках: %s", n, strings.Join(parts, ", "))
}

// Preview — строка для сообщений об ошибке: без секретов, управляющих символов и знаков
// направления текста, не длиннее 120 символов.
func Preview(line string) string {
	line = cleanLine(line)
	if strings.Contains(line, "://") {
		if IsSubscriptionURL(line) {
			line = hostlog.MaskURL(line)
		} else {
			line = hostlog.MaskLink(line)
		}
	} else {
		line = hostlog.Mask(line)
	}
	line = hostlog.CleanName(line)
	if r := []rune(line); len(r) > 120 {
		line = string(r[:117]) + "…"
	}
	return line
}

// cleanLine убирает по краям строки пробелы, BOM и невидимые символы, которые прилипают
// при копировании. Внутри строки их не трогаем: в эмодзи имени бывает невидимая склейка.
func cleanLine(s string) string {
	return strings.TrimFunc(s, func(r rune) bool {
		switch r {
		case '\ufeff', '\u200b', '\u200c', '\u200d', '\u2060':
			return true
		}
		return unicode.IsSpace(r)
	})
}

func defaultName(proto string, s *Server) string {
	return proto + " " + s.HostPort()
}

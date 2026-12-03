package xray

// extra у XHTTP: ссылку присылает подписка, поэтому её настройкам Xray доверять нельзя.
// Xray раскладывает extra по всем полям XHTTP, а в downloadSettings принимает целый
// streamSettings: пути к сертификатам и ключам, файл для ключей TLS (masterKeyLog), sockopt
// с выходом через другой outbound, адрес из переменной окружения («env:ИМЯ»). Поэтому из extra
// берутся только ключи, которые меняют вид запросов XHTTP, с проверкой типа, а канал
// скачивания собирается заново из своих полей. Остальное отбрасывается, имена отброшенных
// ключей (без значений) пишутся в журнал компаньона.
//
// Ключи сверены с SplitHTTPConfig и XmuxConfig (infra/conf/transport_method.go) и StreamConfig
// (infra/conf/transport_internet.go) Xray-core v26.10.31 и v26.11.9: в этих версиях они одинаковые.
// Значения (режимы паддинга, размещение данных и т. п.) проверяет сам Xray: сервер, который он
// не примет, исключит Validate, остальные запустятся.

import (
	"encoding/json"
	"fmt"
	"net"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"waysplit/host/internal/links"
)

// Download — отдельный канал скачивания XHTTP (downloadSettings в extra): адрес, порт, только
// XHTTP, защита none, tls или reality с теми же полями, что Waysplit ставит основному серверу.
type Download struct {
	Address         string         `json:"address"`
	Port            int            `json:"port"`
	Network         string         `json:"network"`
	Security        string         `json:"security,omitempty"`
	TLSSettings     *TLS           `json:"tlsSettings,omitempty"`
	RealitySettings *Reality       `json:"realitySettings,omitempty"`
	XHTTPSettings   map[string]any `json:"xhttpSettings,omitempty"`
}

// xhttpKeys — ключи настроек XHTTP, которые меняют только вид запросов: заголовки, паддинг,
// где лежат номер сессии и данные, размер и частота POST. host, path, mode, xmux и
// downloadSettings разбираются отдельно; h2Params и вложенный extra сюда не входят:
// первый нужен только серверу, второй Xray не читает.
var xhttpKeys = map[string]func(json.RawMessage) bool{
	"headers":              isHeaders,
	"xPaddingBytes":        isRange,
	"xPaddingObfsMode":     isBool,
	"xPaddingKey":          isString,
	"xPaddingHeader":       isString,
	"xPaddingPlacement":    isString,
	"xPaddingMethod":       isString,
	"uplinkHTTPMethod":     isString,
	"sessionIDPlacement":   isString,
	"sessionIDKey":         isString,
	"sessionIDTable":       isString,
	"sessionIDLength":      isRange,
	"seqPlacement":         isString,
	"seqKey":               isString,
	"uplinkDataPlacement":  isString,
	"uplinkDataKey":        isString,
	"uplinkChunkSize":      isRange,
	"noGRPCHeader":         isBool,
	"noSSEHeader":          isBool,
	"scMaxEachPostBytes":   isRange,
	"scMinPostsIntervalMs": isRange,
	"scMaxBufferedPosts":   isInt(64),
	"scStreamUpServerSecs": isRange,
	"serverMaxHeaderBytes": isInt(32),
}

// xmuxKeys — мультиплексирование соединений XHTTP (xmux).
var xmuxKeys = map[string]func(json.RawMessage) bool{
	"maxConcurrency":   isRange,
	"maxConnections":   isRange,
	"cMaxReuseTimes":   isRange,
	"hMaxRequestTimes": isRange,
	"hMaxReusableSecs": isRange,
	"hKeepAlivePeriod": isInt(64),
}

// xhttpExtra — extra из ссылки по белому списку и отброшенные ключи (путь через точку,
// по алфавиту). host, path и mode не берутся: Xray всё равно ставит значения из ссылки.
func xhttpExtra(raw string) (map[string]any, []string) {
	obj, ok := object(json.RawMessage(raw))
	if !ok {
		return nil, []string{"extra"}
	}
	var drop []string
	dl, hasDL := obj["downloadSettings"]
	for _, k := range []string{"host", "path", "mode", "downloadSettings"} {
		delete(obj, k)
	}
	out := map[string]any{}
	pickXHTTP(obj, out, "", &drop)
	if hasDL && !isNull(dl) {
		if d := download(dl, &drop); d != nil {
			out["downloadSettings"] = d
		}
	}
	sort.Strings(drop)
	return out, drop
}

// pickXHTTP переносит в out ключи из xhttpKeys и xmux; остальное — в drop.
func pickXHTTP(obj map[string]json.RawMessage, out map[string]any, path string, drop *[]string) {
	for k, v := range obj {
		switch {
		case isNull(v): // null — то же, что ключа нет
		case k == "xmux":
			x, ok := object(v)
			if !ok {
				*drop = append(*drop, path+k)
				continue
			}
			m := map[string]any{}
			for xk, xv := range x {
				if check := xmuxKeys[xk]; check != nil && check(xv) {
					m[xk] = xv
				} else if !isNull(xv) {
					*drop = append(*drop, path+k+"."+xk)
				}
			}
			out[k] = m
		case xhttpKeys[k] != nil && xhttpKeys[k](v):
			out[k] = v
		default:
			*drop = append(*drop, path+k)
		}
	}
}

// download собирает канал скачивания. Неверные адрес, порт, транспорт или защита — канал
// отбрасывается целиком (сервер работает как обычный XHTTP); незнакомые поля — по одному.
//
// Запасные имена — как у Xray (StreamConfig.Build в infra/conf/transport_internet.go): method
// вместо network, и если есть оба, Xray берёт method; splithttpSettings вместо xhttpSettings,
// и если есть оба, Xray берёт xhttpSettings, а splithttpSettings отбрасывается. null — то же,
// что ключа нет.
func download(raw json.RawMessage, drop *[]string) *Download {
	const p = "downloadSettings."
	obj, ok := object(raw)
	if !ok {
		*drop = append(*drop, "downloadSettings")
		return nil
	}
	addr, okA := str(obj["address"])
	network, okN := str(obj["network"])
	if m := obj["method"]; m != nil && !isNull(m) {
		network, okN = str(m)
	}
	settings := "xhttpSettings"
	if x := obj[settings]; (x == nil || isNull(x)) && obj["splithttpSettings"] != nil {
		settings = "splithttpSettings"
	}
	security, okS := str(obj["security"])
	port, err := strconv.Atoi(string(obj["port"]))
	network, security = strings.ToLower(network), strings.ToLower(security)
	switch {
	case !okA || !okN || !okS || !hostOK(addr), err != nil || port < 1 || port > 65535,
		network != "xhttp" && network != "splithttp",
		security != "" && security != "none" && security != "tls" && security != "reality":
		*drop = append(*drop, "downloadSettings")
		return nil
	}
	d := &Download{Address: addr, Port: port, Network: "xhttp", Security: security}
	for k, v := range obj {
		switch {
		case k == "address" || k == "port" || k == "network" || k == "method" || k == "security" || isNull(v):
		case k == "tlsSettings" && security == "tls":
			if d.TLSSettings, ok = downloadTLS(v, p+k+".", drop); !ok {
				*drop = append(*drop, "downloadSettings")
				return nil
			}
		case k == "realitySettings" && security == "reality":
			if d.RealitySettings, ok = downloadReality(v, p+k+".", drop); !ok {
				*drop = append(*drop, "downloadSettings")
				return nil
			}
		case k == settings:
			if d.XHTTPSettings, ok = downloadXHTTP(v, p+k+".", drop); !ok {
				*drop = append(*drop, "downloadSettings")
				return nil
			}
		default:
			*drop = append(*drop, p+k)
		}
	}
	return d
}

// downloadTLS — поля TLS канала скачивания, те же, что у основного сервера (TLS).
func downloadTLS(raw json.RawMessage, path string, drop *[]string) (*TLS, bool) {
	obj, ok := object(raw)
	if !ok {
		return nil, false
	}
	t := &TLS{}
	for k, v := range obj {
		switch k {
		case "serverName":
			t.ServerName, ok = str(v)
		case "fingerprint":
			t.Fingerprint, ok = str(v)
		case "pinnedPeerCertSha256":
			t.PinnedPeerCertSha256, ok = str(v)
		case "verifyPeerCertByName":
			t.VerifyPeerCertByName, ok = str(v)
		case "alpn":
			t.ALPN, ok = strList(v)
		default:
			ok = false
		}
		if !ok {
			*drop = append(*drop, path+k)
		}
	}
	return t, true
}

// downloadReality — поля Reality канала скачивания, те же, что у основного сервера (Reality);
// старое имя ключа publicKey принимается, как у Xray. Без fingerprint — chrome, как у основного.
func downloadReality(raw json.RawMessage, path string, drop *[]string) (*Reality, bool) {
	obj, ok := object(raw)
	if !ok {
		return nil, false
	}
	r := &Reality{}
	var publicKey string
	for k, v := range obj {
		switch k {
		case "serverName":
			r.ServerName, ok = str(v)
		case "fingerprint":
			r.Fingerprint, ok = str(v)
		case "password":
			r.Password, ok = str(v)
		case "publicKey":
			publicKey, ok = str(v)
		case "shortId":
			r.ShortID, ok = str(v)
		case "spiderX":
			r.SpiderX, ok = str(v)
		case "mldsa65Verify":
			r.Mldsa65Verify, ok = str(v)
		default:
			ok = false
		}
		if !ok {
			*drop = append(*drop, path+k)
		}
	}
	if r.Password == "" {
		r.Password = publicKey
	}
	if r.Fingerprint == "" {
		r.Fingerprint = "chrome"
	}
	return r, true
}

// downloadXHTTP — xhttpSettings канала скачивания: host, path, mode и тот же белый список, что
// в extra. Вложенные extra и downloadSettings не берутся.
func downloadXHTTP(raw json.RawMessage, path string, drop *[]string) (map[string]any, bool) {
	obj, ok := object(raw)
	if !ok {
		return nil, false
	}
	out := map[string]any{}
	for _, k := range []string{"host", "path", "mode"} {
		v, has := obj[k]
		if !has {
			continue
		}
		delete(obj, k)
		if s, ok := str(v); !ok || k == "mode" && !xhttpModes[s] {
			*drop = append(*drop, path+k)
		} else if s != "" {
			out[k] = s
		}
	}
	pickXHTTP(obj, out, path, drop)
	return out, true
}

// object — JSON-объект: ключи и их значения как есть; не объект — ok == false.
func object(v json.RawMessage) (map[string]json.RawMessage, bool) {
	var m map[string]json.RawMessage
	if len(v) == 0 || v[0] != '{' || json.Unmarshal(v, &m) != nil {
		return nil, false
	}
	return m, true
}

func isNull(v json.RawMessage) bool { return string(v) == "null" }

func isString(v json.RawMessage) bool {
	var s string
	return len(v) > 0 && v[0] == '"' && json.Unmarshal(v, &s) == nil
}

func isBool(v json.RawMessage) bool { return string(v) == "true" || string(v) == "false" }

// isInt — целое число JSON, которое помещается в bits бит (как поле int32/int64 у Xray).
func isInt(bits int) func(json.RawMessage) bool {
	return func(v json.RawMessage) bool {
		_, err := strconv.ParseInt(string(v), 10, bits)
		return err == nil
	}
}

// isRange — диапазон Xray (Int32Range): целое число или строка «100», «100-1000», «-1».
var rangeRe = regexp.MustCompile(`^(-?\d+)(?:-(-?\d+))?$`)

func isRange(v json.RawMessage) bool {
	if !isString(v) {
		return isInt(32)(v)
	}
	var s string
	json.Unmarshal(v, &s)
	if s == "" {
		return true
	}
	m := rangeRe.FindStringSubmatch(s)
	if m == nil {
		return false
	}
	for _, n := range m[1:] {
		if _, err := strconv.ParseInt(n, 10, 32); n != "" && err != nil {
			return false
		}
	}
	return true
}

// isHeaders — заголовки запросов: объект со строковыми значениями.
func isHeaders(v json.RawMessage) bool {
	var h map[string]string
	return len(v) > 0 && v[0] == '{' && json.Unmarshal(v, &h) == nil
}

// str — строка JSON; нет ключа или null — пустая строка; не строка — ok == false.
func str(v json.RawMessage) (string, bool) {
	if v == nil || isNull(v) {
		return "", true
	}
	var s string
	if !isString(v) {
		return "", false
	}
	json.Unmarshal(v, &s)
	return s, true
}

// strList — список строк или строка через запятую (так alpn понимает Xray).
func strList(v json.RawMessage) ([]string, bool) {
	if s, ok := str(v); ok {
		if s == "" {
			return nil, true
		}
		return strings.Split(s, ","), true
	}
	var l []string
	if v[0] != '[' || json.Unmarshal(v, &l) != nil {
		return nil, false
	}
	return l, true
}

// hostOK — адрес канала скачивания: IP или имя домена. Домен может кончаться точкой и быть не
// латиницей: Xray берёт любую строку, кроме IP, как домен (ParseAddress в common/net/address.go).
// «env:ИМЯ» (Xray подставил бы переменную окружения), пробелы, управляющие символы, знаки
// направления текста и прочие знаки не проходят.
var domainRe = regexp.MustCompile(`^[\p{L}\p{N}_]([\p{L}\p{M}\p{N}._-]*[\p{L}\p{M}\p{N}])?\.?$`)

func hostOK(a string) bool {
	if net.ParseIP(strings.TrimSuffix(strings.TrimPrefix(a, "["), "]")) != nil {
		return true
	}
	d := strings.TrimSuffix(a, ".")
	return len(d) <= 253 && links.IsDomain(d) && domainRe.MatchString(a)
}

// logKeys — отброшенные ключи для журнала: только имена, не больше 20, в кавычках
// (непечатные знаки экранированы, перевод строки не разорвёт запись).
func logKeys(keys []string) string {
	var parts []string
	for i, k := range keys {
		if i == 20 {
			parts = append(parts, fmt.Sprintf("и ещё %d", len(keys)-i))
			break
		}
		if len(k) > 64 {
			k = k[:64] + "…"
		}
		parts = append(parts, strconv.Quote(k))
	}
	return strings.Join(parts, ", ")
}

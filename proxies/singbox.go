package main

import (
	"fmt"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// outbound is a sing-box outbound (https://sing-box.sagernet.org/configuration/outbound/) with
// the fields of the types converted, in the order a person reads them.
type outbound struct {
	Type                     string      `json:"type"`
	Tag                      string      `json:"tag"`
	Server                   string      `json:"server"`
	ServerPort               int         `json:"server_port,omitempty"`
	ServerPorts              []string    `json:"server_ports,omitempty"`
	HopInterval              string      `json:"hop_interval,omitempty"`
	UpMbps                   int         `json:"up_mbps,omitempty"`
	DownMbps                 int         `json:"down_mbps,omitempty"`
	Method                   string      `json:"method,omitempty"`
	Password                 string      `json:"password,omitempty"`
	UUID                     string      `json:"uuid,omitempty"`
	Flow                     string      `json:"flow,omitempty"`
	Security                 string      `json:"security,omitempty"`
	AlterID                  int         `json:"alter_id,omitempty"`
	GlobalPadding            bool        `json:"global_padding,omitempty"`
	AuthenticatedLength      bool        `json:"authenticated_length,omitempty"`
	Obfs                     *salamander `json:"obfs,omitempty"`
	Plugin                   string      `json:"plugin,omitempty"`
	PluginOpts               string      `json:"plugin_opts,omitempty"`
	UDPOverTCP               *udpOverTCP `json:"udp_over_tcp,omitempty"`
	IdleSessionCheckInterval string      `json:"idle_session_check_interval,omitempty"`
	IdleSessionTimeout       string      `json:"idle_session_timeout,omitempty"`
	MinIdleSession           int         `json:"min_idle_session,omitempty"`
	Network                  string      `json:"network,omitempty"`
	PacketEncoding           string      `json:"packet_encoding,omitempty"`
	TLS                      *tlsOptions `json:"tls,omitempty"`
	Transport                *transport  `json:"transport,omitempty"`
	TCPFastOpen              bool        `json:"tcp_fast_open,omitempty"`
}

type salamander struct {
	Type     string `json:"type"`
	Password string `json:"password"`
}

type udpOverTCP struct {
	Enabled bool `json:"enabled"`
	Version int  `json:"version"`
}

type tlsOptions struct {
	Enabled    bool     `json:"enabled"`
	ServerName string   `json:"server_name,omitempty"`
	Insecure   bool     `json:"insecure,omitempty"`
	ALPN       []string `json:"alpn,omitempty"`
	UTLS       *uTLS    `json:"utls,omitempty"`
	Reality    *reality `json:"reality,omitempty"`
}

type uTLS struct {
	Enabled     bool   `json:"enabled"`
	Fingerprint string `json:"fingerprint"`
}

type reality struct {
	Enabled   bool   `json:"enabled"`
	PublicKey string `json:"public_key"`
	ShortID   string `json:"short_id,omitempty"`
}

type transport struct {
	Type string `json:"type"`
	// A list of names for http, one name for httpupgrade
	Host                any               `json:"host,omitempty"`
	Path                string            `json:"path,omitempty"`
	Headers             map[string]string `json:"headers,omitempty"`
	MaxEarlyData        int               `json:"max_early_data,omitempty"`
	EarlyDataHeaderName string            `json:"early_data_header_name,omitempty"`
	ServiceName         string            `json:"service_name,omitempty"`
}

// converters turn a node of each mihomo type into its outbound. globalFingerprint is the
// subscription's global-client-fingerprint, which mihomo gives every TLS node without its own.
var converters = map[string]func(f *fields, globalFingerprint string) (outbound, error){
	"ss":        shadowsocks,
	"anytls":    anyTLS,
	"hysteria2": hysteria2,
	"trojan":    trojan,
	"vless":     vless,
	"vmess":     vmess,
}

func supportedTypes() []string {
	types := make([]string, 0, len(converters))
	for t := range converters {
		types = append(types, t)
	}
	slices.Sort(types)
	return types
}

// common reads what every type has.
func common(f *fields, kind string) outbound {
	return outbound{
		Type:        kind,
		Tag:         f.str("name"),
		Server:      f.str("server"),
		ServerPort:  f.integer("port"),
		TCPFastOpen: f.boolean("tfo"),
	}
}

// tcpOnly is the network of a node that mihomo sends no UDP through: one without udp: true.
func tcpOnly(f *fields) string {
	if f.boolean("udp") {
		return ""
	}
	return "tcp"
}

func seconds(s int) string { return strconv.Itoa(s) + "s" }

func shadowsocks(f *fields, _ string) (outbound, error) {
	o := common(f, "shadowsocks")
	o.Method, o.Password, o.Network = f.str("cipher"), f.str("password"), tcpOnly(f)
	if f.boolean("udp-over-tcp") {
		version := f.integer("udp-over-tcp-version")
		if version == 0 {
			// mihomo's default is the first version, sing-box's the second
			version = 1
		}
		o.UDPOverTCP = &udpOverTCP{Enabled: true, Version: version}
	}
	switch plugin := f.str("plugin"); plugin {
	case "":
	case "obfs":
		opts := f.sub("plugin-opts")
		mode, host := opts.str("mode"), opts.str("host")
		if mode != "http" && mode != "tls" {
			return o, fmt.Errorf("obfs mode %q is neither http nor tls", mode)
		}
		if host == "" {
			host = "bing.com" // mihomo's default
		}
		o.Plugin, o.PluginOpts = "obfs-local", "obfs="+mode+";obfs-host="+host
	default:
		return o, fmt.Errorf("plugin %q is not converted", plugin)
	}
	return o, nil
}

func anyTLS(f *fields, global string) (outbound, error) {
	o := common(f, "anytls")
	o.Password = f.str("password")
	// sing-box's anytls has no network to restrict: it always carries UDP, over TCP
	f.boolean("udp")
	if s := f.integer("idle-session-check-interval"); s > 0 {
		o.IdleSessionCheckInterval = seconds(s)
	}
	if s := f.integer("idle-session-timeout"); s > 0 {
		o.IdleSessionTimeout = seconds(s)
	}
	o.MinIdleSession = f.integer("min-idle-session")
	o.TLS = tlsOf(f, "sni")
	fingerprint(f, o.TLS, global)
	return o, nil
}

// Port hopping's ranges as mihomo reads them: 443,8443-8450 (or with / between them)
var portRange = regexp.MustCompile(`^(\d+)(?:-(\d+))?$`)

// mihomo hops no faster than this, in seconds
const minHopInterval = 5

func hysteria2(f *fields, _ string) (outbound, error) {
	o := common(f, "hysteria2")
	o.Password = f.str("password")
	if ports := f.str("ports"); ports != "" {
		for _, r := range strings.FieldsFunc(ports, func(c rune) bool { return c == ',' || c == '/' }) {
			m := portRange.FindStringSubmatch(strings.TrimSpace(r))
			if m == nil {
				return o, fmt.Errorf("ports: %q is not a port or a range of ports", r)
			}
			first, _ := strconv.Atoi(m[1])
			last := first
			if m[2] != "" {
				last, _ = strconv.Atoi(m[2])
			}
			if first < 1 || last > 65535 || first > last {
				return o, fmt.Errorf("ports: %q is not a range of ports", r)
			}
			// sing-box wants a range even for one port
			o.ServerPorts = append(o.ServerPorts, fmt.Sprintf("%d:%d", first, last))
		}
		if s := f.integer("hop-interval"); s > 0 {
			o.HopInterval = seconds(max(s, minHopInterval))
		}
	}
	o.UpMbps, o.DownMbps = mbps(f.str("up")), mbps(f.str("down"))
	switch obfs := f.str("obfs"); obfs {
	case "":
	case "salamander":
		password := f.str("obfs-password")
		if password == "" {
			return o, fmt.Errorf("obfs salamander has no obfs-password")
		}
		o.Obfs = &salamander{Type: obfs, Password: password}
	default:
		return o, fmt.Errorf("obfs %q is not salamander", obfs)
	}
	o.TLS = tlsOf(f, "sni")
	return o, nil
}

// A rate as mihomo reads it: a number of Mbps, or with its unit, 100 Mbps or 12 MBps
var rate = regexp.MustCompile(`^(\d+)\s*([KMGT]?)([Bb])ps$`)

// mbps is the rate in megabits per second, rounded. Like mihomo, it takes a rate it cannot read
// for none (no limit).
func mbps(s string) int {
	if n, err := strconv.Atoi(s); err == nil {
		return n
	}
	m := rate.FindStringSubmatch(s)
	if m == nil {
		return 0
	}
	n, _ := strconv.ParseFloat(m[1], 64)
	n *= map[string]float64{"": 1, "K": 1e3, "M": 1e6, "G": 1e9, "T": 1e12}[m[2]]
	if m[3] == "B" {
		n *= 8
	}
	if n == 0 {
		return 0
	}
	return max(1, int(math.Round(n/1e6)))
}

func trojan(f *fields, global string) (outbound, error) {
	o := common(f, "trojan")
	o.Password, o.Network = f.str("password"), tcpOnly(f)
	o.TLS = tlsOf(f, "sni")
	fingerprint(f, o.TLS, global)
	if err := withReality(f, o.TLS); err != nil {
		return o, err
	}
	if f.sub("ss-opts").boolean("enabled") {
		return o, fmt.Errorf("ss-opts (trojan-go's shadowsocks) is not converted")
	}
	var err error
	if o.Transport, err = transportOf(f); err != nil {
		return o, err
	}
	// mihomo sends the SNI as the WebSocket's Host
	if t := o.Transport; t != nil && o.TLS.ServerName != "" {
		switch {
		case t.Type == "ws" && t.Headers["Host"] == "":
			if t.Headers == nil {
				t.Headers = map[string]string{}
			}
			t.Headers["Host"] = o.TLS.ServerName
		case t.Type == "httpupgrade" && t.Host == nil:
			t.Host = o.TLS.ServerName
		}
	}
	return o, nil
}

func vless(f *fields, global string) (outbound, error) {
	o := common(f, "vless")
	o.UUID, o.Flow, o.Network = f.str("uuid"), f.str("flow"), tcpOnly(f)
	if e := f.str("encryption"); e != "" && e != "none" {
		return o, fmt.Errorf("VLESS encryption is not converted")
	}
	// mihomo's VLESS sends UDP as XUDP, sing-box's default, unless told packetaddr
	switch f.str("packet-encoding") {
	case "packetaddr", "packet":
		o.PacketEncoding = "packetaddr"
	default:
		if f.boolean("packet-addr") && !f.boolean("xudp") {
			o.PacketEncoding = "packetaddr"
		}
	}
	return o, v2ray(f, &o, global)
}

func vmess(f *fields, global string) (outbound, error) {
	o := common(f, "vmess")
	o.UUID, o.AlterID, o.Security = f.str("uuid"), f.integer("alterId"), f.str("cipher")
	o.GlobalPadding, o.AuthenticatedLength = f.boolean("global-padding"), f.boolean("authenticated-length")
	o.Network = tcpOnly(f)
	encoding := f.str("packet-encoding")
	switch {
	case encoding == "xudp" || f.boolean("xudp"):
		o.PacketEncoding = "xudp"
	case encoding == "packetaddr" || encoding == "packet" || f.boolean("packet-addr"):
		o.PacketEncoding = "packetaddr"
	}
	return o, v2ray(f, &o, global)
}

// v2ray reads what VMess and VLESS share: TLS when tls: true, and the transport.
func v2ray(f *fields, o *outbound, global string) error {
	var err error
	if o.Transport, err = transportOf(f); err != nil {
		return err
	}
	if !f.boolean("tls") {
		return nil
	}
	o.TLS = tlsOf(f, "servername")
	fingerprint(f, o.TLS, global)
	if err := withReality(f, o.TLS); err != nil {
		return err
	}
	// mihomo names the server by the WebSocket's Host when no servername is given
	if t := o.Transport; t != nil && o.TLS.ServerName == "" {
		switch t.Type {
		case "ws":
			o.TLS.ServerName = t.Headers["Host"]
		case "httpupgrade":
			o.TLS.ServerName, _ = t.Host.(string)
		}
	}
	return nil
}

// tlsOf reads a node's TLS; sni is the key its type names the server by.
func tlsOf(f *fields, sni string) *tlsOptions {
	return &tlsOptions{
		Enabled:    true,
		ServerName: f.str(sni),
		Insecure:   f.boolean("skip-cert-verify"),
		ALPN:       f.list("alpn"),
	}
}

func fingerprint(f *fields, t *tlsOptions, global string) {
	fp := f.str("client-fingerprint")
	if fp == "" {
		fp = global
	}
	if fp != "" && fp != "none" {
		t.UTLS = &uTLS{Enabled: true, Fingerprint: fp}
	}
}

func withReality(f *fields, t *tlsOptions) error {
	opts := f.sub("reality-opts")
	key := opts.str("public-key")
	if key == "" {
		return nil
	}
	if t.UTLS == nil {
		// mihomo refuses it too; sing-box would
		return fmt.Errorf("REALITY needs a client-fingerprint")
	}
	t.Reality = &reality{Enabled: true, PublicKey: key, ShortID: opts.str("short-id")}
	return nil
}

// transportOf reads the node's network and its options.
func transportOf(f *fields) (*transport, error) {
	switch network := f.str("network"); network {
	case "", "tcp":
		return nil, nil
	case "ws":
		ws := f.sub("ws-opts")
		path := ws.str("path")
		// As mihomo sends them, and as sing-box looks the Host up
		var headers map[string]string
		for k, v := range ws.stringMap("headers") {
			if headers == nil {
				headers = map[string]string{}
			}
			headers[http.CanonicalHeaderKey(k)] = v
		}
		early, earlyHeader := ws.integer("max-early-data"), ws.str("early-data-header-name")
		// mihomo takes early data from the path, as in /ws?ed=2048; sing-box does not
		if u, err := url.Parse(path); err == nil {
			q := u.Query()
			if n, err := strconv.Atoi(q.Get("ed")); err == nil {
				early, earlyHeader = n, "Sec-WebSocket-Protocol"
				q.Del("ed")
				u.RawQuery = q.Encode()
				path = u.String()
			}
		}
		if ws.boolean("v2ray-http-upgrade") {
			t := &transport{Type: "httpupgrade", Path: path, Headers: headers}
			if host, ok := headers["Host"]; ok {
				t.Host = host
				delete(headers, "Host")
			}
			if len(headers) == 0 {
				t.Headers = nil
			}
			return t, nil
		}
		return &transport{Type: "ws", Path: path, Headers: headers, MaxEarlyData: early, EarlyDataHeaderName: earlyHeader}, nil
	case "h2":
		h2 := f.sub("h2-opts")
		t := &transport{Type: "http", Path: h2.str("path")}
		if hosts := h2.list("host"); len(hosts) > 0 {
			t.Host = hosts
		}
		return t, nil
	case "grpc":
		return &transport{Type: "grpc", ServiceName: f.sub("grpc-opts").str("grpc-service-name")}, nil
	case "http":
		return nil, fmt.Errorf("network http (HTTP headers over TCP) has no sing-box equivalent")
	default:
		return nil, fmt.Errorf("network %q is not converted", network)
	}
}

// fields reads one node's configuration and remembers what it read, so that what the conversion
// leaves out can be told instead of dropped. Like mihomo, it takes a number where a string is
// expected, and the other way round.
type fields struct {
	m      map[string]any
	prefix string
	*reading
}

type reading struct {
	read   map[string]bool
	opened map[string]bool
	// The first value of the wrong kind
	err error
}

func newFields(m map[string]any) *fields {
	return &fields{m: m, reading: &reading{read: map[string]bool{}, opened: map[string]bool{}}}
}

func (f *fields) get(key string) (any, bool) {
	f.read[f.prefix+key] = true
	v, ok := f.m[key]
	return v, ok && v != nil
}

func (f *fields) wrong(key, want string, v any) {
	if f.err == nil {
		// The value itself is not told: it may be a password
		f.err = fmt.Errorf("%s%s is a %T, not %s", f.prefix, key, v, want)
	}
}

func (f *fields) str(key string) string {
	v, ok := f.get(key)
	if !ok {
		return ""
	}
	switch v := v.(type) {
	case string:
		return v
	case int, int64, uint64, float64, bool:
		return fmt.Sprint(v)
	}
	f.wrong(key, "a string", v)
	return ""
}

func (f *fields) integer(key string) int {
	v, ok := f.get(key)
	if !ok {
		return 0
	}
	switch v := v.(type) {
	case int:
		return v
	case float64:
		if v == math.Trunc(v) {
			return int(v)
		}
	case string:
		if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil {
			return n
		}
	}
	f.wrong(key, "an integer", v)
	return 0
}

func (f *fields) boolean(key string) bool {
	v, ok := f.get(key)
	if !ok {
		return false
	}
	switch v := v.(type) {
	case bool:
		return v
	case int:
		return v != 0
	case string:
		if b, err := strconv.ParseBool(v); err == nil {
			return b
		}
	}
	f.wrong(key, "true or false", v)
	return false
}

// list reads a list of strings; one string is a list of one.
func (f *fields) list(key string) []string {
	v, ok := f.get(key)
	if !ok {
		return nil
	}
	switch v := v.(type) {
	case string:
		return []string{v}
	case []any:
		list := make([]string, 0, len(v))
		for _, item := range v {
			s, ok := item.(string)
			if !ok {
				f.wrong(key, "a list of strings", v)
				return nil
			}
			list = append(list, s)
		}
		return list
	}
	f.wrong(key, "a list of strings", v)
	return nil
}

// stringMap reads a mapping of strings, as HTTP headers are.
func (f *fields) stringMap(key string) map[string]string {
	v, ok := f.get(key)
	if !ok {
		return nil
	}
	m, ok := v.(map[string]any)
	if !ok {
		f.wrong(key, "a mapping", v)
		return nil
	}
	out := make(map[string]string, len(m))
	for k, item := range m {
		s, ok := item.(string)
		if !ok {
			f.wrong(key, "a mapping of strings", v)
			return nil
		}
		out[k] = s
	}
	return out
}

// sub reads the mapping under key; none reads as an empty one.
func (f *fields) sub(key string) *fields {
	v, _ := f.get(key)
	m, ok := v.(map[string]any)
	if v != nil && !ok {
		f.wrong(key, "a mapping", v)
	}
	f.opened[f.prefix+key] = true
	return &fields{m: m, prefix: f.prefix + key + ".", reading: f.reading}
}

// ignored names the keys never read whose values are not empty (as smux: {enabled: false} is):
// an empty value is mihomo's default, which leaving it out keeps.
func (f *fields) ignored() []string {
	var keys []string
	for k, v := range f.m {
		path := f.prefix + k
		if m, ok := v.(map[string]any); ok && f.opened[path] {
			keys = append(keys, (&fields{m: m, prefix: path + ".", reading: f.reading}).ignored()...)
		} else if !f.read[path] && !empty(v) {
			keys = append(keys, path)
		}
	}
	slices.Sort(keys)
	return keys
}

func empty(v any) bool {
	switch v := v.(type) {
	case nil:
		return true
	case bool:
		return !v
	case string:
		return v == ""
	case int:
		return v == 0
	case float64:
		return v == 0
	case []any:
		return len(v) == 0
	case map[string]any:
		for _, item := range v {
			if !empty(item) {
				return false
			}
		}
		return true
	}
	return false
}

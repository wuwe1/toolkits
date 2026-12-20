package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"
)

// run is proxies convert with args, reading stdin.
func run(t *testing.T, stdin string, args ...string) (stdout, stderr string, status int) {
	t.Helper()
	var out, errs bytes.Buffer
	status = convertCommand(args, strings.NewReader(stdin), &out, &errs)
	return out.String(), errs.String(), status
}

// outbounds is what run printed, decoded.
func outbounds(t *testing.T, stdout string) []map[string]any {
	t.Helper()
	var list []map[string]any
	if err := json.Unmarshal([]byte(stdout), &list); err != nil {
		t.Fatalf("stdout is not a JSON array: %v\n%s", err, stdout)
	}
	return list
}

func one(t *testing.T, yaml string, args ...string) map[string]any {
	t.Helper()
	stdout, stderr, status := run(t, yaml, append(args, "-")...)
	list := outbounds(t, stdout)
	if status != 0 || len(list) != 1 {
		t.Fatalf("status %d, %d outbounds, stderr:\n%s", status, len(list), stderr)
	}
	return list[0]
}

func jsonOf(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// The fixture holds a node of every type converted, and one that is not; the outbounds expected
// are in testdata/subscription.json.
func TestTheSubscriptionConvertsAsWritten(t *testing.T) {
	want, err := os.ReadFile("testdata/subscription.json")
	if err != nil {
		t.Fatal(err)
	}
	stdout, stderr, status := run(t, "", "testdata/subscription.yaml")
	if status != 0 {
		t.Fatalf("status %d: %s", status, stderr)
	}
	if stdout != string(want) {
		t.Errorf("stdout differs from testdata/subscription.json:\n%s", stdout)
	}
	wantErr := `proxies convert: skipped "tuic": type "tuic" is not converted
proxies convert: ignored smux, set in "vmess grpc"
`
	if stderr != wantErr {
		t.Errorf("stderr:\n%s", stderr)
	}
}

func TestEachTypeIsTheOutboundOfItsKind(t *testing.T) {
	stdout, _, _ := run(t, "", "testdata/subscription.yaml")
	kinds := map[string]string{}
	for _, o := range outbounds(t, stdout) {
		kinds[o["tag"].(string)] = o["type"].(string)
	}
	for tag, kind := range map[string]string{
		"ss plain": "shadowsocks", "ss obfs": "shadowsocks", "anytls": "anytls",
		"hysteria2 hopping": "hysteria2", "trojan ws": "trojan", "vless reality": "vless", "vmess grpc": "vmess",
	} {
		if kinds[tag] != kind {
			t.Errorf("%s is %q, not %s", tag, kinds[tag], kind)
		}
	}
	if len(kinds) != 7 {
		t.Errorf("%d outbounds: %v", len(kinds), kinds)
	}
}

func TestObfsIsObfsLocalWithMihomosDefaultHost(t *testing.T) {
	node := `[{name: o, type: ss, server: ss.example.com, port: 8388, cipher: aes-128-gcm, password: made-up,
	  plugin: obfs, plugin-opts: {mode: http}}]`
	o := one(t, node)
	if o["plugin"] != "obfs-local" || o["plugin_opts"] != "obfs=http;obfs-host=bing.com" {
		t.Errorf("%v", o)
	}
	_, stderr, status := run(t, strings.Replace(node, "mode: http", "mode: websocket", 1), "-")
	if status != 1 || !strings.Contains(stderr, `skipped "o" (ss): obfs mode "websocket"`) {
		t.Errorf("status %d, stderr %s", status, stderr)
	}
	_, stderr, _ = run(t, strings.Replace(node, "plugin: obfs", "plugin: v2ray-plugin", 1), "-")
	if !strings.Contains(stderr, `skipped "o" (ss): plugin "v2ray-plugin" is not converted`) {
		t.Errorf("stderr %s", stderr)
	}
}

func TestPortHoppingIsRangesOfServerPorts(t *testing.T) {
	node := func(ports string, more string) string {
		return `[{name: h, type: hysteria2, server: hy2.example.com, password: made-up, ports: "` + ports + `"` + more + `}]`
	}
	for ports, want := range map[string]string{
		"443":                 `["443:443"]`,
		"20000-20100":         `["20000:20100"]`,
		"443,8443-8450":       `["443:443","8443:8450"]`,
		"1000/2000-3000, 443": `["1000:1000","2000:3000","443:443"]`,
	} {
		o := one(t, node(ports, ""))
		if got := jsonOf(o["server_ports"]); got != want {
			t.Errorf("%s: %s, not %s", ports, got, want)
		}
		if _, ok := o["hop_interval"]; ok {
			t.Errorf("%s: a hop interval nobody set: %v", ports, o["hop_interval"])
		}
	}
	// mihomo hops no faster than every 5 seconds
	if o := one(t, node("443", ", hop-interval: 1")); o["hop_interval"] != "5s" {
		t.Errorf("hop interval %v", o["hop_interval"])
	}
	for _, ports := range []string{"443-80", "0-10", "70000", "a-b"} {
		if _, stderr, status := run(t, node(ports, ""), "-"); status != 1 || !strings.Contains(stderr, `skipped "h" (hysteria2): ports:`) {
			t.Errorf("%s: status %d, %s", ports, status, stderr)
		}
	}
	// One port, without hopping
	o := one(t, `[{name: h, type: hysteria2, server: hy2.example.com, port: 443, password: made-up}]`)
	if o["server_port"] != 443.0 || o["server_ports"] != nil {
		t.Errorf("%v", o)
	}
}

func TestRatesAreMegabitsAsMihomoReadsThem(t *testing.T) {
	for s, want := range map[string]int{"": 0, "100": 100, "100 Mbps": 100, "1Gbps": 1000, "10 MBps": 80, "500 Kbps": 1, "fast": 0} {
		if got := mbps(s); got != want {
			t.Errorf("%q is %d Mbps, not %d", s, got, want)
		}
	}
}

func TestRedactHidesEveryPasswordAndUUID(t *testing.T) {
	plain, _, _ := run(t, "", "testdata/subscription.yaml")
	stdout, _, status := run(t, "", "-redact", "testdata/subscription.yaml")
	if status != 0 {
		t.Fatal(status)
	}
	for _, secret := range []string{"example-ss-password", "example-salamander-password", "00000000-0000-4000-8000-000000000001"} {
		if !strings.Contains(plain, secret) || strings.Contains(stdout, secret) {
			t.Errorf("%s is in the redacted output, or was not in the plain one", secret)
		}
	}
	if strings.Count(stdout, `"REDACTED"`) != 8 {
		t.Errorf("redacted %d values, not 8 (7 passwords or UUIDs and one obfs password)", strings.Count(stdout, `"REDACTED"`))
	}
	// Flags may come after the file
	after, _, _ := run(t, "", "testdata/subscription.yaml", "--redact")
	if after != stdout {
		t.Error("--redact after the file was not taken")
	}
}

func TestTypeKeepsOnlyTheTypesNamed(t *testing.T) {
	stdout, stderr, status := run(t, "", "--type", "ss,anytls", "testdata/subscription.yaml")
	if status != 0 {
		t.Fatal(stderr)
	}
	var tags []string
	for _, o := range outbounds(t, stdout) {
		tags = append(tags, o["tag"].(string))
	}
	if strings.Join(tags, "|") != "ss plain|ss obfs|anytls" {
		t.Errorf("%v", tags)
	}
	// The nodes not kept are not reported, being left out on purpose
	if stderr != "" {
		t.Errorf("stderr: %s", stderr)
	}
	if _, stderr, status := run(t, "", "--type", "ss,tuic", "testdata/subscription.yaml"); status != 2 || !strings.Contains(stderr, `"tuic" is not one of`) {
		t.Errorf("status %d, %s", status, stderr)
	}
	if stdout, _, status := run(t, "", "--type", "vmess", "-"); status != 2 || stdout != "" {
		t.Errorf("no input: status %d", status)
	}
}

func TestAnUnknownTypeIsReportedNotDropped(t *testing.T) {
	stdout, stderr, status := run(t, "proxies:\n  - {name: odd, type: wireguard, server: 203.0.113.9, port: 51820}\n", "-")
	if status != 1 || stdout != "[]\n" {
		t.Errorf("status %d, stdout %q", status, stdout)
	}
	if !strings.Contains(stderr, `skipped "odd": type "wireguard" is not converted`) {
		t.Errorf("stderr: %s", stderr)
	}
}

func TestWhatCannotBeConvertedLeavesTheNodeOut(t *testing.T) {
	for name, node := range map[string]string{
		`skipped "n" (vmess): network http`:                             `{name: n, type: vmess, server: 203.0.113.4, port: 80, uuid: made-up, cipher: auto, network: http}`,
		`skipped "n" (vless): REALITY needs a client-fingerprint`:       `{name: n, type: vless, server: 203.0.113.4, port: 443, uuid: made-up, tls: true, reality-opts: {public-key: made-up}}`,
		`skipped "n" (vless): VLESS encryption`:                         `{name: n, type: vless, server: 203.0.113.4, port: 443, uuid: made-up, encryption: mlkem768x25519plus.native.made-up}`,
		`skipped "n" (trojan): no port`:                                 `{name: n, type: trojan, server: 203.0.113.4, password: made-up}`,
		`skipped "n" (trojan): port is a`:                               `{name: n, type: trojan, server: 203.0.113.4, port: [1], password: made-up}`,
		`skipped "n" (hysteria2): obfs salamander has no obfs-password`: `{name: n, type: hysteria2, server: 203.0.113.4, port: 443, obfs: salamander}`,
	} {
		_, stderr, status := run(t, "["+node+"]", "-")
		if status != 1 || !strings.Contains(stderr, name) {
			t.Errorf("%s: status %d, stderr %s", name, status, stderr)
		}
		if strings.Contains(stderr, "mlkem768x25519plus") {
			t.Errorf("the VLESS encryption's key is told: %s", stderr)
		}
	}
}

func TestIgnoredOptionsAreToldOnceWithTheirNodes(t *testing.T) {
	nodes := `[
	  {name: a, type: trojan, server: 203.0.113.5, port: 443, password: made-up, ip-version: ipv4, ws-opts: {path: /}, smux: {enabled: false}},
	  {name: b, type: trojan, server: 203.0.113.6, port: 443, password: made-up, ip-version: ipv6, network: ws, ws-opts: {path: /, v2ray-http-upgrade-fast-open: true}},
	  {name: c, type: vmess, server: 203.0.113.7, port: 443, uuid: made-up, cipher: auto, servername: vmess.example.com}]`
	_, stderr, status := run(t, nodes, "-")
	want := `proxies convert: ignored ip-version, set in "a" and 1 more
proxies convert: ignored servername, set in "c"
proxies convert: ignored ws-opts, set in "a"
proxies convert: ignored ws-opts.v2ray-http-upgrade-fast-open, set in "b"
`
	if status != 0 || stderr != want {
		t.Errorf("status %d, stderr:\n%s", status, stderr)
	}
}

func TestMihomosOwnDefaultsAreKept(t *testing.T) {
	// No udp: true, no UDP
	if o := one(t, `[{name: t, type: trojan, server: 203.0.113.8, port: 443, password: made-up}]`); o["network"] != "tcp" {
		t.Errorf("trojan without udp: %v", o["network"])
	}
	// The subscription's global fingerprint, for a node without its own
	o := one(t, "global-client-fingerprint: firefox\nproxies: [{name: v, type: vless, server: 203.0.113.8, port: 443, uuid: made-up, tls: true}]")
	if got := jsonOf(o["tls"]); got != `{"enabled":true,"utls":{"enabled":true,"fingerprint":"firefox"}}` {
		t.Errorf("tls %s", got)
	}
	// The WebSocket's Host names the server when no servername does
	o = one(t, `[{name: v, type: vmess, server: 203.0.113.8, port: 443, uuid: made-up, cipher: auto, tls: true, udp: true,
	  network: ws, ws-opts: {path: /v, headers: {host: cdn.example.com}}}]`)
	if got := jsonOf(o["tls"]); got != `{"enabled":true,"server_name":"cdn.example.com"}` {
		t.Errorf("tls %s", got)
	}
	// HTTPUpgrade, its Host apart from the headers
	o = one(t, `[{name: v, type: vless, server: 203.0.113.8, port: 443, uuid: made-up, packet-encoding: packetaddr,
	  network: ws, ws-opts: {path: /u, headers: {Host: cdn.example.com, X-Made-Up: "1"}, v2ray-http-upgrade: true}}]`)
	if got := jsonOf(o["transport"]); got != `{"headers":{"X-Made-Up":"1"},"host":"cdn.example.com","path":"/u","type":"httpupgrade"}` {
		t.Errorf("transport %s", got)
	}
	if o["packet_encoding"] != "packetaddr" {
		t.Errorf("packet encoding %v", o["packet_encoding"])
	}
	// mihomo's first UDP over TCP, not sing-box's second
	o = one(t, `[{name: s, type: ss, server: 203.0.113.8, port: 8388, cipher: aes-128-gcm, password: made-up, udp: true, udp-over-tcp: true}]`)
	if got := jsonOf(o["udp_over_tcp"]); got != `{"enabled":true,"version":1}` {
		t.Errorf("udp_over_tcp %s", got)
	}
}

func TestInputErrors(t *testing.T) {
	for name, args := range map[string][]string{
		"nothing":      {},
		"two files":    {"a.yaml", "b.yaml"},
		"file and url": {"--url", "https://example.com/s", "a.yaml"},
		"missing file": {"testdata/no-such-file.yaml"},
		"unknown flag": {"--no-such-flag"},
		"not a list":   {"-"},
	} {
		if _, _, status := run(t, "rules: []", args...); status != 2 {
			t.Errorf("%s: status %d", name, status)
		}
	}
}

func TestUserinfoInWords(t *testing.T) {
	for header, want := range map[string]string{
		"upload=1073741824; download=3221225472; total=10737418240; expire=1798675200": "subscription: 4.00 GB used of 10.00 GB, 6.00 GB left, the plan ends 2026-12-31",
		"upload=0; download=536870912; total=0; expire=0":                              "subscription: 0.50 GB used, the plan has no end date",
		"Upload=1; DOWNLOAD=1": "subscription: 0.00 GB used, the plan has no end date",
	} {
		if got := userinfo(header, time.UTC); got != want {
			t.Errorf("%s:\n got %s\nwant %s", header, got, want)
		}
	}
}

func TestURLSendsTheUserAgentAndTellsTheProvidersAccount(t *testing.T) {
	var agent string
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		agent = r.UserAgent()
		w.Header().Set("subscription-userinfo", "upload=0; download=1073741824; total=2147483648")
		switch r.URL.Path {
		case "/off":
			http.Error(w, "disabled", http.StatusUnauthorized)
		case "/gone":
			http.Error(w, "gone", http.StatusNotFound)
		case "/v2ray":
			w.Write([]byte("dm1lc3M6Ly9tYWRlLXVw\n"))
		default:
			w.Write([]byte("proxies: [{name: s, type: ss, server: 203.0.113.1, port: 8388, cipher: aes-128-gcm, password: made-up}]\n"))
		}
	}))
	defer provider.Close()

	stdout, stderr, status := run(t, "", "--url", provider.URL+"/sub?token=made-up")
	if status != 0 || len(outbounds(t, stdout)) != 1 || agent != defaultUserAgent {
		t.Errorf("status %d, agent %q, stderr %s", status, agent, stderr)
	}
	if stderr != "subscription: 1.00 GB used of 2.00 GB, 1.00 GB left, the plan has no end date\n" {
		t.Errorf("stderr: %s", stderr)
	}
	run(t, "", "--url", provider.URL, "--user-agent", "made-up/1.0")
	if agent != "made-up/1.0" {
		t.Errorf("agent %q", agent)
	}
	_, stderr, status = run(t, "", "--url", provider.URL+"/off")
	if status != 1 || !strings.Contains(stderr, "401 Unauthorized: the subscription is disabled") {
		t.Errorf("401: status %d, %s", status, stderr)
	}
	_, stderr, status = run(t, "", "--url", provider.URL+"/gone")
	if status != 1 || !strings.Contains(stderr, "the provider answered 404 Not Found") {
		t.Errorf("404: status %d, %s", status, stderr)
	}
	_, stderr, status = run(t, "", "--url", provider.URL+"/v2ray")
	if status != 2 || !strings.Contains(stderr, `Clash's format to the user agent "clash.meta"`) {
		t.Errorf("not Clash's format: status %d, %s", status, stderr)
	}
	// The URL, which holds the token, is not told
	provider.Close()
	_, stderr, status = run(t, "", "--url", provider.URL+"/sub?token=made-up")
	if status != 1 || strings.Contains(stderr, "token") {
		t.Errorf("closed: status %d, %s", status, stderr)
	}
}

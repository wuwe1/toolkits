package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"regexp"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Every test measures through mihomo's direct node against servers on loopback whose rate, delay
// and loss are known: no real node, no internet.

func directNode(t *testing.T) node {
	t.Helper()
	nodes, _, err := parse([]byte(`[{"name": "local", "type": "direct"}]`))
	if err != nil || nodes[0].proxy == nil {
		t.Fatalf("direct node: %v %s", err, nodes[0].problem)
	}
	return nodes[0]
}

// serveAt sends zeros at bytesPerSecond until the request ends.
func serveAt(w http.ResponseWriter, r *http.Request, bytesPerSecond int) {
	w.Header().Set("Content-Type", "application/octet-stream")
	w.WriteHeader(http.StatusOK)
	w.(http.Flusher).Flush()
	start, sent := time.Now(), 0
	chunk := make([]byte, 4096)
	for r.Context().Err() == nil {
		owed := int(time.Since(start).Seconds()*float64(bytesPerSecond)) - sent
		for owed > 0 {
			n := min(owed, len(chunk))
			if _, err := w.Write(chunk[:n]); err != nil {
				return
			}
			sent, owed = sent+n, owed-n
		}
		w.(http.Flusher).Flush()
		time.Sleep(2 * time.Millisecond)
	}
}

// trace says where the request came from, in the lines Cloudflare's /cdn-cgi/trace answers with.
func trace(w http.ResponseWriter, r *http.Request) {
	from, _, _ := net.SplitHostPort(r.RemoteAddr)
	fmt.Fprintf(w, "fl=1f1\nh=%s\nip=%s\nts=1.5\nloc=XX\ntls=off\n", r.Host, from)
}

// site serves /file at the rate rate gives its n-th request (counted from 0) without end,
// /hello after delay, and /trace.
func site(t *testing.T, rate func(n int) int, delay time.Duration) *httptest.Server {
	t.Helper()
	var files atomic.Int32
	mux := http.NewServeMux()
	mux.HandleFunc("/file", func(w http.ResponseWriter, r *http.Request) {
		if bytesPerSecond := rate(int(files.Add(1)) - 1); bytesPerSecond > 0 {
			serveAt(w, r, bytesPerSecond)
		} else {
			http.Error(w, "out of order", http.StatusServiceUnavailable)
		}
	})
	mux.HandleFunc("/hello", func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(delay)
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("/trace", trace)
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return server
}

func always(bytesPerSecond int) func(int) int { return func(int) int { return bytesPerSecond } }

// against measures the servers given with few and small requests, in one round.
func against(web, stun string) options {
	return options{
		params: Params{
			File: web + "/file", DownloadBytes: 64 * 1024, Rounds: 1, Site: web + "/hello", ConnectRequests: 2, LatencyRequests: 2,
			ExitSite: web + "/trace", Stun: stun, UDPRequests: 3,
		},
		timeout: 2 * time.Second, gap: time.Millisecond,
	}
}

var quiet = progress{out: io.Discard}

// stunServer answers binding requests, except each one drop says to lose (counted from 0).
func stunServer(t *testing.T, drop func(i int) bool) netip.AddrPort {
	t.Helper()
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	go func() {
		buf := make([]byte, 2048)
		for i := 0; ; i++ {
			n, from, err := conn.ReadFromUDP(buf)
			if err != nil {
				return
			}
			if n < stunHeader || drop(i) {
				continue
			}
			answer := append([]byte(nil), buf[:stunHeader]...)
			answer[0], answer[1] = 0x01, 0x01
			conn.WriteToUDP(answer, from)
		}
	}()
	return conn.LocalAddr().(*net.UDPAddr).AddrPort()
}

func TestAStunAnswerCarriesItsRequestsTransaction(t *testing.T) {
	id := transaction{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12}
	request := stunRequest(id)
	if len(request) != 20 || request[0] != 0 || request[1] != 1 {
		t.Fatalf("not a binding request: %v", request)
	}
	answer := append([]byte(nil), request...)
	answer[0], answer[1] = 0x01, 0x01
	if got, ok := stunAnswer(answer); !ok || got != id {
		t.Fatalf("answer not read: %v %v", got, ok)
	}
	if _, ok := stunAnswer(request); ok {
		t.Error("a request was taken for an answer")
	}
	if _, ok := stunAnswer(answer[:19]); ok {
		t.Error("a short datagram was taken for an answer")
	}
	answer[4] = 0
	if _, ok := stunAnswer(answer); ok {
		t.Error("an answer without the magic cookie was taken")
	}
}

func TestADownloadsSpeedIsTheRateTheServerSends(t *testing.T) {
	const rate = 2 * mib
	server := site(t, always(rate), 0)
	d, err := download(context.Background(), through(directNode(t).proxy), server.URL+"/file", mib, 5*time.Second, nil)
	if err != nil {
		t.Fatal(err)
	}
	if d.bytes != mib {
		t.Errorf("read %d bytes, not the limit %d", d.bytes, mib)
	}
	if got := d.bytesPerSecond(); got < 0.75*rate || got > 1.25*rate {
		t.Errorf("measured %.0f bytes/s of a server sending %d", got, rate)
	}
}

func TestADownloadOutOfTimeIsStillAMeasurement(t *testing.T) {
	const rate = 200 * 1024
	server := site(t, always(rate), 0)
	d, err := download(context.Background(), through(directNode(t).proxy), server.URL+"/file", 100*mib, 700*time.Millisecond, nil)
	if err != nil {
		t.Fatalf("running out of time with bytes read failed: %v", err)
	}
	if got := d.bytesPerSecond(); got < 0.7*rate || got > 1.3*rate {
		t.Errorf("measured %.0f bytes/s of a server sending %d", got, rate)
	}
}

func TestLatencyIsOneExchangeOnAnOpenConnection(t *testing.T) {
	const delay = 60 * time.Millisecond
	server := site(t, always(0), delay)
	exchanges, err := latency(context.Background(), through(directNode(t).proxy), server.URL+"/hello", 3)
	if err != nil {
		t.Fatal(err)
	}
	if len(exchanges) != 3 {
		t.Fatalf("%d exchanges timed, not 3", len(exchanges))
	}
	for _, got := range exchanges {
		if got < delay || got > delay+100*time.Millisecond {
			t.Errorf("a request took %s against a server answering after %s", got, delay)
		}
	}
}

func TestConnectsAreCountedAndTimedOneNewConnectionEach(t *testing.T) {
	const delay = 40 * time.Millisecond
	server := site(t, always(0), delay)
	o := opens(context.Background(), directNode(t).proxy, server.URL+"/hello", 3)
	if o.tried != 3 || len(o.took) != 3 || o.err != nil {
		t.Fatalf("%+v", o)
	}
	for _, got := range o.took {
		if got < delay || got > delay+100*time.Millisecond {
			t.Errorf("a new connection took %s against a server answering after %s", got, delay)
		}
	}
}

func TestTheMedianIsTheMiddleOneOrTheMeanOfTheMiddleTwo(t *testing.T) {
	odd, even := []float64{9, 1, 5}, []float64{9, 1, 5, 3}
	if median(odd) != 5 || median(even) != 4 {
		t.Errorf("%v %v", median(odd), median(even))
	}
	if odd[0] != 9 {
		t.Error("the values were put in another order")
	}
}

func TestTheExitIsWhereTheSiteSeesTheRequestComeFrom(t *testing.T) {
	server := site(t, always(0), 0)
	client := through(directNode(t).proxy)
	e, err := exit(context.Background(), client, server.URL+"/trace")
	if err != nil || e.ip != netip.MustParseAddr("127.0.0.1") || e.country != "XX" {
		t.Errorf("%+v %v", e, err)
	}
	// /hello answers without a body: no ip, no loc
	if _, err := exit(context.Background(), client, server.URL+"/hello"); err == nil || !strings.Contains(err.Error(), "did not say where") {
		t.Errorf("a site that says nothing: %v", err)
	}
	if _, err := exit(context.Background(), client, server.URL+"/file"); err == nil || !strings.Contains(err.Error(), "HTTP 503") {
		t.Errorf("a site out of order: %v", err)
	}
}

func TestSpeedIsTheMedianRoundAndEveryRoundIsKept(t *testing.T) {
	rates := []int{400 * 1024, 1600 * 1024, 800 * 1024}
	server := site(t, func(n int) int { return rates[n] }, 0)
	o := against(server.URL, stunServer(t, func(int) bool { return false }).String())
	o.params.Rounds, o.params.DownloadBytes = 3, 128*1024
	r := measure(context.Background(), []node{directNode(t)}, o, quiet).Results[0]
	if len(r.BytesPerSecondRounds) != 3 || r.BytesPerSecond == nil {
		t.Fatalf("%+v", r)
	}
	for i, rate := range rates {
		if got := *r.BytesPerSecondRounds[i]; got < 0.7*float64(rate) || got > 1.3*float64(rate) {
			t.Errorf("round %d measured %.0f bytes/s of a server sending %d", i+1, got, rate)
		}
	}
	if *r.BytesPerSecond != *r.BytesPerSecondRounds[2] {
		t.Errorf("the speed %.0f is not the median round's %.0f", *r.BytesPerSecond, *r.BytesPerSecondRounds[2])
	}
	if r.DownloadBytes != 3*128*1024 {
		t.Errorf("%d bytes counted over three rounds", r.DownloadBytes)
	}
}

func TestAFailedRoundIsCountedAndTheOthersStillGiveASpeed(t *testing.T) {
	server := site(t, func(n int) int { return []int{mib, 0, mib}[n] }, 0)
	o := against(server.URL, stunServer(t, func(int) bool { return false }).String())
	o.params.Rounds = 3
	report := measure(context.Background(), []node{directNode(t)}, o, quiet)
	r := report.Results[0]
	if len(r.BytesPerSecondRounds) != 3 || r.BytesPerSecondRounds[1] != nil || r.BytesPerSecond == nil || status(report) != 0 {
		t.Fatalf("%+v", r)
	}
	if got := strings.Join(r.Errors, "\n"); !strings.Contains(got, "download: 1 of 3 rounds failed: ") || !strings.Contains(got, "HTTP 503") {
		t.Errorf("errors: %q", got)
	}
}

func TestOnATerminalADownloadsLineShowsItsSpeedSoFarAndElsewhereOnlyItsResult(t *testing.T) {
	const rate = 256 * 1024
	server := site(t, always(rate), 0)
	o := against(server.URL, stunServer(t, func(int) bool { return false }).String())
	// Long enough for the download to say how far it is
	o.params.DownloadBytes = int64(rate * 3 * tickEvery / time.Second)
	for _, live := range []bool{true, false} {
		var out bytes.Buffer
		measure(context.Background(), []node{directNode(t)}, o, progress{out: &out, live: live})
		lines := strings.Split(strings.TrimSpace(out.String()), "\n")
		last := lines[len(lines)-1]
		if !regexp.MustCompile(`download round 1/1, node 1/1: local: \d+ KB/s$`).MatchString(last) {
			t.Errorf("live %v: the last line is %q", live, last)
		}
		if rewrites := strings.Count(out.String(), "\r\x1b[K"); live && rewrites < 2 || !live && rewrites != 0 {
			t.Errorf("live %v: the line was rewritten %d times", live, rewrites)
		}
	}
}

func TestANodeThatCannotBeReachedSaysSoAndIsNotDownloadedFrom(t *testing.T) {
	closed, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	url := "http://" + closed.Addr().String()
	closed.Close()
	_, err = latency(context.Background(), through(directNode(t).proxy), url+"/hello", 1)
	if err == nil {
		t.Fatal("a closed port answered")
	}
	if got := why(err); !strings.HasPrefix(got, "reaching the node: ") || !strings.Contains(got, "refused") || strings.Contains(got, url) {
		t.Errorf("why: %q", got)
	}

	o := against(url, "127.0.0.1:9")
	unreachable := directNode(t)
	report := measure(context.Background(), []node{unreachable}, o, quiet)
	r := report.Results[0]
	if r.BytesPerSecond != nil || r.DownloadBytes != 0 || r.LatencyMs != nil || len(r.Errors) == 0 {
		t.Errorf("%+v", r)
	}
	if status(report) != 1 {
		t.Error("no node downloaded, yet the status is 0")
	}
}

func TestUDPCountsTheAnswersThatComeBack(t *testing.T) {
	server := stunServer(t, func(i int) bool { return i%3 == 2 })
	start := time.Now()
	u, err := udp(context.Background(), directNode(t).proxy, server, 9, 5*time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	if u.answered != 6 {
		t.Errorf("%d of 9 answered by a server that loses every third", u.answered)
	}
	if u.roundTrip <= 0 || u.roundTrip > 500*time.Millisecond {
		t.Errorf("round trip %s on loopback", u.roundTrip)
	}
	if waited := time.Since(start); waited < udpGrace {
		t.Errorf("gave the lost answers %s, not %s", waited, udpGrace)
	}
}

func TestUDPStopsWaitingOnceEveryAnswerIsIn(t *testing.T) {
	server := stunServer(t, func(int) bool { return false })
	start := time.Now()
	u, err := udp(context.Background(), directNode(t).proxy, server, 5, 5*time.Millisecond)
	if err != nil || u.answered != 5 {
		t.Fatalf("%+v %v", u, err)
	}
	if waited := time.Since(start); waited > time.Second {
		t.Errorf("waited %s though all answered", waited)
	}
}

func TestTheStunServersNameIsLookedUpThroughANodeAndAnIPIsTakenAsItIs(t *testing.T) {
	at, err := addressOf(context.Background(), "192.0.2.7:3478", nil)
	if err != nil || at != netip.MustParseAddrPort("192.0.2.7:3478") {
		t.Errorf("%v %v", at, err)
	}
	if _, err := addressOf(context.Background(), "stun.example", nil); err == nil {
		t.Error("a server without a port was taken")
	}
	if _, err := addressOf(context.Background(), "stun.example:3478", nil); err == nil || !strings.Contains(err.Error(), "-stun") {
		t.Errorf("with no node to ask: %v", err)
	}
}

func TestInputIsAListOrADocumentWithProxies(t *testing.T) {
	for name, input := range map[string]string{
		"JSON list":     `[{"name":"a","type":"direct"},{"name":"b","type":"direct"}]`,
		"JSON document": `{"proxies":[{"name":"a","type":"direct"},{"name":"b","type":"direct"}],"rules":[]}`,
		"YAML document": "proxies:\n  - {name: a, type: direct}\n  - name: b\n    type: direct\n",
	} {
		nodes, configs, err := parse([]byte(input))
		if err != nil || len(nodes) != 2 || len(configs) != 2 || nodes[0].name != "a" || nodes[1].proxy == nil {
			t.Errorf("%s: %+v %v", name, nodes, err)
		}
	}
	for name, input := range map[string]string{
		"no list":       `{"rules":[]}`,
		"empty":         `[]`,
		"not YAML":      "\t{",
		"nameless":      `[{"type":"direct"}]`,
		"named twice":   `[{"name":"a","type":"direct"},{"name":"a","type":"direct"}]`,
		"not a mapping": `["a"]`,
	} {
		if _, _, err := parse([]byte(input)); err == nil {
			t.Errorf("%s was taken", name)
		}
	}
}

func TestANodeMihomoCannotBuildStaysInTheReportWithItsProblem(t *testing.T) {
	nodes, _, err := parse([]byte(`[{"name":"odd","type":"no-such-protocol"},{"name":"ok","type":"direct"}]`))
	if err != nil {
		t.Fatal(err)
	}
	if nodes[0].proxy != nil || !strings.HasPrefix(nodes[0].problem, "configuration: ") || nodes[1].proxy == nil {
		t.Fatalf("%+v", nodes)
	}
	server := site(t, always(mib), 0)
	stun := stunServer(t, func(int) bool { return false })
	o := against(server.URL, stun.String())
	report := measure(context.Background(), nodes, o, quiet)
	odd, ok := report.Results[0], report.Results[1]
	if odd.Name != "odd" || odd.BytesPerSecond != nil || len(odd.Errors) != 1 {
		t.Errorf("odd: %+v", odd)
	}
	if ok.BytesPerSecond == nil || ok.LatencyMs == nil || ok.LatencyWorstMs == nil || ok.ConnectMs == nil || ok.UDPAnswered == nil || *ok.UDPAnswered != 3 || ok.UDPSent != 3 || len(ok.Errors) != 0 {
		t.Errorf("ok: %+v", ok)
	}
	if ok.ExitIP == nil || *ok.ExitIP != "127.0.0.1" || ok.ExitCountry == nil || *ok.ExitCountry != "XX" || odd.ExitIP != nil {
		t.Errorf("ok: %+v", ok)
	}
	if status(report) != 0 {
		t.Error("a node downloaded, yet the status is 1")
	}
}

func TestDownloadsRunOneAtATime(t *testing.T) {
	var now, most, all atomic.Int32
	mux := http.NewServeMux()
	mux.HandleFunc("/file", func(w http.ResponseWriter, r *http.Request) {
		if n := now.Add(1); n > most.Load() {
			most.Store(n)
		}
		defer now.Add(-1)
		all.Add(1)
		time.Sleep(30 * time.Millisecond)
		w.Write(make([]byte, 1024))
	})
	mux.HandleFunc("/hello", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusNoContent) })
	server := httptest.NewServer(mux)
	defer server.Close()
	nodes, _, err := parse([]byte(`[{"name":"a","type":"direct"},{"name":"b","type":"direct"},{"name":"c","type":"direct"}]`))
	if err != nil {
		t.Fatal(err)
	}
	stun := stunServer(t, func(int) bool { return false })
	o := against(server.URL, stun.String())
	o.params.Rounds = 2
	report := measure(context.Background(), nodes, o, quiet)
	if status(report) != 0 || most.Load() != 1 || all.Load() != 6 {
		t.Errorf("%d downloads, %d at once; %+v", all.Load(), most.Load(), report.Results)
	}
}

func TestAnInterruptedRunKeepsWhatItMeasured(t *testing.T) {
	server := site(t, always(mib), 0)
	stun := stunServer(t, func(int) bool { return false })
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	o := against(server.URL, stun.String())
	report := measure(ctx, []node{directNode(t)}, o, quiet)
	r := report.Results[0]
	if r.BytesPerSecond != nil || len(r.Errors) == 0 || !strings.Contains(strings.Join(r.Errors, " "), "interrupted") {
		t.Errorf("%+v", r)
	}
}

func tableReport() Report {
	f := func(v float64) *float64 { return &v }
	i := func(v int64) *int64 { return &v }
	n := func(v int) *int { return &v }
	str := func(v string) *string { return &v }
	return Report{
		Params: Params{
			File: "https://files.example/a.bin", DownloadBytes: 10 * mib, DownloadMillis: 8000, Rounds: 3, Site: "https://site.example/204", ConnectRequests: 10, LatencyRequests: 10,
			ExitSite: "https://where.example/trace", Stun: "192.0.2.7:3478", UDPRequests: 15,
		},
		Results: []Result{
			{
				Name: "台湾 01", ExitCountry: str("TW"), ExitIP: str("203.0.113.9"), ConnectTried: 10, ConnectAnswered: n(10), BytesPerSecond: f(512 * 1024), BytesPerSecondRounds: []*float64{f(300 * 1024), f(512 * 1024), f(900 * 1024)},
				LatencyMs: i(62), LatencyWorstMs: i(180), ConnectMs: i(310), UDPSent: 15, UDPAnswered: n(12), UDPRoundTripMs: i(71),
			},
			{Name: "dead", ConnectTried: 10, ConnectAnswered: n(0), UDPSent: 15, UDPAnswered: n(0), Errors: []string{"latency: reaching the node: no answer in time"}},
			{
				Name: "JP 2", ExitCountry: str("JP"), ExitIP: str("2001:db8::7"), ConnectTried: 10, ConnectAnswered: n(10), BytesPerSecond: f(8.44 * mib), BytesPerSecondRounds: []*float64{f(8.44 * mib), nil, f(2.5 * mib)},
				LatencyMs: i(48), LatencyWorstMs: i(51), ConnectMs: i(250), Errors: []string{"download: 1 of 3 rounds failed: through the node: no answer in time"},
			},
			{
				Name: "(no proxy)", Baseline: true, ExitCountry: str("CN"), ExitIP: str("198.51.100.4"), ConnectTried: 10, ConnectAnswered: n(10), BytesPerSecond: f(3 * mib), BytesPerSecondRounds: []*float64{f(3 * mib), f(3 * mib), f(3.2 * mib)},
				LatencyMs: i(9), LatencyWorstMs: i(12), ConnectMs: i(30), UDPSent: 15, UDPAnswered: n(15), UDPRoundTripMs: i(8),
			},
		},
	}
}

func TestTheTableRanksByDownloadAfterTheBaselineAndAlignsCJKNames(t *testing.T) {
	want := `download: up to 10 MB or 8s of files.example, one node at a time, 3 rounds: the median, then the slowest and the fastest
connect: 10 requests to site.example, each on a new connection, answered/sent and the median
latency: 10 requests to site.example on one open connection, the median and the worst
exit: the country and address where.example sees
UDP: 15 STUN requests to 192.0.2.7:3478, answered/sent and the median round trip

NODE        EXIT             CONNECT      SPEED     RANGE         LATENCY  WORST  UDP
(no proxy)  CN 198.51.100.4  10/10 30ms   3.0 MB/s  3.0–3.2 MB/s  9ms      12ms   15/15 8ms
JP 2        JP 2001:db8::7   10/10 250ms  8.4 MB/s  2.5–8.4 MB/s  48ms     51ms   -           download: 1 of 3 rounds failed: through the node: no answer in time
台湾 01     TW 203.0.113.9   10/10 310ms  512 KB/s  300–900 KB/s  62ms     180ms  12/15 71ms
dead        -                0/10         -         -             -        -      0/15        latency: reaching the node: no answer in time
`
	if got := table(tableReport()); got != want {
		t.Errorf("got:\n%s\nwant:\n%s", got, want)
	}
}

func TestOneRoundHasNoRangeColumn(t *testing.T) {
	report := tableReport()
	report.Params.Rounds = 1
	want := `download: up to 10 MB or 8s of files.example, one node at a time
connect: 10 requests to site.example, each on a new connection, answered/sent and the median
latency: 10 requests to site.example on one open connection, the median and the worst
exit: the country and address where.example sees
UDP: 15 STUN requests to 192.0.2.7:3478, answered/sent and the median round trip

NODE        EXIT             CONNECT      SPEED     LATENCY  WORST  UDP
(no proxy)  CN 198.51.100.4  10/10 30ms   3.0 MB/s  9ms      12ms   15/15 8ms
JP 2        JP 2001:db8::7   10/10 250ms  8.4 MB/s  48ms     51ms   -           download: 1 of 3 rounds failed: through the node: no answer in time
台湾 01     TW 203.0.113.9   10/10 310ms  512 KB/s  62ms     180ms  12/15 71ms
dead        -                0/10         -         -        -      0/15        latency: reaching the node: no answer in time
`
	if got := table(report); got != want {
		t.Errorf("got:\n%s\nwant:\n%s", got, want)
	}
}

func TestJSONNamesEveryNumberWithItsUnitAndKeepsNullForNotMeasured(t *testing.T) {
	report := Report{Results: []Result{{Name: "a", BytesPerSecondRounds: []*float64{}, Errors: []string{}}}}
	out, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	for _, field := range []string{
		`"download_timeout_ms":0`, `"download_rounds":0`, `"connect_requests":0`, `"latency_requests":0`, `"exit_site":""`, `"udp_requests":0`, `"stun_server":""`,
		`"exit_ip":null`, `"exit_country":null`, `"bytes_per_second":null`, `"bytes_per_second_rounds":[]`,
		`"connect_tried":0`, `"connect_answered":null`, `"latency_ms":null`, `"latency_worst_ms":null`, `"connect_ms":null`, `"udp_answered":null`, `"udp_round_trip_ms":null`,
		`"download_bytes":0`, `"baseline":false`, `"errors":[]`,
	} {
		if !strings.Contains(string(out), field) {
			t.Errorf("no %s in %s", field, out)
		}
	}
}

func TestANodeWithoutUDPInItsConfigurationIsSentNoneAndSaysWhy(t *testing.T) {
	nodes, _, err := parse([]byte(`[{"name":"tcp only","type":"ss","server":"127.0.0.1","port":9,"cipher":"aes-128-gcm","password":"x"},
		{"name":"both","type":"ss","server":"127.0.0.1","port":9,"cipher":"aes-128-gcm","password":"x","udp":true}]`))
	if err != nil || nodes[0].proxy == nil || nodes[1].proxy == nil {
		t.Fatalf("%+v %v", nodes, err)
	}
	if nodes[0].proxy.SupportUDP() || !nodes[1].proxy.SupportUDP() {
		t.Fatal("mihomo no longer reads udp: true as it did")
	}
	stun := stunServer(t, func(int) bool { return false })
	o := against("http://127.0.0.1:9", stun.String())
	r := measure(context.Background(), nodes[:1], o, quiet).Results[0]
	if r.UDPAnswered != nil || r.UDPSent != 0 || !strings.Contains(strings.Join(r.Errors, "\n"), "UDP: not turned on in the node's configuration (udp: true)") {
		t.Errorf("%+v", r)
	}
}

func TestAFakeIPIsRecognized(t *testing.T) {
	for addr, fake := range map[string]bool{"198.18.0.42": true, "198.19.255.1": true, "198.20.0.1": false, "104.16.1.1": false} {
		if fakeIPs.Contains(netip.MustParseAddr(addr)) != fake {
			t.Error(fmt.Sprint(addr, " fake: ", !fake))
		}
	}
}

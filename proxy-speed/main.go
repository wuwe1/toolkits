// proxy-speed measures what each node of a proxy subscription gives: a download's speed, the
// latency of one exchange, and how many UDP datagrams come back.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"sync"
	"syscall"
	"time"

	"github.com/metacubex/mihomo/adapter"
	C "github.com/metacubex/mihomo/constant"
	mihomolog "github.com/metacubex/mihomo/log"
	"gopkg.in/yaml.v3"
)

const usage = `usage: proxy-speed [flags] < proxies

Reads nodes on stdin in the Clash/mihomo format, as YAML or JSON: a list of proxies, or a
document with a proxies list (a subscription as downloaded). Nodes hold passwords, so they are
never taken from the command line.

For each node, and first for the connection without any node (the baseline):
  EXIT     the country and address the internet sees the node's traffic come from.
  SPEED    bytes of the file per second, from the response's headers until the limit or the
           time runs out. Nodes download one at a time, round after round; this is the
           median round. MB is 2^20 bytes.
  RANGE    the slowest and the fastest round.
  CONNECT  ten requests, each on a new connection: how many were answered, and the median
           time of one, from reaching the node to the site's answer.
  LATENCY  one request and its answer on a connection already open through the node: the
           median of ten.
  WORST    the slowest of the ten.
  UDP      STUN requests answered out of those sent, and the median round trip.

A run downloads up to -rounds times -bytes through every node.

Results go to stdout, progress and warnings to stderr. The exit status is 0 when at least one
node downloaded, 1 when none did, 2 when the input or a flag is wrong.

Behind a tunnelling proxy on this machine (a TUN with fake IPs), that proxy must let this
program connect directly, or every node is measured through the proxy's own exit.

flags:
`

type options struct {
	params   Params
	timeout  time.Duration
	gap      time.Duration
	baseline bool
}

// progress says what the run is doing. On a terminal a download's line is rewritten in place
// with its speed so far; elsewhere each download is one line, written when it ends.
type progress struct {
	out  io.Writer
	live bool
}

func (p progress) say(format string, args ...any) { fmt.Fprintf(p.out, format+"\n", args...) }

func (p progress) download(label string) (tick func(downloaded), done func(result string)) {
	if p.live {
		fmt.Fprint(p.out, label)
	}
	tick = func(d downloaded) {
		if p.live {
			v := d.bytesPerSecond()
			fmt.Fprintf(p.out, "\r\x1b[K%s: %s", label, speed(&v))
		}
	}
	done = func(result string) {
		if p.live {
			fmt.Fprint(p.out, "\r\x1b[K")
		}
		fmt.Fprintf(p.out, "%s: %s\n", label, result)
	}
	return tick, done
}

func terminal(f *os.File) bool {
	info, err := f.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0
}

type node struct {
	name     string
	baseline bool
	proxy    C.Proxy
	// Why the node's own configuration cannot be used; proxy is nil then.
	problem string
}

// parse reads the nodes of a proxies list. A node mihomo cannot build stays in the list with
// its problem; a list that is none, or names a node twice, is an error.
func parse(data []byte) ([]node, []map[string]any, error) {
	var doc any
	if err := yaml.Unmarshal(data, &doc); err != nil {
		return nil, nil, fmt.Errorf("stdin is neither YAML nor JSON: %w", err)
	}
	if m, ok := doc.(map[string]any); ok {
		doc = m["proxies"]
	}
	list, ok := doc.([]any)
	if !ok || len(list) == 0 {
		return nil, nil, errors.New("stdin has no proxies: give a list of nodes, or a document with a proxies list")
	}
	seen := map[string]bool{}
	var nodes []node
	var configs []map[string]any
	for i, item := range list {
		config, ok := item.(map[string]any)
		name, _ := config["name"].(string)
		if !ok || name == "" {
			return nil, nil, fmt.Errorf("proxy %d has no name", i+1)
		}
		if seen[name] {
			return nil, nil, fmt.Errorf("two proxies are named %q", name)
		}
		seen[name] = true
		n := node{name: name}
		if proxy, err := adapter.ParseProxy(config); err != nil {
			n.problem = "configuration: " + err.Error()
		} else {
			n.proxy = proxy
		}
		nodes = append(nodes, n)
		configs = append(configs, config)
	}
	return nodes, configs, nil
}

func direct() (node, error) {
	proxy, err := adapter.ParseProxy(map[string]any{"name": "(no proxy)", "type": "direct"})
	return node{name: "(no proxy)", baseline: true, proxy: proxy}, err
}

// A fake-IP tunnel answers every name with an address from here (RFC 2544's benchmark range).
var fakeIPs = netip.MustParsePrefix("198.18.0.0/15")

// tunnelled says so when the system resolves a node's server to a fake IP: this program's
// connections then go wherever the tunnel sends them.
func tunnelled(ctx context.Context, configs []map[string]any) string {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	asked := map[string]bool{}
	for _, config := range configs {
		server, _ := config["server"].(string)
		if _, err := netip.ParseAddr(server); server == "" || err == nil || asked[server] {
			continue
		}
		asked[server] = true
		addrs, _ := net.DefaultResolver.LookupNetIP(ctx, "ip4", server)
		for _, addr := range addrs {
			if fakeIPs.Contains(addr.Unmap()) {
				return fmt.Sprintf("this machine resolves %s to %s, a fake IP of a tunnelling proxy: unless that proxy lets %s connect directly, every node is measured through the proxy's own exit", server, addr, filepath.Base(os.Args[0]))
			}
		}
	}
	return ""
}

func ms(d time.Duration) *int64 {
	v := d.Milliseconds()
	return &v
}

// measure fills one Result per node, in the order given. Latency, exit and UDP run for all
// nodes at once; downloads run one at a time, so that no node shares the line with another.
func measure(ctx context.Context, nodes []node, o options, p progress) Report {
	report := Report{Params: o.params, Results: make([]Result, len(nodes))}
	clients := make([]*http.Client, len(nodes))
	var ask []*http.Client
	for i, n := range nodes {
		report.Results[i] = Result{Name: n.name, Baseline: n.baseline, BytesPerSecondRounds: []*float64{}, Errors: []string{}}
		if n.proxy == nil {
			report.Results[i].Errors = append(report.Results[i].Errors, n.problem)
			continue
		}
		clients[i] = through(n.proxy)
		if !n.baseline {
			ask = append(ask, clients[i])
		}
	}
	// The baseline last: where a proxy is needed, 1.1.1.1 is often out of reach without one
	for i, n := range nodes {
		if n.baseline && clients[i] != nil {
			ask = append(ask, clients[i])
		}
	}

	stun, stunErr := addressOf(ctx, o.params.Stun, ask)
	if stunErr == nil {
		report.Params.Stun = stun.String()
	}

	p.say("connections, latency, exit and UDP of %d nodes...", len(nodes))
	var wg sync.WaitGroup
	slots := make(chan struct{}, 16)
	for i, n := range nodes {
		if n.proxy == nil {
			continue
		}
		wg.Add(1)
		go func(r *Result, n node, client *http.Client) {
			defer wg.Done()
			slots <- struct{}{}
			defer func() { <-slots }()
			c := opens(ctx, n.proxy, o.params.Site, o.params.ConnectRequests)
			answered := len(c.took)
			r.ConnectTried, r.ConnectAnswered = c.tried, &answered
			if answered > 0 {
				r.ConnectMs = ms(median(c.took))
			}
			if c.err != nil {
				r.Errors = append(r.Errors, fmt.Sprintf("connect: %d of %d failed: %s", c.tried-answered, c.tried, why(c.err)))
			}
			if answered > 0 {
				exchanges, err := latency(ctx, client, o.params.Site, o.params.LatencyRequests)
				if len(exchanges) > 0 {
					r.LatencyMs, r.LatencyWorstMs = ms(median(exchanges)), ms(slices.Max(exchanges))
				}
				if err != nil {
					r.Errors = append(r.Errors, "latency: "+why(err))
				}
			}
			// A node that answered nothing has no exit to ask about; the baseline is asked
			// anyway, since the latency site may be blocked where the exit site is not
			if answered > 0 || n.baseline {
				if e, err := exit(ctx, client, o.params.ExitSite); err != nil {
					r.Errors = append(r.Errors, "exit: "+why(err))
				} else {
					ip := e.ip.String()
					r.ExitIP, r.ExitCountry = &ip, &e.country
				}
			}
			if stunErr != nil {
				return
			}
			// As a client would: it sends no UDP to a node whose configuration does not say udp: true
			if !n.proxy.SupportUDP() {
				r.Errors = append(r.Errors, "UDP: not turned on in the node's configuration (udp: true)")
				return
			}
			r.UDPSent = o.params.UDPRequests
			u, err := udp(ctx, n.proxy, stun, o.params.UDPRequests, o.gap)
			var dial *dialError
			if errors.As(err, &dial) || u.answered == 0 && err != nil {
				r.UDPSent = 0
				r.Errors = append(r.Errors, "UDP: "+why(err))
				return
			}
			r.UDPAnswered = &u.answered
			if u.answered > 0 {
				r.UDPRoundTripMs = ms(u.roundTrip)
			}
		}(&report.Results[i], n, clients[i])
	}
	wg.Wait()
	if stunErr != nil {
		p.say("warning: UDP is not measured: %v", stunErr)
	}
	// A download has the node to itself: no connection of the measurements above stays open
	for _, client := range clients {
		if client != nil {
			client.CloseIdleConnections()
		}
	}

	// A node that answered no request downloads nothing either; the baseline is tried anyway,
	// since the latency site may be blocked where the file is not
	var able []int
	for i, n := range nodes {
		if n.proxy != nil && (report.Results[i].ConnectMs != nil || n.baseline) {
			able = append(able, i)
		}
	}
	failed := make([][]string, len(nodes))
	// Round by round, not node by node: what changes on the line during the run then falls on
	// every node alike
	for round := 1; round <= o.params.Rounds; round++ {
		for k, i := range able {
			if ctx.Err() != nil {
				break
			}
			r := &report.Results[i]
			tick, done := p.download(fmt.Sprintf("download round %d/%d, node %d/%d: %s", round, o.params.Rounds, k+1, len(able), r.Name))
			// A new connection per download: none starts with a warm one
			client := through(nodes[i].proxy)
			d, err := download(ctx, client, o.params.File, o.params.DownloadBytes, o.timeout, tick)
			client.CloseIdleConnections()
			r.DownloadBytes += d.bytes
			if err != nil {
				r.BytesPerSecondRounds = append(r.BytesPerSecondRounds, nil)
				failed[i] = append(failed[i], why(err))
				done("failed, " + why(err))
				continue
			}
			v := d.bytesPerSecond()
			r.BytesPerSecondRounds = append(r.BytesPerSecondRounds, &v)
			done(speed(&v))
		}
	}
	for _, i := range able {
		r := &report.Results[i]
		var got []float64
		for _, v := range r.BytesPerSecondRounds {
			if v != nil {
				got = append(got, *v)
			}
		}
		if len(got) > 0 {
			v := median(got)
			r.BytesPerSecond = &v
		}
		switch tried := len(r.BytesPerSecondRounds); {
		case len(failed[i]) == 0:
		case tried == 1:
			r.Errors = append(r.Errors, "download: "+failed[i][0])
		default:
			r.Errors = append(r.Errors, fmt.Sprintf("download: %d of %d rounds failed: %s", len(failed[i]), tried, failed[i][0]))
		}
	}
	return report
}

func status(report Report) int {
	for _, r := range report.Results {
		if !r.Baseline && r.BytesPerSecond != nil {
			return 0
		}
	}
	return 1
}

func main() {
	o := options{gap: 100 * time.Millisecond}
	o.params.LatencyRequests = 10
	megabytes := flag.Int64("bytes", 10, "stop a download after this many MB")
	flag.IntVar(&o.params.ConnectRequests, "connects", 10, "requests per node, each on a new connection")
	flag.IntVar(&o.params.Rounds, "rounds", 3, "download through every node this many times")
	flag.StringVar(&o.params.ExitSite, "exit", "https://www.cloudflare.com/cdn-cgi/trace", "the URL that says where a request came from, as Cloudflare's /cdn-cgi/trace does")
	flag.StringVar(&o.params.File, "file", "https://dl.google.com/chrome/mac/universal/stable/GGRO/googlechrome.dmg", "the file to download")
	flag.DurationVar(&o.timeout, "timeout", 8*time.Second, "stop a download after this long, the connection included")
	flag.StringVar(&o.params.Site, "site", "https://www.gstatic.com/generate_204", "the URL latency is measured to")
	flag.StringVar(&o.params.Stun, "stun", "stun.cloudflare.com:3478", "the STUN server, host:port; an IP skips the lookup through a node")
	flag.IntVar(&o.params.UDPRequests, "requests", 15, "STUN requests per node, 100ms apart")
	flag.BoolVar(&o.baseline, "baseline", true, "also measure the connection without any node")
	asJSON := flag.Bool("json", false, "print the results as JSON")
	flag.Usage = func() {
		fmt.Fprint(flag.CommandLine.Output(), usage)
		flag.PrintDefaults()
	}
	flag.Parse()
	fail := func(format string, args ...any) {
		fmt.Fprintf(os.Stderr, "proxy-speed: "+format+"\n", args...)
		os.Exit(2)
	}
	if flag.NArg() > 0 {
		fail("unexpected argument %q: nodes are read from stdin", flag.Arg(0))
	}
	if *megabytes < 1 || o.timeout <= 0 || o.params.UDPRequests < 1 || o.params.Rounds < 1 || o.params.ConnectRequests < 1 {
		fail("-bytes, -rounds, -timeout, -requests and -connects must be positive")
	}
	o.params.DownloadBytes = *megabytes * mib
	o.params.DownloadMillis = o.timeout.Milliseconds()

	mihomolog.SetLevel(mihomolog.SILENT)
	data, err := io.ReadAll(os.Stdin)
	if err != nil {
		fail("reading stdin: %v", err)
	}
	nodes, configs, err := parse(data)
	if err != nil {
		fail("%v", err)
	}
	if o.baseline {
		base, err := direct()
		if err != nil {
			fail("%v", err)
		}
		nodes = append([]node{base}, nodes...)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if warning := tunnelled(ctx, configs); warning != "" {
		fmt.Fprintln(os.Stderr, "warning: "+warning)
	}
	report := measure(ctx, nodes, o, progress{out: os.Stderr, live: terminal(os.Stderr)})
	if *asJSON {
		out := json.NewEncoder(os.Stdout)
		out.SetIndent("", "  ")
		if err := out.Encode(report); err != nil {
			fail("%v", err)
		}
	} else {
		fmt.Print(table(report))
	}
	if ctx.Err() != nil {
		fmt.Fprintln(os.Stderr, "interrupted: the rows above are what was measured until then")
		os.Exit(130)
	}
	os.Exit(status(report))
}

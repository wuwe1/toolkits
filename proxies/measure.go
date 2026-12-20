package main

import (
	"cmp"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/netip"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	C "github.com/metacubex/mihomo/constant"
)

// One request may take this long before a node counts as not answering.
const requestTimeout = 5 * time.Second

// After the last STUN request, answers still in flight get this long.
const udpGrace = 2 * time.Second

// A download says how far it is this often.
const tickEvery = 200 * time.Millisecond

// median of v; the mean of the middle two when there is no middle one.
func median[T ~int64 | ~float64](v []T) T {
	v = slices.Clone(v)
	slices.Sort(v)
	mid := len(v) / 2
	if len(v)%2 == 0 {
		return (v[mid-1] + v[mid]) / 2
	}
	return v[mid]
}

// dialError is a failure to reach the node itself, before anything went through it.
type dialError struct{ err error }

func (e *dialError) Error() string { return e.err.Error() }
func (e *dialError) Unwrap() error { return e.err }

// through returns a client whose every connection goes through the node, and nowhere else.
func through(node C.Proxy) *http.Client {
	return &http.Client{Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, address string) (net.Conn, error) {
			m := &C.Metadata{NetWork: C.TCP}
			if err := m.SetRemoteAddress(address); err != nil {
				return nil, err
			}
			conn, err := node.DialContext(ctx, m)
			if err != nil {
				return nil, &dialError{err}
			}
			return conn, nil
		},
		// The body's size is what is measured
		DisableCompression: true,
	}}
}

// why says at which step a measurement failed and, in few words, how.
func why(err error) string {
	step := "through the node"
	var dial *dialError
	if errors.As(err, &dial) {
		step = "reaching the node"
		err = dial.err
	}
	var netErr net.Error
	var urlErr *url.Error
	switch {
	case errors.Is(err, context.Canceled):
		return "interrupted"
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &netErr) && netErr.Timeout():
		return step + ": no answer in time"
	case errors.As(err, &urlErr):
		// Without the URL: every row has the same one
		return step + ": " + urlErr.Err.Error()
	}
	return step + ": " + err.Error()
}

// request times one GET of site and its whole answer, and says whether it went on a connection
// already open.
func request(ctx context.Context, client *http.Client, site string) (time.Duration, bool, error) {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	reused := false
	trace := &httptrace.ClientTrace{GotConn: func(i httptrace.GotConnInfo) { reused = i.Reused }}
	req, err := http.NewRequestWithContext(httptrace.WithClientTrace(ctx, trace), http.MethodGet, site, nil)
	if err != nil {
		return 0, false, err
	}
	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		return 0, false, err
	}
	defer resp.Body.Close()
	if _, err := io.Copy(io.Discard, resp.Body); err != nil {
		return 0, false, err
	}
	if resp.StatusCode >= 400 {
		return 0, false, fmt.Errorf("%s answered HTTP %d", req.URL.Host, resp.StatusCode)
	}
	return time.Since(start), reused, nil
}

type opened struct {
	tried int
	// Each answered request: reaching the node, the node reaching the site, TLS, one exchange.
	took []time.Duration
	// The first failure, if any.
	err error
}

// opens makes count requests to site one after another, each on a new connection through node.
// A provider whose relay drops some connections shows here, and nowhere else as clearly.
func opens(ctx context.Context, node C.Proxy, site string, count int) opened {
	var o opened
	for range count {
		if err := ctx.Err(); err != nil {
			o.err = cmp.Or(o.err, err)
			break
		}
		client := through(node)
		took, _, err := request(ctx, client, site)
		client.CloseIdleConnections()
		o.tried++
		if err != nil {
			o.err = cmp.Or(o.err, err)
			continue
		}
		o.took = append(o.took, took)
	}
	return o
}

// latency times count exchanges on one connection, after the request that opens it. What it
// timed before a failure it still returns.
func latency(ctx context.Context, client *http.Client, site string, count int) ([]time.Duration, error) {
	if _, _, err := request(ctx, client, site); err != nil {
		return nil, err
	}
	var exchanges []time.Duration
	for range count {
		took, reused, err := request(ctx, client, site)
		if err != nil {
			return exchanges, err
		}
		if !reused {
			return exchanges, fmt.Errorf("%s closed the connection, so one exchange cannot be timed", site)
		}
		exchanges = append(exchanges, took)
	}
	return exchanges, nil
}

type exitSeen struct {
	ip      netip.Addr
	country string
}

// exit asks site where the request came from. The site answers as Cloudflare's /cdn-cgi/trace
// does: lines of key=value, with ip and loc (a country code) among them.
func exit(ctx context.Context, client *http.Client, site string) (exitSeen, error) {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, site, nil)
	if err != nil {
		return exitSeen{}, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return exitSeen{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return exitSeen{}, fmt.Errorf("%s answered HTTP %d", req.URL.Host, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if err != nil {
		return exitSeen{}, err
	}
	var e exitSeen
	for _, line := range strings.Split(string(body), "\n") {
		switch key, value, _ := strings.Cut(strings.TrimSpace(line), "="); key {
		case "ip":
			e.ip, _ = netip.ParseAddr(value)
		case "loc":
			e.country = value
		}
	}
	if !e.ip.IsValid() || e.country == "" {
		return exitSeen{}, fmt.Errorf("%s did not say where the request came from", req.URL.Host)
	}
	return e, nil
}

type downloaded struct {
	bytes int64
	// From the response's headers to the last byte counted.
	took time.Duration
}

func (d downloaded) bytesPerSecond() float64 { return float64(d.bytes) / d.took.Seconds() }

// download reads up to limit bytes of file, for at most timeout including the connection.
// Running out of time with bytes read is a measurement, not a failure. tick, when given, hears
// how far the download is, every tickEvery.
func download(ctx context.Context, client *http.Client, file string, limit int64, timeout time.Duration, tick func(downloaded)) (downloaded, error) {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, file, nil)
	if err != nil {
		return downloaded{}, err
	}
	req.Header.Set("Range", fmt.Sprintf("bytes=0-%d", limit-1))
	resp, err := client.Do(req)
	if err != nil {
		return downloaded{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return downloaded{}, fmt.Errorf("%s answered HTTP %d", req.URL.Host, resp.StatusCode)
	}
	start := time.Now()
	last := start
	var d downloaded
	buf := make([]byte, 32<<10)
	for err == nil && d.bytes < limit {
		var n int
		n, err = resp.Body.Read(buf[:min(int64(len(buf)), limit-d.bytes)])
		now := time.Now()
		d.bytes, d.took = d.bytes+int64(n), now.Sub(start)
		if tick != nil && now.Sub(last) >= tickEvery {
			tick(d)
			last = now
		}
	}
	if err == io.EOF {
		err = nil
	}
	if d.bytes > 0 && (err == nil || errors.Is(err, context.DeadlineExceeded)) {
		return d, nil
	}
	if err == nil {
		err = errors.New("the file is empty")
	}
	return d, err
}

type udpResult struct {
	answered int
	// Median of the answered requests; zero when none was.
	roundTrip time.Duration
}

// udp sends count STUN requests through the node, gap apart, and counts the answers.
func udp(ctx context.Context, node C.Proxy, server netip.AddrPort, count int, gap time.Duration) (udpResult, error) {
	listen, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	conn, err := node.ListenPacketContext(listen, &C.Metadata{NetWork: C.UDP, DstIP: server.Addr(), DstPort: server.Port()})
	if err != nil {
		return udpResult{}, &dialError{err}
	}
	defer conn.Close()

	var mu sync.Mutex
	sent := make(map[transaction]time.Time, count)
	var trips []time.Duration
	all := make(chan struct{})
	read := make(chan struct{})
	go func() {
		defer close(read)
		buf := make([]byte, 2048)
		for {
			n, _, err := conn.ReadFrom(buf)
			if err != nil {
				return
			}
			id, ok := stunAnswer(buf[:n])
			if !ok {
				continue
			}
			mu.Lock()
			if at, pending := sent[id]; pending {
				delete(sent, id)
				trips = append(trips, time.Since(at))
				if len(trips) == count {
					close(all)
				}
			}
			mu.Unlock()
		}
	}()

	to := net.UDPAddrFromAddrPort(server)
	tick := time.NewTicker(gap)
	defer tick.Stop()
	var failed error
send:
	for i := range count {
		var id transaction
		if _, err := rand.Read(id[:]); err != nil {
			return udpResult{}, err
		}
		mu.Lock()
		sent[id] = time.Now()
		mu.Unlock()
		if _, err := conn.WriteTo(stunRequest(id), to); err != nil {
			failed = err
			break
		}
		if i == count-1 {
			break
		}
		select {
		case <-tick.C:
		case <-ctx.Done():
			failed = ctx.Err()
			break send
		}
	}
	if failed == nil {
		select {
		case <-all:
		case <-time.After(udpGrace):
		case <-ctx.Done():
			failed = ctx.Err()
		}
	}
	conn.Close()
	<-read

	mu.Lock()
	defer mu.Unlock()
	r := udpResult{answered: len(trips)}
	if len(trips) > 0 {
		r.roundTrip = median(trips)
	}
	return r, failed
}

// addressOf finds the STUN server's address by DNS over HTTPS through one of the clients, in
// order. The system's resolver is no use here: behind a fake-IP tunnel it answers with an
// address that means something only on this machine.
func addressOf(ctx context.Context, server string, clients []*http.Client) (netip.AddrPort, error) {
	if at, err := netip.ParseAddrPort(server); err == nil {
		return at, nil
	}
	host, port, err := net.SplitHostPort(server)
	if err != nil {
		return netip.AddrPort{}, fmt.Errorf("-stun %q is not host:port", server)
	}
	if len(clients) == 0 {
		return netip.AddrPort{}, fmt.Errorf("no address for %s (give -stun an IP to skip the lookup): no node to ask", host)
	}
	// Ask all the nodes at once and take the first answer: one dead node, or the whole line,
	// then costs one timeout instead of one per node.
	lookup, cancel := context.WithTimeout(ctx, requestTimeout+2*time.Second)
	defer cancel()
	type answer struct {
		addr netip.Addr
		err  error
	}
	answers := make(chan answer, len(clients))
	for _, client := range clients {
		go func(client *http.Client) {
			addr, err := resolve(lookup, client, host)
			answers <- answer{addr, err}
		}(client)
	}
	var last error
	for range clients {
		select {
		case a := <-answers:
			if a.err == nil {
				return netip.ParseAddrPort(net.JoinHostPort(a.addr.String(), port))
			}
			last = a.err
		case <-lookup.Done():
			if last == nil {
				last = lookup.Err()
			}
			return netip.AddrPort{}, fmt.Errorf("no address for %s (give -stun an IP to skip the lookup): %s", host, why(last))
		}
	}
	return netip.AddrPort{}, fmt.Errorf("no address for %s (give -stun an IP to skip the lookup): %s", host, why(last))
}

func resolve(ctx context.Context, client *http.Client, host string) (netip.Addr, error) {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://1.1.1.1/dns-query?type=A&name="+url.QueryEscape(host), nil)
	if err != nil {
		return netip.Addr{}, err
	}
	req.Header.Set("Accept", "application/dns-json")
	resp, err := client.Do(req)
	if err != nil {
		return netip.Addr{}, err
	}
	defer resp.Body.Close()
	var answer struct {
		Answer []struct {
			Type int
			Data string
		}
	}
	if err := json.NewDecoder(resp.Body).Decode(&answer); err != nil {
		return netip.Addr{}, err
	}
	for _, a := range answer.Answer {
		if addr, err := netip.ParseAddr(a.Data); a.Type == 1 && err == nil {
			return addr, nil
		}
	}
	return netip.Addr{}, fmt.Errorf("%s has no A record", host)
}

package main

import (
	"fmt"
	"net/url"
	"slices"
	"sort"
	"strings"
)

// Result is one node's row. A nil number was not measured; Errors says why.
type Result struct {
	Name string `json:"name"`
	// The connection without any node: what the line itself gives.
	Baseline bool `json:"baseline"`
	// Where the internet sees the node's traffic come from.
	ExitIP      *string `json:"exit_ip"`
	ExitCountry *string `json:"exit_country"`
	// Requests each on a new connection: how many were made and answered, and the median answer.
	ConnectTried    int    `json:"connect_tried"`
	ConnectAnswered *int   `json:"connect_answered"`
	ConnectMs       *int64 `json:"connect_ms"`
	// The median and the slowest of the exchanges on the open connection.
	LatencyMs      *int64 `json:"latency_ms"`
	LatencyWorstMs *int64 `json:"latency_worst_ms"`
	// The median of the rounds that downloaded.
	BytesPerSecond *float64 `json:"bytes_per_second"`
	// Every round in the order run; null for one that failed.
	BytesPerSecondRounds []*float64 `json:"bytes_per_second_rounds"`
	// Of all rounds together.
	DownloadBytes  int64    `json:"download_bytes"`
	UDPSent        int      `json:"udp_sent"`
	UDPAnswered    *int     `json:"udp_answered"`
	UDPRoundTripMs *int64   `json:"udp_round_trip_ms"`
	Errors         []string `json:"errors"`
}

// Params is what a run measured with: two runs compare only when these agree.
type Params struct {
	File            string `json:"file"`
	DownloadBytes   int64  `json:"download_bytes"`
	DownloadMillis  int64  `json:"download_timeout_ms"`
	Rounds          int    `json:"download_rounds"`
	Site            string `json:"latency_site"`
	ConnectRequests int    `json:"connect_requests"`
	LatencyRequests int    `json:"latency_requests"`
	ExitSite        string `json:"exit_site"`
	Stun            string `json:"stun_server"`
	UDPRequests     int    `json:"udp_requests"`
}

type Report struct {
	Params  Params   `json:"params"`
	Results []Result `json:"results"`
}

const mib = 1 << 20

func host(raw string) string {
	if u, err := url.Parse(raw); err == nil && u.Host != "" {
		return u.Host
	}
	return raw
}

func (p Params) String() string {
	rounds := ""
	if p.Rounds > 1 {
		rounds = fmt.Sprintf(", %d rounds: the median, then the slowest and the fastest", p.Rounds)
	}
	return fmt.Sprintf(
		"download: up to %d MB or %gs of %s, one node at a time%s\n"+
			"connect: %d requests to %s, each on a new connection, answered/sent and the median\n"+
			"latency: %d requests to %s on one open connection, the median and the worst\n"+
			"exit: the country and address %s sees\n"+
			"UDP: %d STUN requests to %s, answered/sent and the median round trip",
		p.DownloadBytes/mib, float64(p.DownloadMillis)/1000, host(p.File), rounds,
		p.ConnectRequests, host(p.Site), p.LatencyRequests, host(p.Site), host(p.ExitSite), p.UDPRequests, p.Stun,
	)
}

func speed(bytesPerSecond *float64) string {
	switch {
	case bytesPerSecond == nil:
		return "-"
	case *bytesPerSecond >= mib:
		return fmt.Sprintf("%.1f MB/s", *bytesPerSecond/mib)
	default:
		return fmt.Sprintf("%.0f KB/s", *bytesPerSecond/1024)
	}
}

// spread is the slowest and the fastest of the rounds that downloaded, when there are two.
func spread(rounds []*float64) string {
	var got []float64
	for _, v := range rounds {
		if v != nil {
			got = append(got, *v)
		}
	}
	if len(got) < 2 {
		return "-"
	}
	low, high := slices.Min(got), slices.Max(got)
	if high >= mib {
		return fmt.Sprintf("%.1f–%.1f MB/s", low/mib, high/mib)
	}
	return fmt.Sprintf("%.0f–%.0f KB/s", low/1024, high/1024)
}

func exitCell(r Result) string {
	if r.ExitIP == nil || r.ExitCountry == nil {
		return "-"
	}
	return *r.ExitCountry + " " + *r.ExitIP
}

func millis(ms *int64) string {
	if ms == nil {
		return "-"
	}
	return fmt.Sprintf("%dms", *ms)
}

// share is answered/sent and the median time of the answered ones.
func share(answered *int, sent int, median *int64) string {
	if answered == nil {
		return "-"
	}
	cell := fmt.Sprintf("%d/%d", *answered, sent)
	if median != nil {
		cell += " " + millis(median)
	}
	return cell
}

// width counts terminal cells: a CJK character takes two.
func width(s string) int {
	n := 0
	for _, r := range s {
		n++
		if r >= 0x1100 && (r <= 0x115f || r >= 0x2e80 && r <= 0xa4cf || r >= 0xac00 && r <= 0xd7a3 ||
			r >= 0xf900 && r <= 0xfaff || r >= 0xfe30 && r <= 0xfe4f || r >= 0xff00 && r <= 0xff60 || r >= 0xffe0 && r <= 0xffe6) {
			n++
		}
	}
	return n
}

// ranked puts the baseline first, then the fastest download; a node without one goes last.
func ranked(results []Result) []Result {
	out := append([]Result(nil), results...)
	rank := func(r Result) float64 {
		if r.BytesPerSecond == nil {
			return -1
		}
		return *r.BytesPerSecond
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Baseline != out[j].Baseline {
			return out[i].Baseline
		}
		return rank(out[i]) > rank(out[j])
	})
	return out
}

func table(report Report) string {
	// One round has no slowest and fastest
	several := report.Params.Rounds > 1
	row := func(name, exit, connect, speed, spread string, rest ...string) []string {
		cells := []string{name, exit, connect, speed}
		if several {
			cells = append(cells, spread)
		}
		return append(cells, rest...)
	}
	rows := [][]string{row("NODE", "EXIT", "CONNECT", "SPEED", "RANGE", "LATENCY", "WORST", "UDP", "")}
	for _, r := range ranked(report.Results) {
		rows = append(rows, row(
			r.Name, exitCell(r), share(r.ConnectAnswered, r.ConnectTried, r.ConnectMs), speed(r.BytesPerSecond), spread(r.BytesPerSecondRounds),
			millis(r.LatencyMs), millis(r.LatencyWorstMs), share(r.UDPAnswered, r.UDPSent, r.UDPRoundTripMs), strings.Join(r.Errors, "; "),
		))
	}
	widths := make([]int, len(rows[0]))
	for _, row := range rows {
		for i, cell := range row {
			widths[i] = max(widths[i], width(cell))
		}
	}
	var b strings.Builder
	b.WriteString(report.Params.String())
	b.WriteString("\n\n")
	for _, row := range rows {
		var line strings.Builder
		for i, cell := range row {
			line.WriteString(cell)
			if i < len(row)-1 {
				line.WriteString(strings.Repeat(" ", widths[i]-width(cell)+2))
			}
		}
		b.WriteString(strings.TrimRight(line.String(), " "))
		b.WriteByte('\n')
	}
	return b.String()
}

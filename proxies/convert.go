package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

const convertUsage = `usage: proxies convert [flags] <file | ->
       proxies convert [flags] -url <subscription>

Prints the nodes of a Clash/mihomo subscription as sing-box outbounds (sing-box 1.12 and
later): a JSON array on stdout, each outbound tagged with its node's name. The types converted:
` + "  %s" + `
A node of another type, or with an option sing-box cannot have, is left out with a line on
stderr; so is each option that is ignored, with the nodes that set it.

With -url, the provider's account of the subscription goes to stderr when it gives one: traffic
used, the total and when the plan ends (GB is 2^30 bytes). Providers answer by the user agent:
some send Clash's format only to a client they know.

The exit status is 0 when a node was converted, 1 when none was or the provider refused, 2 when
the input or a flag is wrong.

flags:
`

// What Clash Meta clients send: providers that tell clients apart give it mihomo's types
const defaultUserAgent = "clash.meta"

const redacted = "REDACTED"

func convertCommand(args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	fs := flag.NewFlagSet("proxies convert", flag.ContinueOnError)
	fs.SetOutput(stderr)
	address := fs.String("url", "", "download the subscription from this URL")
	userAgent := fs.String("user-agent", defaultUserAgent, "the User-Agent to download with")
	only := fs.String("type", "", "convert only nodes of these types, separated by commas (mihomo's names: ss,anytls)")
	redact := fs.Bool("redact", false, `print every password and UUID as "`+redacted+`"`)
	fs.Usage = func() {
		fmt.Fprintf(fs.Output(), convertUsage, strings.Join(supportedTypes(), ", "))
		fs.PrintDefaults()
	}
	fail := func(format string, args ...any) int {
		fmt.Fprintf(stderr, "proxies convert: "+format+"\n", args...)
		return 2
	}
	// Flags may come after the file too
	var files []string
	for {
		if err := fs.Parse(args); err != nil {
			if errors.Is(err, flag.ErrHelp) {
				return 0
			}
			return 2
		}
		if fs.NArg() == 0 {
			break
		}
		files, args = append(files, fs.Arg(0)), fs.Args()[1:]
	}

	var keep map[string]bool
	if *only != "" {
		keep = map[string]bool{}
		for _, t := range strings.Split(*only, ",") {
			t = strings.TrimSpace(t)
			if converters[t] == nil {
				return fail("-type: %q is not one of %s", t, strings.Join(supportedTypes(), ", "))
			}
			keep[t] = true
		}
	}

	var data []byte
	var err error
	switch {
	case *address != "" && len(files) > 0:
		return fail("give a file or -url, not both")
	case *address != "":
		if data, err = fetch(context.Background(), *address, *userAgent, stderr); err != nil {
			fmt.Fprintf(stderr, "proxies convert: %v\n", err)
			return 1
		}
	case len(files) == 1 && files[0] == "-":
		data, err = io.ReadAll(stdin)
	case len(files) == 1:
		data, err = os.ReadFile(files[0])
	case len(files) > 1:
		return fail("one subscription at a time, not %d", len(files))
	default:
		return fail("give a file, - for stdin, or -url")
	}
	if err != nil {
		return fail("%v", err)
	}

	configs, err := proxyList(data)
	if err != nil {
		if *address != "" {
			return fail("%v (does the provider send Clash's format to the user agent %q?)", err, *userAgent)
		}
		return fail("%v", err)
	}
	var doc struct {
		GlobalFingerprint string `yaml:"global-client-fingerprint"`
	}
	_ = yaml.Unmarshal(data, &doc) // a bare list has none
	outbounds := convertNodes(configs, keep, doc.GlobalFingerprint, *redact, stderr)

	out := json.NewEncoder(stdout)
	out.SetIndent("", "  ")
	out.SetEscapeHTML(false)
	if err := out.Encode(outbounds); err != nil {
		fmt.Fprintf(stderr, "proxies convert: %v\n", err)
		return 1
	}
	if len(outbounds) == 0 {
		fmt.Fprintln(stderr, "proxies convert: no node was converted")
		return 1
	}
	return 0
}

// convertNodes converts the nodes of the types kept (all when keep is nil), and tells on stderr
// each node left out and each option ignored.
func convertNodes(configs []map[string]any, keep map[string]bool, globalFingerprint string, redact bool, stderr io.Writer) []outbound {
	outbounds := []outbound{}
	ignoredBy := map[string][]string{}
	for _, config := range configs {
		f := newFields(config)
		name, kind := f.str("name"), f.str("type")
		if keep != nil && !keep[kind] {
			continue
		}
		convert, ok := converters[kind]
		if !ok {
			fmt.Fprintf(stderr, "proxies convert: skipped %q: type %q is not converted\n", name, kind)
			continue
		}
		o, err := convert(f, globalFingerprint)
		switch {
		case err != nil:
		case f.err != nil:
			err = f.err
		case o.Server == "":
			err = errors.New("no server")
		case o.ServerPort == 0 && len(o.ServerPorts) == 0:
			err = errors.New("no port")
		}
		if err != nil {
			fmt.Fprintf(stderr, "proxies convert: skipped %q (%s): %v\n", name, kind, err)
			continue
		}
		for _, key := range f.ignored() {
			ignoredBy[key] = append(ignoredBy[key], name)
		}
		if redact {
			if o.Password != "" {
				o.Password = redacted
			}
			if o.UUID != "" {
				o.UUID = redacted
			}
			if o.Obfs != nil {
				o.Obfs.Password = redacted
			}
		}
		outbounds = append(outbounds, o)
	}
	keys := make([]string, 0, len(ignoredBy))
	for key := range ignoredBy {
		keys = append(keys, key)
	}
	slices.Sort(keys)
	for _, key := range keys {
		names := ignoredBy[key]
		which := strconv.Quote(names[0])
		if len(names) > 1 {
			which += fmt.Sprintf(" and %d more", len(names)-1)
		}
		fmt.Fprintf(stderr, "proxies convert: ignored %s, set in %s\n", key, which)
	}
	return outbounds
}

// fetch downloads a subscription and tells on stderr what the provider says of it.
func fetch(ctx context.Context, address, userAgent string, stderr io.Writer) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, errors.New("-url is not a URL")
	}
	req.Header.Set("User-Agent", userAgent)
	resp, err := (&http.Client{Timeout: 30 * time.Second}).Do(req)
	if err != nil {
		// Without the URL, which holds the subscription's token
		if u, ok := errors.AsType[*url.Error](err); ok {
			err = u.Err
		}
		return nil, fmt.Errorf("downloading the subscription: %w", err)
	}
	defer resp.Body.Close()
	if info := resp.Header.Get("Subscription-Userinfo"); info != "" {
		fmt.Fprintln(stderr, userinfo(info, time.Local))
	}
	switch {
	case resp.StatusCode == http.StatusUnauthorized:
		return nil, errors.New("the provider answered 401 Unauthorized: the subscription is disabled, or its token is not valid")
	case resp.StatusCode < 200 || resp.StatusCode > 299:
		return nil, fmt.Errorf("the provider answered %s", resp.Status)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 64<<20))
	if err != nil {
		return nil, fmt.Errorf("downloading the subscription: %w", err)
	}
	return data, nil
}

const gib = 1 << 30

// userinfo tells a subscription-userinfo header, as in
// "upload=1024; download=2048; total=10737418240; expire=1767225600", in words.
func userinfo(header string, loc *time.Location) string {
	values := map[string]float64{}
	for _, part := range strings.Split(header, ";") {
		key, value, _ := strings.Cut(part, "=")
		if v, err := strconv.ParseFloat(strings.TrimSpace(value), 64); err == nil {
			values[strings.ToLower(strings.TrimSpace(key))] = v
		}
	}
	used, total := values["upload"]+values["download"], values["total"]
	s := fmt.Sprintf("subscription: %.2f GB used", used/gib)
	if total > 0 {
		s += fmt.Sprintf(" of %.2f GB, %.2f GB left", total/gib, max(total-used, 0)/gib)
	}
	if expire := values["expire"]; expire > 0 {
		s += ", the plan ends " + time.Unix(int64(expire), 0).In(loc).Format("2006-01-02")
	} else {
		s += ", the plan has no end date"
	}
	return s
}

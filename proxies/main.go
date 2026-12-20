// proxies works on the nodes of a Clash/mihomo subscription: it measures what each gives through
// mihomo itself, or converts them to sing-box outbounds.
package main

import (
	"errors"
	"fmt"
	"os"

	"gopkg.in/yaml.v3"
)

const usage = `usage: proxies <command> [flags]

commands:
  speed    measure each node through mihomo: download speed, latency, UDP answers
  convert  print the nodes as sing-box outbounds
  help     print this

proxies <command> -h prints a command's flags.
`

func main() {
	if len(os.Args) < 2 {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	switch command, args := os.Args[1], os.Args[2:]; command {
	case "speed":
		speedCommand(args)
	case "convert":
		os.Exit(convertCommand(args, os.Stdin, os.Stdout, os.Stderr))
	case "help", "-h", "-help", "--help":
		fmt.Print(usage)
	default:
		fmt.Fprintf(os.Stderr, "proxies: no command %q\n\n%s", command, usage)
		os.Exit(2)
	}
}

// proxyList reads the nodes of a proxies list as mihomo would take them: a list of proxies, or a
// document with a proxies list (a subscription as downloaded), each with a name of its own.
func proxyList(data []byte) ([]map[string]any, error) {
	var doc any
	if err := yaml.Unmarshal(data, &doc); err != nil {
		return nil, fmt.Errorf("the input is neither YAML nor JSON: %w", err)
	}
	if m, ok := doc.(map[string]any); ok {
		doc = m["proxies"]
	}
	list, ok := doc.([]any)
	if !ok || len(list) == 0 {
		return nil, errors.New("the input has no proxies: give a list of nodes, or a document with a proxies list")
	}
	seen := map[string]bool{}
	configs := make([]map[string]any, 0, len(list))
	for i, item := range list {
		config, ok := item.(map[string]any)
		name, _ := config["name"].(string)
		if !ok || name == "" {
			return nil, fmt.Errorf("proxy %d has no name", i+1)
		}
		if seen[name] {
			return nil, fmt.Errorf("two proxies are named %q", name)
		}
		seen[name] = true
		configs = append(configs, config)
	}
	return configs, nil
}

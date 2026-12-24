// Drop serves a directory to the tailnet: every file in it can be read, and anything can be dropped
// into its inbox. It never changes or deletes a file.
package main

import (
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"time"
)

func main() {
	listen := flag.String("listen", "127.0.0.1:7860", "address, or unix:/path for tailscale serve")
	flag.Usage = func() {
		fmt.Fprintln(flag.CommandLine.Output(), "usage: drop [-listen address] directory")
		flag.PrintDefaults()
	}
	flag.Parse()
	if flag.NArg() != 1 {
		flag.Usage()
		os.Exit(2)
	}
	handler, err := newHandler(flag.Arg(0), time.Now)
	if err != nil {
		log.Fatal(err)
	}
	network, address := "tcp", *listen
	if path, ok := strings.CutPrefix(address, "unix:"); ok {
		network, address = "unix", path
		// What a killed process left behind
		if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
			log.Fatal(err)
		}
		handler = fromOtherMachines(handler, net.InterfaceAddrs)
	}
	listener, err := net.Listen(network, address)
	if err != nil {
		log.Fatal(err)
	}
	if network == "unix" {
		// tailscaled is root; nobody else on the machine is to come in this way
		if err := os.Chmod(address, 0o600); err != nil {
			log.Fatal(err)
		}
	}
	log.Printf("%s on %s", flag.Arg(0), *listen)
	// No read or write timeout: a large file over a slow line takes as long as it takes
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	log.Fatal(server.Serve(listener))
}

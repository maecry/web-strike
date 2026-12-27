// Command server serves the embedded web client stored under generated/webroot.
package main

import (
	"flag"
	"io/fs"
	"log"
	"net/http"
	"strings"

	"webstrike"
)

const placeholderPage = `<!doctype html>
<html><head><meta charset="utf-8"><title>WEB-STRIKE</title></head>
<body><p>WEB-STRIKE booting - build the client into generated/webroot to see the game.</p></body></html>`

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	flag.Parse()

	webroot, err := fs.Sub(webstrike.Generated, "generated/webroot")
	if err != nil {
		log.Fatal(err)
	}

	var root http.Handler = http.FileServer(http.FS(webroot))
	if _, err := fs.Stat(webroot, "index.html"); err != nil {
		// Until the built client is copied into generated/webroot, serve a placeholder page.
		root = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte(placeholderPage))
		})
	}

	host := *addr
	if strings.HasPrefix(host, ":") {
		host = "localhost" + host
	}
	log.Printf("web-strike listening on http://%s", host)
	log.Fatal(http.ListenAndServe(*addr, root))
}

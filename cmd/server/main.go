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

func serveEmbedded(name string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		data, err := fs.ReadFile(webstrike.Generated, name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = w.Write(data)
	}
}

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	flag.Parse()

	webroot, err := fs.Sub(webstrike.Generated, "generated/webroot")
	if err != nil {
		log.Fatal(err)
	}
	assets, err := fs.Sub(webstrike.Generated, "generated/assets")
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

	mux := http.NewServeMux()
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_, _ = w.Write([]byte(`{"ok":true}`))
	})
	mux.HandleFunc("/api/manifest", serveEmbedded("generated/assets/manifest.json"))
	mux.HandleFunc("/api/weapons", serveEmbedded("generated/data/weapons.json"))
	mux.Handle("/assets/", http.StripPrefix("/assets/", http.FileServer(http.FS(assets))))
	mux.Handle("/", root)

	host := *addr
	if strings.HasPrefix(host, ":") {
		host = "localhost" + host
	}
	log.Printf("web-strike listening on http://%s", host)
	log.Fatal(http.ListenAndServe(*addr, mux))
}

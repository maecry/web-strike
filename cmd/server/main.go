// Command server serves the embedded web client, generated assets and the
// Web-Strike game/WebSocket server on a single TCP port.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"webstrike"
	"webstrike/internal/lobby"
)

const prepareFix = `powershell -ExecutionPolicy Bypass -File scripts/prepare.ps1 -SourceDir "<SOURCE_GAME_DIR>"`

func main() {
	addr := flag.String("addr", ":8080", "listen address")
	seed := flag.Int64("seed", 1, "simulation RNG seed")
	flag.Parse()

	if err := run(*addr, *seed); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(addr string, seed int64) error {
	if err := webstrike.ValidateGenerated(webstrike.Generated); err != nil {
		return fmt.Errorf("missing generated assets: %v\nRun: %s\nPowerShell 7: pwsh -File scripts/prepare.ps1 -SourceDir \"<SOURCE_GAME_DIR>\"", err, prepareFix)
	}
	weaponsJSON, err := fs.ReadFile(webstrike.Generated, "generated/data/weapons.json")
	if err != nil {
		return err
	}
	manifestJSON, err := fs.ReadFile(webstrike.Generated, "generated/assets/manifest.json")
	if err != nil {
		return err
	}
	webroot, err := fs.Sub(webstrike.Generated, "generated/webroot")
	if err != nil {
		return err
	}
	assets, err := fs.Sub(webstrike.Generated, "generated/assets")
	if err != nil {
		return err
	}

	maps := make([]lobby.MapSource, 0, len(webstrike.MapIDs))
	for _, id := range webstrike.MapIDs {
		raw, err := fs.ReadFile(webstrike.Generated, "generated/data/maps/"+id+".json")
		if err != nil {
			raw, err = fs.ReadFile(webstrike.MapsFS, "shared/map/"+id+".json")
		}
		if err != nil {
			return fmt.Errorf("embedded map %s: %w", id, err)
		}
		maps = append(maps, lobby.MapSource{ID: id, JSON: raw})
	}

	srv, err := lobby.NewServer(lobby.Config{
		FS:           webroot,
		MapJSON:      webstrike.MapJSON,
		Maps:         maps,
		WeaponsJSON:  weaponsJSON,
		ManifestJSON: manifestJSON,
		FirstTo:      8,
		Seed:         seed,
		TestHooks:    os.Getenv("WEBSTRIKE_TEST_FAST_MATCH") == "1",
	})
	if err != nil {
		return err
	}

	mux := http.NewServeMux()
	mux.Handle("/assets/", filesOnly(http.StripPrefix("/assets/", http.FileServer(http.FS(assets)))))
	mux.Handle("/", srv.Handler())

	ln, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	httpSrv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	printURLs(ln.Addr())

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		if err := srv.Run(ctx); err != nil {
			log.Printf("lobby loop: %v", err)
		}
	}()
	go func() {
		<-ctx.Done()
		shCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(shCtx)
	}()
	if err := httpSrv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

// filesOnly blocks directory listings (trailing slash) and traversal for the
// /assets/ static mount.
func filesOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/") || strings.ContainsAny(r.URL.Path, "\\") || strings.Contains(r.URL.Path, "..") {
			http.NotFound(w, r)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func printURLs(addr net.Addr) {
	port := 8080
	if tcp, ok := addr.(*net.TCPAddr); ok {
		port = tcp.Port
	}
	fmt.Printf("Local: http://localhost:%d\n", port)
	for _, ip := range lanIPv4s() {
		fmt.Printf("LAN: http://%s:%d\n", ip, port)
	}
}

// lanIPv4s lists every non-loopback IPv4 address on interfaces that are up.
func lanIPv4s() []net.IP {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var out []net.IP
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			ipNet, ok := a.(*net.IPNet)
			if !ok {
				continue
			}
			ip4 := ipNet.IP.To4()
			if ip4 == nil || ip4.IsLoopback() || ip4.IsLinkLocalUnicast() {
				continue
			}
			out = append(out, ip4)
		}
	}
	return out
}

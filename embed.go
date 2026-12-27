// Package webstrike embeds the built web client and locally generated assets.
package webstrike

import (
	"embed"
	"fmt"
	"io/fs"
	"strings"
)

// Generated holds the built web client and generated assets/data; generated/ is
// gitignored output that must exist (at least the .keep placeholders) at build time.
//
//go:embed all:generated/webroot all:generated/assets all:generated/data
var Generated embed.FS

// MapJSON is the embedded siesta map, shared by the server, tests and importer.
//
//go:embed shared/map/siesta.json
var MapJSON []byte

// MapsFS embeds every playable map; the server rotates through MapIDs in order.
//
//go:embed shared/map/*.json
var MapsFS embed.FS

// MapIDs is the production map rotation order.
var MapIDs = []string{"siesta", "medina", "zoco"}

// ValidateGenerated checks that fsys (the Generated FS root) holds a real
// built client and the generated data the server needs. It returns an error
// naming the first missing or placeholder file.
func ValidateGenerated(fsys fs.FS) error {
	index, err := fs.ReadFile(fsys, "generated/webroot/index.html")
	if err != nil {
		return fmt.Errorf("generated/webroot/index.html is missing")
	}
	if isPlaceholderIndex(index) {
		return fmt.Errorf("generated/webroot/index.html is still the placeholder page")
	}
	for _, name := range []string{"generated/data/weapons.json", "generated/assets/manifest.json"} {
		if _, err := fs.Stat(fsys, name); err != nil {
			return fmt.Errorf("%s is missing", name)
		}
	}
	return nil
}

func isPlaceholderIndex(b []byte) bool {
	s := strings.TrimSpace(string(b))
	if s == "" {
		return true
	}
	if strings.Contains(s, "WEB-STRIKE booting") || strings.Contains(s, "build the client into generated/webroot") {
		return true
	}
	lower := strings.ToLower(s)
	return !strings.Contains(lower, "<!doctype html") && !strings.Contains(lower, "<html")
}

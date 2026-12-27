// Package webstrike embeds the built web client and locally generated assets.
package webstrike

import "embed"

// Generated holds the built web client and generated assets/data; generated/ is
// gitignored output that must exist (at least the .keep placeholders) at build time.
//
//go:embed all:generated/webroot all:generated/assets all:generated/data
var Generated embed.FS

// MapJSON is the embedded siesta map, shared by the server, tests and importer.
//
//go:embed shared/map/siesta.json
var MapJSON []byte

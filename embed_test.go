package webstrike

import (
	"encoding/json"
	"strings"
	"testing"
	"testing/fstest"
)

func TestGeneratedPlaceholdersExist(t *testing.T) {
	for _, name := range []string{
		"generated/webroot/.keep",
		"generated/assets/.keep",
		"generated/data/.keep",
	} {
		if _, err := Generated.ReadFile(name); err != nil {
			t.Errorf("Generated.ReadFile(%q): %v", name, err)
		}
	}
}

func TestMapJSONEmbedded(t *testing.T) {
	var m struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(MapJSON, &m); err != nil {
		t.Fatalf("MapJSON is not valid JSON: %v", err)
	}
	if m.Name != "siesta" {
		t.Errorf("MapJSON name = %q, want siesta", m.Name)
	}
}

func validGeneratedFS() fstest.MapFS {
	return fstest.MapFS{
		"generated/webroot/index.html":   &fstest.MapFile{Data: []byte("<!doctype html>\n<html><body><div id=\"app\"></div></body></html>")},
		"generated/webroot/static/a.js":  &fstest.MapFile{Data: []byte("console.log(1)")},
		"generated/data/weapons.json":    &fstest.MapFile{Data: []byte(`{"weapons":{}}`)},
		"generated/assets/manifest.json": &fstest.MapFile{Data: []byte(`{"version":1}`)},
	}
}

func TestValidateGenerated(t *testing.T) {
	if err := ValidateGenerated(validGeneratedFS()); err != nil {
		t.Fatalf("valid generated FS rejected: %v", err)
	}

	// The old startup placeholder page (and any non-HTML stub) is rejected.
	for _, placeholder := range []string{
		"<!doctype html><html><body><p>WEB-STRIKE booting - build the client into generated/webroot to see the game.</p></body></html>",
		"   ",
		"not html",
	} {
		fsys := validGeneratedFS()
		fsys["generated/webroot/index.html"].Data = []byte(placeholder)
		if err := ValidateGenerated(fsys); err == nil || !strings.Contains(err.Error(), "placeholder") {
			t.Errorf("placeholder index %q: err = %v, want placeholder error", placeholder, err)
		}
	}

	for _, name := range []string{
		"generated/webroot/index.html",
		"generated/data/weapons.json",
		"generated/assets/manifest.json",
	} {
		fsys := validGeneratedFS()
		delete(fsys, name)
		err := ValidateGenerated(fsys)
		if err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("missing %s: err = %v, want error naming the file", name, err)
		}
	}
}

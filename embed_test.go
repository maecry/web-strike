package webstrike

import (
	"encoding/json"
	"testing"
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

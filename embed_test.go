package webstrike

import "testing"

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

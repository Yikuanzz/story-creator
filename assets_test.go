package main

import "testing"

func TestBundledAssetsExcludeTestPages(t *testing.T) {
	for _, name := range []string{
		"web/index.html", "web/app.js", "web/ai.js", "web/ai-core.mjs", "web/dialog.js", "web/profile.js",
		"web/style.css", "web/empty-crane.png", "web/bird.svg",
	} {
		if _, err := bundledWeb.ReadFile(name); err != nil {
			t.Errorf("missing %s: %v", name, err)
		}
	}
	for _, name := range []string{"web/ai-test.html", "web/ai-test.js", "web/ai-core.test.mjs", "tests/ai-core.test.mjs"} {
		if _, err := bundledWeb.ReadFile(name); err == nil {
			t.Errorf("test asset bundled: %s", name)
		}
	}
}

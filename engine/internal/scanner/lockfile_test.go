package scanner

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDiscoverDependenciesResolvesRelationship(t *testing.T) {
	tests := []struct {
		name  string
		files map[string]string
		want  map[string]string
	}{
		{"npm across workspaces", map[string]string{"package-lock.json": `{"lockfileVersion":3,"packages":{
			"":{"dependencies":{"app":"1.0.0"}},"apps/web":{"devDependencies":{"@tools/kit":"2.0.0"}},
			"node_modules/app":{"version":"1.0.0"},"node_modules/@tools/kit":{"version":"2.0.0"},
			"node_modules/app/node_modules/@tools/kit":{"version":"1.0.0"},"node_modules/ignored":{"link":true,"version":"9.9.9"}
		}}`}, map[string]string{"app@1.0.0": "direct", "@tools/kit@2.0.0": "direct", "@tools/kit@1.0.0": "transitive"}},
		{"legacy shrinkwrap", map[string]string{
			"package.json":        `{"dependencies":{"app":"^1.0.0"}}`,
			"npm-shrinkwrap.json": `{"lockfileVersion":1,"dependencies":{"app":{"version":"1.4.0","dependencies":{"nested":{"version":"2.3.0"}}},"hoisted":{"version":"3.2.0"}}}`,
		}, map[string]string{"app@1.4.0": "direct", "nested@2.3.0": "transitive", "hoisted@3.2.0": "transitive"}},
		{"pnpm importers and scoped packages", map[string]string{"pnpm-lock.yaml": `
lockfileVersion: '9.0'
importers:
  .:
    dependencies:
      pkg:
        specifier: 1.0.0
        version: 1.0.0(something@3.0.0)
      alias:
        specifier: npm:@tools/kit@2.1.0
        version: '@tools/kit@2.1.0'
packages:
  pkg@1.0.0: {}
  '@tools/kit@2.1.0': {}
  something@3.0.0: {}
`}, map[string]string{"pkg@1.0.0": "direct", "@tools/kit@2.1.0": "direct", "something@3.0.0": "transitive"}},
		{"Go require directives and replacements", map[string]string{"go.mod": `
module example.com/check
go 1.27
require (
	example.com/direct v1.1.0
	example.com/indirect v1.0.0 // indirect
	example.com/local v1.0.0
)
replace example.com/direct => example.com/other v1.4.0
replace example.com/direct v1.1.0 => example.com/fork v1.5.0
replace example.com/local => ./local
`}, map[string]string{"example.com/fork@v1.5.0": "direct", "example.com/indirect@v1.0.0": "transitive"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			path := t.TempDir()
			for name, content := range tt.files {
				if err := os.WriteFile(filepath.Join(path, name), []byte(content), 0600); err != nil {
					t.Fatal(err)
				}
			}
			targets, err := DiscoverDependencies(path)
			if err != nil {
				t.Fatal(err)
			}
			if len(targets) != len(tt.want) {
				t.Fatalf("unexpected targets: %+v", targets)
			}
			for _, target := range targets {
				key := target.Package + "@" + target.Version
				if want, found := tt.want[key]; !found || target.Relationship != want {
					t.Errorf("%s has relationship %q, want %q", key, target.Relationship, want)
				}
				if target.Location.Path == "" || target.Ecosystem == "Go" && target.Location.Line < 1 {
					t.Errorf("missing source location for %s: %+v", key, target.Location)
				}
			}
		})
	}
}

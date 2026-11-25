package scanner

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"slices"
	"strings"

	"golang.org/x/mod/modfile"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

func DiscoverDependencies(path string) (_ []contract.Target, err error) {
	root, err := os.OpenRoot(path)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, root.Close()) }()
	dedup := map[[3]string]bool{}
	results := []contract.Target{}
	add := func(ecosystem, name, version string) {
		key := [3]string{ecosystem, name, version}
		if !dependencyName.MatchString(name) || !dependencyVersion.MatchString(version) || dedup[key] {
			return
		}
		dedup[key] = true
		results = append(results, contract.Target{Kind: "dependency", Ecosystem: ecosystem, Package: name, Version: version})
	}
	file, err := readManifest(root, "package-lock.json")
	switch {
	case err == nil:
		var lock struct {
			Packages map[string]struct {
				Name    string `json:"name"`
				Version string `json:"version"`
				Link    bool   `json:"link"`
			} `json:"packages"`
		}
		if err := json.Unmarshal(file, &lock); err != nil {
			return nil, err
		}
		if lock.Packages == nil {
			return nil, errors.New("package-lock.json must use lockfile version 2 or later")
		}
		for key, pkg := range lock.Packages {
			offset := strings.LastIndex(key, "node_modules/")
			if offset < 0 || pkg.Link {
				continue
			}
			name := pkg.Name
			if name == "" {
				name = key[offset+len("node_modules/"):]
			}
			add("npm", name, pkg.Version)
		}
	case !errors.Is(err, fs.ErrNotExist):
		return nil, err
	}
	mod, err := readManifest(root, "go.mod")
	switch {
	case err == nil:
		parsed, err := modfile.Parse("go.mod", mod, nil)
		if err != nil {
			return nil, err
		}
		for _, require := range parsed.Require {
			path, version := require.Mod.Path, require.Mod.Version
			for _, replacement := range parsed.Replace {
				if replacement.Old.Path == path && (replacement.Old.Version == "" || replacement.Old.Version == version) {
					path, version = replacement.New.Path, replacement.New.Version
					break
				}
			}
			add("Go", path, version)
		}
	case !errors.Is(err, fs.ErrNotExist):
		return nil, err
	}
	slices.SortFunc(results, func(a, b contract.Target) int {
		if result := strings.Compare(a.Ecosystem, b.Ecosystem); result != 0 {
			return result
		}
		if result := strings.Compare(a.Package, b.Package); result != 0 {
			return result
		}
		return strings.Compare(a.Version, b.Version)
	})
	return results, nil
}

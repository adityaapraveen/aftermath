package scanner

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path"
	"slices"
	"strings"

	"go.yaml.in/yaml/v3"
	"golang.org/x/mod/modfile"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

type dependencyKey struct{ name, version string }
type addDependency func(ecosystem, name, version, relationship string, location contract.Location)

func DiscoverDependencies(directory string) (_ []contract.Target, err error) {
	root, err := os.OpenRoot(directory)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, root.Close()) }()
	positions := map[[3]string]int{}
	results := []contract.Target{}
	add := func(ecosystem, name, version, relationship string, location contract.Location) {
		if len(version) > 96 || !dependencyName.MatchString(name) || !dependencyVersion.MatchString(version) ||
			strings.Contains(name, "..") || strings.HasPrefix(name, "/") || strings.HasSuffix(name, "/") {
			return
		}
		key := [3]string{ecosystem, name, version}
		item := contract.Target{Kind: "dependency", Ecosystem: ecosystem, Package: name, Version: version,
			Relationship: relationship, Location: location}
		if i, exists := positions[key]; exists {
			if relationship == "direct" && results[i].Relationship != "direct" ||
				relationship == "transitive" && results[i].Relationship == "" {
				results[i] = item
			}
			return
		}
		positions[key] = len(results)
		results = append(results, item)
	}
	if err := discoverNodeLock(root, add); err != nil {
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
			name, version := require.Mod.Path, require.Mod.Version
			location := contract.Location{Path: "go.mod", Line: require.Syntax.Start.Line}
			var selected *modfile.Replace
			for _, replacement := range parsed.Replace {
				if replacement.Old.Path == name && (replacement.Old.Version == "" || replacement.Old.Version == version) {
					selected = replacement
					if replacement.Old.Version != "" {
						break
					}
				}
			}
			if selected != nil {
				name, version = selected.New.Path, selected.New.Version
				location.Line = selected.Syntax.Start.Line
			}
			add("Go", name, version, dependencyRelationship(!require.Indirect), location)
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

type npmManifest struct {
	Dependencies         map[string]string `json:"dependencies"`
	DevDependencies      map[string]string `json:"devDependencies"`
	OptionalDependencies map[string]string `json:"optionalDependencies"`
}
type npmPackage struct {
	npmManifest
	Name    string `json:"name"`
	Version string `json:"version"`
	Link    bool   `json:"link"`
}

func discoverNodeLock(root *os.Root, add addDependency) error {
	for _, filename := range []string{"npm-shrinkwrap.json", "package-lock.json", "pnpm-lock.yaml"} {
		raw, err := readManifest(root, filename)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		location := contract.Location{Path: filename}
		if filename == "pnpm-lock.yaml" {
			return discoverPNPM(raw, location, add)
		}
		return discoverNPM(root, raw, location, add)
	}
	return nil
}

func dependencyRelationship(direct bool) string {
	if direct {
		return "direct"
	}
	return "transitive"
}

func (m npmManifest) directNames(visit func(string)) {
	for _, section := range []map[string]string{m.Dependencies, m.DevDependencies, m.OptionalDependencies} {
		for name := range section {
			visit(name)
		}
	}
}

func discoverNPM(root *os.Root, raw []byte, location contract.Location, add addDependency) error {
	type legacyPackage struct {
		Version      string                     `json:"version"`
		Dependencies map[string]json.RawMessage `json:"dependencies"`
	}
	var lock struct {
		LockfileVersion int                        `json:"lockfileVersion"`
		Packages        map[string]npmPackage      `json:"packages"`
		Dependencies    map[string]json.RawMessage `json:"dependencies"`
	}
	if err := json.Unmarshal(raw, &lock); err != nil {
		return err
	}
	if lock.LockfileVersion == 1 {
		var manifest npmManifest
		rawManifest, err := readManifest(root, "package.json")
		if err == nil {
			if err := json.Unmarshal(rawManifest, &manifest); err != nil {
				return err
			}
		} else if !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		direct := map[string]bool{}
		manifest.directNames(func(name string) { direct[name] = true })
		var visit func(map[string]json.RawMessage, int) error
		visit = func(packages map[string]json.RawMessage, depth int) error {
			if depth > 64 {
				return errors.New("npm v1 dependency tree is too deep")
			}
			for name, data := range packages {
				var pkg legacyPackage
				if err := json.Unmarshal(data, &pkg); err != nil {
					return err
				}
				relationship := dependencyRelationship(depth == 0 && direct[name])
				if depth == 0 && rawManifest == nil {
					relationship = ""
				}
				add("npm", name, pkg.Version, relationship, location)
				if len(pkg.Dependencies) > 0 {
					if err := visit(pkg.Dependencies, depth+1); err != nil {
						return err
					}
				}
			}
			return nil
		}
		return visit(lock.Dependencies, 0)
	}
	if lock.LockfileVersion < 2 || lock.Packages == nil {
		return errors.New("expected an npm lockfile with a package tree")
	}
	direct := map[string]bool{}
	for importer, pkg := range lock.Packages {
		if pkg.Link || importer != "" && !fs.ValidPath(importer) || strings.Contains("/"+importer+"/", "/node_modules/") {
			continue
		}
		pkg.directNames(func(name string) {
			for parent := importer; ; parent = path.Dir(parent) {
				candidate := path.Join(parent, "node_modules", name)
				if _, exists := lock.Packages[candidate]; exists {
					direct[candidate] = true
					break
				}
				if parent == "" || parent == "." {
					break
				}
			}
		})
	}
	for key, pkg := range lock.Packages {
		index := strings.LastIndex("/"+key, "/node_modules/")
		if index < 0 || pkg.Link {
			continue
		}
		name := pkg.Name
		if name == "" {
			name = ("/" + key)[index+len("/node_modules/"):]
		}
		relationship := dependencyRelationship(direct[key])
		if _, hasRoot := lock.Packages[""]; !hasRoot && !direct[key] {
			relationship = ""
		}
		add("npm", name, pkg.Version, relationship, location)
	}
	return nil
}

type pnpmImport map[string]struct {
	Version string `yaml:"version"`
}

func discoverPNPM(raw []byte, location contract.Location, add addDependency) error {
	var lock struct {
		Version   string `yaml:"lockfileVersion"`
		Importers map[string]struct {
			Dependencies         pnpmImport `yaml:"dependencies"`
			DevDependencies      pnpmImport `yaml:"devDependencies"`
			OptionalDependencies pnpmImport `yaml:"optionalDependencies"`
		} `yaml:"importers"`
		Packages map[string]yaml.Node `yaml:"packages"`
	}
	if err := yaml.Unmarshal(raw, &lock); err != nil {
		return err
	}
	if lock.Version != "9.0" {
		return errors.New("expected pnpm lockfile version 9.0")
	}
	direct := map[dependencyKey]bool{}
	for _, importer := range lock.Importers {
		for _, section := range []pnpmImport{importer.Dependencies, importer.DevDependencies, importer.OptionalDependencies} {
			for name, item := range section {
				ref, _, _ := strings.Cut(item.Version, "(")
				if index := strings.LastIndex(ref, "@"); index > 0 {
					name, ref = ref[:index], ref[index+1:]
				}
				direct[dependencyKey{name, ref}] = true
			}
		}
	}
	for name := range lock.Packages {
		key, _, _ := strings.Cut(name, "(")
		index := strings.LastIndex(key, "@")
		if index <= 0 {
			continue
		}
		pkg, version := key[:index], key[index+1:]
		add("npm", pkg, version, dependencyRelationship(direct[dependencyKey{pkg, version}]), location)
	}
	return nil
}

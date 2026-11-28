package scanner

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"regexp"
	"strings"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

var pythonVersion = regexp.MustCompile(`^requires-python\s*=\s*["']\s*==\s*(\d+(?:\.\d+){0,3})(?:\.\*)?["']`)
var dockerImage = regexp.MustCompile(`^(node|python|golang|eclipse-temurin|postgres|mysql|redis|ubuntu|debian):([0-9]+(?:\.[0-9]+){0,3})(?:[-@]|$)`)

func Discover(path string) (_ []contract.Target, err error) {
	root, err := os.OpenRoot(path)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, root.Close()) }()
	var output []contract.Target
	seen := map[[2]string]bool{}
	add := func(product, version, file string, line int) {
		version = strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(version), "="), "v")
		target := contract.Target{Kind: "software", Product: product, Version: version, Location: contract.Location{Path: file, Line: line}}
		if numericVersion.MatchString(version) && !seen[[2]string{product, version}] {
			output = append(output, target)
			seen[[2]string{product, version}] = true
		}
	}
	for _, file := range []string{".nvmrc", "go.mod", "package.json", "pyproject.toml", "Dockerfile"} {
		raw, err := readManifest(root, file)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		switch file {
		case ".nvmrc":
			add("nodejs", string(raw), file, 0)
		case "package.json":
			var pkg struct {
				Engines struct {
					Node string `json:"node"`
				} `json:"engines"`
			}
			if err := json.Unmarshal(raw, &pkg); err != nil {
				return nil, err
			}
			add("nodejs", pkg.Engines.Node, file, 0)
		case "go.mod":
			var version, toolchain string
			for line := range strings.Lines(string(raw)) {
				fields := strings.Fields(line)
				if len(fields) < 2 {
					continue
				}
				switch fields[0] {
				case "go":
					version = fields[1]
				case "toolchain":
					toolchain = strings.TrimPrefix(fields[1], "go")
				}
			}
			if numericVersion.MatchString(toolchain) {
				version = toolchain
			}
			add("go", version, file, 0)
		case "pyproject.toml":
			for i, line := range strings.Split(string(raw), "\n") {
				match := pythonVersion.FindStringSubmatch(strings.TrimSpace(line))
				if len(match) > 0 {
					add("python", match[1], file, i+1)
				}
			}
		case "Dockerfile":
			products := map[string]string{"node": "nodejs", "python": "python", "golang": "go", "eclipse-temurin": "java", "postgres": "postgresql",
				"mysql": "mysql", "redis": "redis", "ubuntu": "ubuntu", "debian": "debian"}
			s := bufio.NewScanner(strings.NewReader(string(raw)))
			for i := 1; s.Scan(); i++ {
				fields := strings.Fields(s.Text())
				if len(fields) < 2 || !strings.EqualFold(fields[0], "FROM") {
					continue
				}
				fields = fields[1:]
				for len(fields) > 0 && strings.HasPrefix(fields[0], "--") {
					fields = fields[1:]
				}
				if len(fields) == 0 {
					continue
				}
				match := dockerImage.FindStringSubmatch(fields[0])
				if len(match) > 0 {
					add(products[match[1]], match[2], file, i)
				}
			}
			if err := s.Err(); err != nil {
				return nil, err
			}
		}
	}
	return output, nil
}

func readManifest(root *os.Root, name string) (_ []byte, err error) {
	const limit = 1 << 20
	info, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > limit {
		return nil, errors.New(name + " must be a regular manifest file under 1 MiB")
	}
	file, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, file.Close()) }()
	data, err := io.ReadAll(io.LimitReader(file, limit+1))
	if len(data) > limit {
		return nil, errors.New(name + " exceeds the manifest limit")
	}
	return data, err
}

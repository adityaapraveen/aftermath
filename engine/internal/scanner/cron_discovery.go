package scanner

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"go.yaml.in/yaml/v3"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

type scheduledExpression struct {
	Cron     string `yaml:"cron" json:"cron"`
	Timezone string `yaml:"timezone" json:"timezone"`
}

func DiscoverCron(path string) (_ []contract.Target, err error) {
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	directory := path
	files := []string{}
	if info.IsDir() {
		entries, err := os.ReadDir(path)
		if err != nil {
			return nil, err
		}
		for _, entry := range entries {
			extension := filepath.Ext(entry.Name())
			if !entry.IsDir() && (extension == ".yaml" || extension == ".yml" || entry.Name() == "crontab") {
				files = append(files, entry.Name())
			}
		}
	} else {
		directory = filepath.Dir(path)
		files = []string{filepath.Base(path)}
	}
	if len(files) > 50 {
		return nil, errors.New("scan at most 50 cron configuration files per directory")
	}
	root, err := os.OpenRoot(directory)
	if err != nil {
		return nil, err
	}
	defer func() { err = errors.Join(err, root.Close()) }()
	results := []contract.Target{}
	add := func(item scheduledExpression, allow bool, file string, line int) {
		if len(strings.Fields(item.Cron)) != 5 {
			return
		}
		if item.Timezone == "" {
			item.Timezone = "UTC"
		}
		zero := 0
		results = append(results, contract.Target{Kind: "cron", Expression: item.Cron, Timezone: item.Timezone, AllowOverlap: &allow,
			DurationMinutes: &zero, Location: contract.Location{Path: filepath.ToSlash(file), Line: line}})
	}
	for _, file := range files {
		raw, err := readManifest(root, file)
		if err != nil {
			return nil, err
		}
		if file == "crontab" || filepath.Ext(file) == "." || filepath.Ext(file) == "" {
			zone := "UTC"
			for i, line := range strings.Split(string(raw), "\n") {
				line = strings.TrimSpace(line)
				if value, yes := strings.CutPrefix(line, "CRON_TZ="); yes {
					zone = strings.Trim(strings.TrimSpace(value), "\"'")
					continue
				}
				fields := strings.Fields(line)
				if len(fields) >= 6 && !strings.HasPrefix(line, "#") && !strings.Contains(fields[0], "=") {
					add(scheduledExpression{Cron: strings.Join(fields[:5], " "), Timezone: zone}, true, file, i+1)
				}
			}
			continue
		}
		if filepath.Ext(file) == ".json" {
			var config struct {
				Crons []scheduledExpression `json:"crons"`
			}
			if err := json.Unmarshal(raw, &config); err != nil {
				return nil, fmt.Errorf("%s: %w", file, err)
			}
			for _, item := range config.Crons {
				add(item, true, file, 0)
			}
			continue
		}
		decoder := yaml.NewDecoder(strings.NewReader(string(raw)))
		for {
			var node yaml.Node
			if err := decoder.Decode(&node); errors.Is(err, io.EOF) {
				break
			} else if err != nil {
				return nil, fmt.Errorf("%s: %w", file, err)
			}
			if len(node.Content) == 0 || node.Content[0].Kind != yaml.MappingNode {
				continue
			}
			var kind string
			if child := yamlField(node.Content[0], "kind"); child != nil {
				kind = child.Value
			}
			if kind == "CronJob" {
				spec := yamlField(node.Content[0], "spec")
				var config struct {
					Schedule    string `yaml:"schedule"`
					Timezone    string `yaml:"timeZone"`
					Concurrency string `yaml:"concurrencyPolicy"`
				}
				if spec != nil {
					if err := spec.Decode(&config); err != nil {
						return nil, fmt.Errorf("%s: %w", file, err)
					}
					add(scheduledExpression{Cron: config.Schedule, Timezone: config.Timezone}, config.Concurrency == "" || config.Concurrency == "Allow", file, spec.Line)
				}
				continue
			}
			if triggers := yamlField(node.Content[0], "on"); triggers != nil {
				if schedule := yamlField(triggers, "schedule"); schedule != nil {
					var values []scheduledExpression
					if err := schedule.Decode(&values); err != nil {
						return nil, fmt.Errorf("%s: %w", file, err)
					}
					for i, value := range values {
						line := schedule.Line
						if i < len(schedule.Content) && schedule.Kind == yaml.SequenceNode {
							line = schedule.Content[i].Line
						}
						add(value, true, file, line)
					}
				}
			}
		}
	}
	return results, nil
}

func yamlField(mapping *yaml.Node, key string) *yaml.Node {
	if mapping.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i < len(mapping.Content); i += 2 {
		if mapping.Content[i].Value == key {
			return mapping.Content[i+1]
		}
	}
	return nil
}

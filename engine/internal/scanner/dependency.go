package scanner

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"golang.org/x/mod/semver"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

var dependencyName = regexp.MustCompile(`^[A-Za-z0-9@._~+/-]{1,214}$`)
var dependencyVersion = regexp.MustCompile(`^v?\d+\.\d+\.\d+(?:[-+][A-Za-z0-9+.-]+)?$`)
var advisoryID = regexp.MustCompile(`^[A-Za-z0-9._-]{1,100}$`)
var githubProject = regexp.MustCompile(`^github\.com/[a-zA-Z0-9-]{1,39}/[a-zA-Z0-9_.-]{1,100}$`)
var githubRepositoryIDPath = regexp.MustCompile(`^/repositories/[1-9][0-9]{0,19}$`)

func scanDependency(ctx context.Context, target contract.Target) (contract.Dependency, error) {
	result, err := observeDependency(ctx, providerHTTP, "https://api.osv.dev/v1/query", "https://registry.npmjs.org", target)
	if err == nil {
		metadataContext, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		result.Upstream = observeDependencyUpstream(metadataContext, providerHTTP, "https://api.deps.dev/v3", "https://api.github.com", target)
	}
	return result, err
}

func observeDependencyUpstream(ctx context.Context, client *http.Client, deps, github string, target contract.Target) *contract.DependencyUpstream {
	version := strings.TrimPrefix(target.Version, "v")
	if target.Ecosystem == "Go" {
		version = "v" + version
	}
	root := deps + "/systems/" + strings.ToUpper(target.Ecosystem) + "/packages/" + url.PathEscape(target.Package)
	var current struct {
		PublishedAt *time.Time `json:"publishedAt"`
		Projects    []struct {
			Type string `json:"relationType"`
			Key  struct {
				ID string `json:"id"`
			} `json:"projectKey"`
		} `json:"relatedProjects"`
	}
	var candidates struct {
		Versions []struct {
			Key struct {
				Version string `json:"version"`
			} `json:"versionKey"`
			Default    bool `json:"isDefault"`
			Deprecated bool `json:"isDeprecated"`
		} `json:"versions"`
	}
	metadata := &contract.DependencyUpstream{}
	if providerJSON(ctx, client, http.MethodGet, root+"/versions/"+url.PathEscape(version), "", "application/json", 256<<10, &current) == nil {
		metadata.PublishedAt = current.PublishedAt
		for _, project := range current.Projects {
			if project.Type == "SOURCE_REPO" && githubProject.MatchString(project.Key.ID) && !strings.HasSuffix(project.Key.ID, "/.") && !strings.HasSuffix(project.Key.ID, "/..") {
				metadata.GitHubRepo = strings.TrimPrefix(project.Key.ID, "github.com/")
				break
			}
		}
	}
	if providerJSON(ctx, client, http.MethodGet, root, "", "application/json", 1<<20, &candidates) == nil {
		for _, candidate := range candidates.Versions {
			canonical := "v" + strings.TrimPrefix(candidate.Key.Version, "v")
			if candidate.Default && !candidate.Deprecated && len(candidate.Key.Version) <= 96 && dependencyVersion.MatchString(candidate.Key.Version) &&
				semver.IsValid(canonical) && semver.Compare(canonical, "v"+strings.TrimPrefix(version, "v")) > 0 {
				metadata.UpgradeVersion = candidate.Key.Version
				break
			}
		}
	}
	if metadata.GitHubRepo != "" {
		var project struct {
			FullName string     `json:"full_name"`
			Archived *bool      `json:"archived"`
			PushedAt *time.Time `json:"pushed_at"`
		}
		err := providerJSON(ctx, client, http.MethodGet, github+"/repos/"+metadata.GitHubRepo, "", "application/vnd.github+json", 128<<10, &project)
		var status *providerStatusError
		if errors.As(err, &status) && (status.status == http.StatusMovedPermanently || status.status == http.StatusPermanentRedirect) {
			origin, originErr := url.Parse(github)
			dest, destErr := url.Parse(status.location)
			if originErr == nil && destErr == nil && origin.Scheme == dest.Scheme && origin.Host == dest.Host && dest.User == nil &&
				dest.RawQuery == "" && !dest.ForceQuery && dest.Fragment == "" && githubRepositoryIDPath.MatchString(dest.EscapedPath()) {
				err = providerJSON(ctx, client, http.MethodGet, github+dest.EscapedPath(), "", "application/vnd.github+json", 128<<10, &project)
			}
		}
		if err == nil {
			metadata.Archived, metadata.LastPushAt = project.Archived, project.PushedAt
			if githubProject.MatchString("github.com/"+project.FullName) && !strings.HasSuffix(project.FullName, "/.") && !strings.HasSuffix(project.FullName, "/..") {
				metadata.GitHubRepo = project.FullName
			}
		}
	}
	if metadata.PublishedAt == nil && metadata.UpgradeVersion == "" && metadata.GitHubRepo == "" {
		return nil
	}
	return metadata
}

func observeDependency(ctx context.Context, client *http.Client, osv, npm string, target contract.Target) (contract.Dependency, error) {
	if (target.Ecosystem != "npm" && target.Ecosystem != "Go") || !dependencyName.MatchString(target.Package) ||
		strings.Contains(target.Package, "..") || strings.HasPrefix(target.Package, "/") || strings.HasSuffix(target.Package, "/") ||
		len(target.Version) > 96 || !dependencyVersion.MatchString(target.Version) {
		return contract.Dependency{}, errors.New("expected a pinned npm or Go dependency")
	}
	version := target.Version
	if target.Ecosystem == "npm" {
		version = strings.TrimPrefix(version, "v")
	}
	if target.Ecosystem == "Go" && !strings.HasPrefix(version, "v") {
		version = "v" + version
	}
	result := contract.Dependency{Kind: "dependency", Advisories: []string{}}
	token := ""
	seen := map[string]bool{}
	for range 3 {
		input := map[string]any{"version": version, "package": map[string]string{"name": target.Package, "ecosystem": target.Ecosystem}}
		if token != "" {
			input["page_token"] = token
		}
		body, err := json.Marshal(input)
		if err != nil {
			return result, err
		}
		var response struct {
			Vulnerabilities []struct {
				ID string `json:"id"`
			} `json:"vulns"`
			Next string `json:"next_page_token"`
		}
		if err := providerJSON(ctx, client, http.MethodPost, osv, string(body), "application/json", 2<<20, &response); err != nil {
			return result, err
		}
		for _, item := range response.Vulnerabilities {
			if !advisoryID.MatchString(item.ID) || seen[item.ID] {
				continue
			}
			seen[item.ID] = true
			if len(result.Advisories) < 30 {
				result.Advisories = append(result.Advisories, item.ID)
			} else {
				result.Truncated = true
			}
		}
		token = response.Next
		if token == "" || result.Truncated {
			break
		}
	}
	result.Truncated = result.Truncated || token != ""
	slices.Sort(result.Advisories)
	if target.Ecosystem == "npm" {
		var metadata struct {
			Deprecated string `json:"deprecated"`
		}
		if err := providerJSON(ctx, client, http.MethodGet, npm+"/"+url.PathEscape(target.Package)+"/"+url.PathEscape(version), "", "application/json", 512<<10, &metadata); err == nil {
			result.Deprecation = Limit(strings.TrimSpace(metadata.Deprecated), 240)
			result.MetadataAvailable = true
		}
	}
	return result, nil
}

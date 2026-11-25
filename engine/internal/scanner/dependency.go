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

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

var dependencyName = regexp.MustCompile(`^[A-Za-z0-9@._~+/-]{1,214}$`)
var dependencyVersion = regexp.MustCompile(`^v?\d+\.\d+\.\d+(?:[-+][A-Za-z0-9+.-]+)?$`)
var advisoryID = regexp.MustCompile(`^[A-Za-z0-9._-]{1,100}$`)

func scanDependency(ctx context.Context, target contract.Target) (contract.Dependency, error) {
	return observeDependency(ctx, providerHTTP, "https://api.osv.dev/v1/query", "https://registry.npmjs.org", target)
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

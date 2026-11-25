package scanner

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

var Products = []string{"nodejs", "python", "go", "java", "postgresql", "mysql", "redis", "ubuntu", "debian", "kubernetes"}
var numericVersion = regexp.MustCompile(`^\d{1,4}(?:\.\d{1,4}){0,3}$`)

type releasePolicy struct {
	Name   string `json:"name"`
	EOL    *bool  `json:"isEol"`
	EOLOn  string `json:"eolFrom"`
	EOAS   *bool  `json:"isEoas"`
	EOASOn string `json:"eoasFrom"`
}

type cachedReleases struct {
	at       time.Time
	releases []releasePolicy
}

type Lifecycle struct {
	mu     sync.Mutex
	cache  map[string]cachedReleases
	client *http.Client
	base   string
}

func NewLifecycle() *Lifecycle {
	const origin = "https://endoflife.date"
	client := &http.Client{
		Timeout: 12 * time.Second,
		CheckRedirect: func(req *http.Request, previous []*http.Request) error {
			if len(previous) >= 3 || req.URL.Scheme != "https" || req.URL.Host != "endoflife.date" ||
				!strings.HasPrefix(req.URL.EscapedPath(), "/api/v1/products/") {
				return errors.New("lifecycle redirect left the allowed source")
			}
			return nil
		},
	}
	return &Lifecycle{cache: make(map[string]cachedReleases), client: client, base: origin}
}

func (l *Lifecycle) Scan(ctx context.Context, product, version string) (contract.Release, error) {
	result := contract.Release{}
	if !slices.Contains(Products, product) || !numericVersion.MatchString(version) {
		return result, errors.New("expected a supported product and a numeric release version")
	}
	l.mu.Lock()
	cached, ok := l.cache[product]
	l.mu.Unlock()
	if !ok || time.Since(cached.at) >= time.Hour {
		fresh, err := l.fetch(ctx, product)
		if err != nil {
			return result, err
		}
		cached = fresh
		l.mu.Lock()
		l.cache[product] = fresh
		l.mu.Unlock()
	}
	var matched *releasePolicy
	for i := range cached.releases {
		cycle := &cached.releases[i]
		if !numericVersion.MatchString(cycle.Name) {
			continue
		}
		if (version == cycle.Name || strings.HasPrefix(version, cycle.Name+".")) &&
			(matched == nil || len(cycle.Name) > len(matched.Name)) {
			matched = cycle
		}
	}
	if matched == nil {
		return result, fmt.Errorf("no supported lifecycle cycle matched %s %s", product, version)
	}
	end, err := policyDate(matched.EOLOn)
	if err != nil {
		return result, err
	}
	activeEnd, err := policyDate(matched.EOASOn)
	if err != nil {
		return result, err
	}
	now := time.Now().UTC()
	return contract.Release{
		Kind: "release", Cycle: matched.Name, SupportKnown: matched.EOL != nil || end != nil,
		SupportEnded:  matched.EOL != nil && *matched.EOL || end != nil && !now.Before(*end),
		SupportEndsAt: end, ActiveSupportKnown: matched.EOAS != nil || activeEnd != nil,
		ActiveSupportEnded:  matched.EOAS != nil && *matched.EOAS || activeEnd != nil && !now.Before(*activeEnd),
		ActiveSupportEndsAt: activeEnd, Source: "https://endoflife.date/" + lifecycleSlug(product), FetchedAt: cached.at,
	}, nil
}

func (l *Lifecycle) fetch(ctx context.Context, product string) (_ cachedReleases, err error) {
	var data struct {
		Result struct {
			Releases []releasePolicy `json:"releases"`
		} `json:"result"`
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, l.base+"/api/v1/products/"+url.PathEscape(lifecycleSlug(product))+"/", nil)
	if err != nil {
		return cachedReleases{}, err
	}
	req.Header.Set("Accept", "application/json")
	res, err := l.client.Do(req)
	if err != nil {
		return cachedReleases{}, fmt.Errorf("lifecycle request failed: %w", err)
	}
	defer func() { err = errors.Join(err, res.Body.Close()) }()
	if res.StatusCode != 200 {
		return cachedReleases{}, fmt.Errorf("lifecycle source returned HTTP %d", res.StatusCode)
	}
	const maxBytes = 1 << 20
	body, err := io.ReadAll(io.LimitReader(res.Body, maxBytes+1))
	if err != nil || len(body) > maxBytes {
		return cachedReleases{}, errors.New("lifecycle response unreadable or oversized")
	}
	if err := json.Unmarshal(body, &data); err != nil || len(data.Result.Releases) == 0 {
		return cachedReleases{}, errors.New("lifecycle response did not include release policies")
	}
	return cachedReleases{at: time.Now().UTC(), releases: data.Result.Releases}, nil
}

func lifecycleSlug(product string) string {
	if product == "java" {
		return "eclipse-temurin"
	}
	return product
}

func policyDate(value string) (*time.Time, error) {
	if value == "" {
		return nil, nil
	}
	stamp, err := time.Parse(time.DateOnly, value)
	if err != nil {
		return nil, errors.New("lifecycle source returned an invalid policy date")
	}
	return &stamp, nil
}

package scanner

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
	"github.com/adityaapraveen/aftermath/engine/internal/security"
)

var recordTypes = []struct {
	name string
	code int
}{
	{"A", 1}, {"AAAA", 28}, {"CNAME", 5}, {"MX", 15}, {"TXT", 16}, {"NS", 2}, {"CAA", 257}, {"SOA", 6},
}

type resolver struct{ name, endpoint string }

var publicResolvers = []resolver{
	{"cloudflare", "https://cloudflare-dns.com/dns-query"}, {"google", "https://dns.google/resolve"},
}

type dnsProviderAnswer struct {
	Name string `json:"name"`
	Type int    `json:"type"`
	TTL  int    `json:"TTL"`
	Data string `json:"data"`
}
type dnsProviderResponse struct {
	Status *int                `json:"Status"`
	AD     bool                `json:"AD"`
	TC     bool                `json:"TC"`
	Answer []dnsProviderAnswer `json:"Answer"`
}

func scanDNS(ctx context.Context, rawHost string) (contract.DNS, error) {
	return observeDNS(ctx, providerHTTP, publicResolvers, rawHost)
}

func observeDNS(ctx context.Context, client *http.Client, resolvers []resolver, rawHost string) (contract.DNS, error) {
	host, err := security.Host(rawHost)
	if err != nil {
		return contract.DNS{}, err
	}
	output := contract.DNS{Kind: "dns", Answers: make([]contract.DNSAnswer, len(resolvers)*len(recordTypes))}
	type result struct {
		index  int
		answer contract.DNSAnswer
	}
	results := make(chan result, len(output.Answers))
	for ri, resolver := range resolvers {
		for ti, record := range recordTypes {
			go func() {
				answer := contract.DNSAnswer{Resolver: resolver.name, Type: record.name, Status: -1, Records: []string{}, Digest: dnsDigest(nil)}
				query := url.Values{"name": {host + "."}, "type": {strconv.Itoa(record.code)}}
				var payload dnsProviderResponse
				err := providerJSON(ctx, client, http.MethodGet, resolver.endpoint+"?"+query.Encode(), "", "application/dns-json", 65536, &payload)
				if err == nil && payload.Status != nil && !payload.TC {
					answer.Status, answer.Authenticated = *payload.Status, payload.AD
					if (record.code == 1 || record.code == 28) && len(payload.Answer) > 0 {
						answer.AliasIssue = aliasIssue(host, payload)
					}
					values := make([]string, 0, min(len(payload.Answer), 2048))
					for _, data := range payload.Answer[:min(len(payload.Answer), 2048)] {
						if data.Type != record.code {
							continue
						}
						value := strings.ToLower(strings.TrimSuffix(data.Name, ".")) + " " + strings.TrimSpace(data.Data)
						values = append(values, value)
						if data.TTL >= 0 && (answer.MinTTL == nil || data.TTL < *answer.MinTTL) {
							ttl := data.TTL
							answer.MinTTL = &ttl
						}
					}
					slices.Sort(values)
					values = slices.Compact(values)
					answer.Count, answer.Digest = len(values), dnsDigest(values)
					if record.code != 16 {
						for _, value := range values[:min(len(values), 4)] {
							answer.Records = append(answer.Records, Limit(value, 220))
						}
					}
				}
				results <- result{index: ri*len(recordTypes) + ti, answer: answer}
			}()
		}
	}
	successful := false
	for range output.Answers {
		result := <-results
		output.Answers[result.index] = result.answer
		successful = successful || result.answer.Status >= 0
	}
	if !successful {
		return contract.DNS{}, errors.New("neither DNS resolver returned usable evidence")
	}
	return output, nil
}

func dnsDigest(values []string) string {
	result := sha256.Sum256([]byte(strings.Join(values, "\n")))
	return hex.EncodeToString(result[:])
}

func aliasIssue(host string, response dnsProviderResponse) string {
	links := map[string]string{}
	for _, item := range response.Answer {
		if item.Type == 5 {
			links[strings.ToLower(strings.TrimSuffix(item.Name, "."))] = strings.ToLower(strings.TrimSuffix(item.Data, "."))
		}
	}
	seen := map[string]bool{}
	for next := host; links[next] != ""; next = links[next] {
		if seen[next] {
			return "cycle"
		}
		seen[next] = true
	}
	if len(seen) > 0 && response.Status != nil && *response.Status == 3 {
		return "dangling"
	}
	return ""
}

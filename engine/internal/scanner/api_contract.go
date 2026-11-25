package scanner

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
	"github.com/adityaapraveen/aftermath/engine/internal/security"
)

var endpointPath = regexp.MustCompile(`^/[A-Za-z0-9/_~.-]{0,199}$`)
var expectedField = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_-]{0,79}$`)

func scanAPI(ctx context.Context, target contract.Target) (contract.API, error) {
	host, err := security.Host(target.Host)
	if err != nil {
		return contract.API{}, err
	}
	addresses, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host+".")
	if err != nil || len(addresses) == 0 {
		return contract.API{}, errors.New("API hostname did not resolve")
	}
	for _, address := range addresses {
		if !security.PublicIP(address) {
			return contract.API{}, errors.New("API hostname resolved to a restricted address")
		}
	}
	client := &http.Client{Timeout: 10 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}
	dialer := &net.Dialer{Timeout: 3 * time.Second}
	transport := &http.Transport{
		TLSClientConfig:     &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12},
		TLSHandshakeTimeout: 5 * time.Second, ResponseHeaderTimeout: 5 * time.Second,
		DisableKeepAlives: true, MaxResponseHeaderBytes: 32 * 1024,
		DialContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			if address != net.JoinHostPort(host, "443") {
				return nil, errors.New("unexpected API request destination")
			}
			var last error
			for _, ip := range addresses[:min(len(addresses), 4)] {
				conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(ip.Unmap().String(), "443"))
				if err == nil {
					return conn, nil
				}
				last = err
			}
			return nil, last
		},
	}
	defer transport.CloseIdleConnections()
	client.Transport = transport
	return observeAPI(ctx, client, "https://"+host, target)
}

func observeAPI(ctx context.Context, client *http.Client, origin string, target contract.Target) (result contract.API, err error) {
	if !endpointPath.MatchString(target.Path) || strings.HasPrefix(target.Path, "//") || slices.Contains(strings.Split(target.Path, "/"), "..") ||
		target.ExpectedStatus < 200 || target.ExpectedStatus > 499 || target.Fields == nil || len(*target.Fields) > 10 {
		return result, errors.New("invalid read-only API contract configuration")
	}
	for _, field := range *target.Fields {
		if !expectedField.MatchString(field.Name) || !slices.Contains([]string{"string", "number", "boolean", "object", "array", "null"}, field.Type) {
			return result, errors.New("invalid expected JSON field")
		}
	}
	endpoint, err := url.JoinPath(origin, target.Path)
	if err != nil {
		return result, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return result, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "Aftermath")
	res, err := client.Do(req)
	if err != nil {
		return result, errors.New("API endpoint could not be read over verified HTTPS")
	}
	defer func() { err = errors.Join(err, res.Body.Close()) }()
	contentType, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	result = contract.API{Kind: "api", Status: res.StatusCode, ContentType: Limit(strings.ToLower(contentType), 140), Shape: "unavailable", Fields: []contract.Field{}}
	if parsed, err := http.ParseTime(res.Header.Get("Sunset")); err == nil {
		stamp := parsed.UTC()
		result.SunsetAt = &stamp
	}
	if raw := res.Header.Get("Deprecation"); strings.HasPrefix(raw, "@") {
		if seconds, err := strconv.ParseInt(raw[1:], 10, 64); err == nil && seconds >= 0 && seconds <= 253402300799 {
			stamp := time.Unix(seconds, 0).UTC()
			result.DeprecatedAt = &stamp
		}
	}
	if contentType != "application/json" && !strings.HasSuffix(contentType, "+json") {
		return result, nil
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, 64*1024+1))
	if err != nil || len(body) > 64*1024 {
		return result, nil
	}
	var value any
	decoder := json.NewDecoder(strings.NewReader(string(body)))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil || !json.Valid(body) {
		return result, nil
	}
	switch value := value.(type) {
	case map[string]any:
		result.Shape = "object"
		for _, field := range *target.Fields {
			kind := "missing"
			if observed, ok := value[field.Name]; ok {
				kind = jsonKind(observed)
			}
			result.Fields = append(result.Fields, contract.Field{Name: field.Name, Type: kind})
		}
	case []any:
		result.Shape = "array"
	default:
		result.Shape = "primitive"
	}
	return result, nil
}

func jsonKind(value any) string {
	switch value.(type) {
	case string:
		return "string"
	case json.Number:
		return "number"
	case bool:
		return "boolean"
	case []any:
		return "array"
	case map[string]any:
		return "object"
	default:
		return "null"
	}
}

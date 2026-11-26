package scanner

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

func TestDNSPreservesDiffEvidenceAndRedactsTXT(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("name") != "edge.example.com." {
			t.Error("missing canonical query name")
		}
		answer := map[string]any{"Status": 0}
		switch r.URL.Query().Get("type") {
		case "1":
			answer["Answer"] = []map[string]any{
				{"name": "edge.example.com.", "type": 5, "TTL": 300, "data": "alias.example.com."},
				{"name": "alias.example.com.", "type": 5, "TTL": 300, "data": "edge.example.com."},
			}
		case "16":
			answer["Answer"] = []map[string]any{{"name": "edge.example.com.", "type": 16, "TTL": 120, "data": "sample-fixture-token"}}
		}
		if err := json.NewEncoder(w).Encode(answer); err != nil {
			t.Error(err)
		}
	}))
	defer server.Close()
	observed, err := observeDNS(t.Context(), server.Client(), []resolver{{"cloudflare", server.URL}, {"google", server.URL}}, "edge.example.com")
	if err != nil || len(observed.Answers) != 16 {
		t.Fatalf("unexpected DNS result: %#v %v", observed, err)
	}
	if observed.Answers[0].AliasIssue != "cycle" {
		t.Fatal("missing cycle")
	}
	if txt := observed.Answers[4]; txt.Count != 1 || len(txt.Records) != 0 || txt.Digest == dnsDigest(nil) {
		t.Fatalf("TXT handling: %#v", txt)
	}
}

func TestDependencyChecksExactVersionAndDeprecation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		payload := map[string]any{"deprecated": "Use a maintained release"}
		if r.Method == http.MethodPost {
			var query struct {
				Version string `json:"version"`
				Package struct {
					Name string `json:"name"`
				} `json:"package"`
			}
			if err := json.NewDecoder(r.Body).Decode(&query); err != nil || query.Version != "1.2.3" || query.Package.Name != "fixture-package" {
				t.Errorf("wrong query: %+v %v", query, err)
			}
			payload = map[string]any{"vulns": []map[string]string{{"id": "TEST-2026-0001"}, {"id": "TEST-2026-0001"}}}
		}
		if err := json.NewEncoder(w).Encode(payload); err != nil {
			t.Error(err)
		}
	}))
	defer server.Close()
	result, err := observeDependency(t.Context(), server.Client(), server.URL, server.URL, contract.Target{Kind: "dependency", Ecosystem: "npm", Package: "fixture-package", Version: "1.2.3"})
	if err != nil || len(result.Advisories) != 1 || !result.MetadataAvailable || !strings.Contains(result.Deprecation, "maintained") {
		t.Fatalf("unexpected dependency evidence: %+v %v", result, err)
	}
}

func TestCronTransitionsAndOverlap(t *testing.T) {
	for _, tc := range []struct {
		name, expression, zone string
		start                  time.Time
		gaps, repeats          int
		overlap                bool
	}{
		{"spring-forward", "30 2 * * *", "America/New_York", time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC), 1, 0, false},
		{"fall-back", "30 1 * * *", "America/New_York", time.Date(2026, 10, 25, 12, 0, 0, 0, time.UTC), 0, 1, false},
		{"overlap", "*/10 * * * *", "UTC", time.Date(2026, 5, 1, 12, 0, 0, 0, time.UTC), 0, 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			duration := 15
			allow := false
			value, err := scanCron(t.Context(), contract.Target{Kind: "cron", Expression: tc.expression, Timezone: tc.zone, DurationMinutes: &duration, AllowOverlap: &allow}, tc.start)
			if err != nil || len(value.Gaps) != tc.gaps || len(value.Repeats) != tc.repeats || (value.OverlapAt != nil) != tc.overlap || len(value.Next) != 8 {
				t.Fatalf("unexpected schedule: %+v %v", value, err)
			}
		})
	}
}

func TestCronRuntimeDeadlineAndFrequency(t *testing.T) {
	now := time.Date(2026, 11, 26, 13, 4, 0, 0, time.UTC)
	duration, allowOverlap := 12, true
	result, err := scanCron(t.Context(), contract.Target{
		Expression: "*/5 * * * *", Timezone: "UTC", DurationMinutes: &duration, AllowOverlap: &allowOverlap,
		MaxRuntimeMinutes: 8, CompletionDeadlineMinutes: 10, MinIntervalMinutes: 6, WindowDays: 1,
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	if result.HorizonDays != 1 || result.OverlapAt != nil || result.RuntimeLimitAt == nil || result.CompletionDeadlineAt == nil || result.FrequencyLimitAt == nil {
		t.Fatalf("unexpected policy evidence: %+v", result)
	}
	if !result.RuntimeLimitAt.Equal(now.Add(9*time.Minute)) || !result.CompletionDeadlineAt.Equal(now.Add(11*time.Minute)) ||
		!result.FrequencyLimitAt.Equal(now.Add(6*time.Minute)) {
		t.Fatalf("incorrect prediction times: %+v", result)
	}
}

func TestDependencyMetadataUsesOnlySourceRepository(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body string
		switch r.URL.Path {
		case "/systems/NPM/packages/@scope/fixture/versions/1.2.3":
			body = `{"publishedAt":"2024-09-01T00:00:00Z","relatedProjects":[{"relationType":"ISSUE_TRACKER","projectKey":{"id":"github.com/incorrect/issues"}},{"relationType":"SOURCE_REPO","projectKey":{"id":"github.com/fixture/project"}}]}`
		case "/systems/NPM/packages/@scope/fixture":
			body = `{"versions":[{"isDefault":false,"versionKey":{"version":"9.0.0"}},{"isDefault":true,"versionKey":{"version":"2.0.0"}}]}`
		case "/repos/fixture/project":
			http.Redirect(w, r, "http://"+r.Host+"/repositories/42", http.StatusMovedPermanently)
			return
		case "/repositories/42":
			body = `{"full_name":"current/project","archived":true,"pushed_at":"2025-09-17T00:00:00Z"}`
		default:
			t.Errorf("unexpected lookup: %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		if _, err := w.Write([]byte(body)); err != nil {
			t.Errorf("write fixture: %v", err)
		}
	}))
	defer server.Close()
	client := server.Client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	metadata := observeDependencyUpstream(t.Context(), client, server.URL, server.URL, contract.Target{Ecosystem: "npm", Package: "@scope/fixture", Version: "1.2.3"})
	if metadata == nil || metadata.GitHubRepo != "current/project" || metadata.UpgradeVersion != "2.0.0" || metadata.PublishedAt == nil ||
		metadata.Archived == nil || !*metadata.Archived || metadata.LastPushAt == nil {
		t.Fatalf("unexpected package metadata: %+v", metadata)
	}
}

func TestResourceGroupsCompareAcrossTimezones(t *testing.T) {
	now := time.Date(2026, 11, 26, 0, 0, 0, 0, time.UTC)
	jobs := []CronJob{
		{Name: "Report", Expression: "0 2 * * *", Timezone: "UTC", DurationMinutes: 40},
		{Name: "Export", Expression: "0 8 * * *", Timezone: "Asia/Kolkata", DurationMinutes: 20},
		{Name: "Cleanup", Expression: "50 2 * * *", Timezone: "UTC", DurationMinutes: 5},
	}
	conflicts, err := CronConflicts(t.Context(), []CronGroup{{Name: "Database", Jobs: jobs}}, now, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(conflicts) != 1 || conflicts[0].FirstJob != "Report" || conflicts[0].OtherJob != "Export" ||
		!conflicts[0].StartAt.Equal(now.Add(150*time.Minute)) || !conflicts[0].EndAt.Equal(now.Add(160*time.Minute)) {
		t.Fatalf("unexpected conflicts: %+v", conflicts)
	}
}

func TestAPIEvidenceCapturesTypesAndNeverValues(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/health" {
			t.Errorf("unexpected API request %s %s", r.Method, r.URL.Path)
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Sunset", "Thu, 31 Dec 2026 00:00:00 GMT")
		w.Header().Set("Deprecation", "@1793404800")
		if err := json.NewEncoder(w).Encode(map[string]any{"status": "sensitive value", "internal": "do not store"}); err != nil {
			t.Error(err)
		}
	}))
	defer server.Close()
	fields := []contract.Field{{Name: "status", Type: "string"}, {Name: "missing_key", Type: "number"}}
	result, err := observeAPI(t.Context(), server.Client(), server.URL, contract.Target{Kind: "api", Path: "/health", Fields: &fields, ExpectedStatus: 200})
	if err != nil || result.Shape != "object" || result.SunsetAt == nil || result.DeprecatedAt == nil || len(result.Fields) != 2 || result.Fields[1].Type != "missing" {
		t.Fatalf("unexpected API observation: %+v %v", result, err)
	}
	raw, _ := json.Marshal(result)
	if strings.Contains(string(raw), "sensitive value") || strings.Contains(string(raw), "do not store") {
		t.Fatalf("API response value was retained: %s", raw)
	}
}

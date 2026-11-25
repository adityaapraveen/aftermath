package runner

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

func TestRunnerRetriesAnAmbiguousResultWithIdenticalBytes(t *testing.T) {
	token := "aft_" + strings.Repeat("a", 64)
	lease := strings.Repeat("b", 64)
	job := "42b222ae-9129-424b-899f-a79bbfdacf8e"
	var uploads atomic.Int32
	var first atomic.Value
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+token {
			t.Error("missing runner authorization")
		}
		if r.URL.Path == jobsPath+"claim" {
			w.Header().Set("Content-Type", "application/json")
			if _, err := io.WriteString(w, `{"version":1,"id":"`+job+`","leaseToken":"`+lease+`","leaseSeconds":90,"target":{"kind":"software","product":"nodejs","version":"22"}}`); err != nil {
				t.Error(err)
			}
			return
		}
		if r.URL.Path != jobsPath+job+"/results" || r.Header.Get("X-Lease-Token") != lease {
			t.Error("missing or mismatched job result fencing")
			w.WriteHeader(400)
			return
		}
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
			w.WriteHeader(400)
			return
		}
		if uploads.Add(1) == 1 {
			first.Store(string(raw))
			w.WriteHeader(503)
			return
		}
		if string(raw) != first.Load() {
			t.Error("retry changed the submitted request body")
		}
		w.WriteHeader(200)
	}))
	defer server.Close()
	runner, err := New(server.URL, token)
	if err != nil {
		t.Fatal(err)
	}
	err = runner.Run(t.Context(), func(_ context.Context, target contract.Target) contract.Report {
		return contract.Report{Version: 1, Detector: "lifecycle", Target: target, ObservedAt: time.Now().UTC(), Outcome: "failed", Error: "fixture"}
	}, Options{Once: true, MaxJobs: 1, Concurrency: 1, Timeout: time.Second, PollInterval: time.Second}, slog.New(slog.DiscardHandler))
	if err != nil || uploads.Load() != 2 {
		t.Fatalf("expected one result retry, got %d uploads and %v", uploads.Load(), err)
	}
}

func TestRunnerRejectsUntrustedAPIOrigins(t *testing.T) {
	for _, origin := range []string{"http://example.com", "https://example.com/path", "https://user@example.com", "https://example.com/?token=x"} {
		if _, err := New(origin, "aft_"+strings.Repeat("a", 64)); err == nil {
			t.Errorf("accepted invalid origin %s", origin)
		}
	}
}

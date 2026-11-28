package runner

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"net/url"
	"regexp"
	"time"

	"github.com/adityaapraveen/aftermath/engine/internal/contract"
)

const runnerPath = "/api/v1/runner/"
const jobsPath = runnerPath + "jobs/"

var (
	tokenPattern = regexp.MustCompile(`^aft_[a-f0-9]{64}$`)
	leasePattern = regexp.MustCompile(`^[a-f0-9]{64}$`)
	idPattern    = regexp.MustCompile(`^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)
)

type Client struct {
	origin string
	token  string
	http   *http.Client
}

func New(origin, token string) (*Client, error) {
	u, err := url.Parse(origin)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Opaque != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" ||
		(u.Path != "" && u.Path != "/") {
		return nil, errors.New("runner API must be an HTTP origin")
	}
	local := u.Hostname() == "127.0.0.1" || u.Hostname() == "::1" || u.Hostname() == "localhost"
	if u.Scheme != "https" && (u.Scheme != "http" || !local) {
		return nil, errors.New("runner API requires HTTPS outside loopback")
	}
	if !tokenPattern.MatchString(token) {
		return nil, errors.New("set AFTERMATH_RUNNER_TOKEN to a valid workspace runner credential")
	}
	return &Client{
		origin: u.Scheme + "://" + u.Host,
		token:  token,
		http: &http.Client{
			Timeout: 5 * time.Second,
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}, nil
}

type Options struct {
	Once         bool
	MaxJobs      int
	Concurrency  int
	Timeout      time.Duration
	PollInterval time.Duration
}

type Session struct {
	ID          string `json:"id"`
	WorkspaceID string `json:"workspaceId"`
}

func (c *Client) Verify(ctx context.Context) (Session, error) {
	res, err := c.send(ctx, http.MethodGet, runnerPath+"session", "", nil, false)
	if err != nil {
		return Session{}, err
	}
	var session Session
	if err := json.Unmarshal(res.body, &session); err != nil || !idPattern.MatchString(session.ID) || !idPattern.MatchString(session.WorkspaceID) {
		return Session{}, errors.New("invalid runner session response")
	}
	return session, nil
}

type scannerFunc func(context.Context, contract.Target) contract.Report

func (c *Client) Run(ctx context.Context, scan scannerFunc, options Options, log *slog.Logger) error {
	if options.Concurrency < 1 || options.Concurrency > 2 || options.MaxJobs < 0 ||
		options.Timeout <= 0 || options.Timeout > 60*time.Second || options.PollInterval < time.Second {
		return errors.New("runner options are out of range")
	}
	if options.MaxJobs > 0 && options.Concurrency != 1 {
		return errors.New("max-jobs requires concurrency 1")
	}

	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	results := make(chan error, options.Concurrency)
	for range options.Concurrency {
		go func() { results <- c.worker(ctx, scan, options, log) }()
	}
	var first error
	for range options.Concurrency {
		err := <-results
		if err != nil && first == nil {
			first = err
			cancel()
		}
	}
	return first
}

func (c *Client) worker(ctx context.Context, scan scannerFunc, options Options, log *slog.Logger) error {
	for count := 0; options.MaxJobs == 0 || count < options.MaxJobs; {
		if ctx.Err() != nil {
			return nil
		}
		response, err := c.request(ctx, "claim", "", nil, true)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return fmt.Errorf("claim job: %w", err)
		}
		if response.status == http.StatusNoContent {
			if options.Once || !wait(ctx, options.PollInterval+time.Duration(rand.IntN(2000))*time.Millisecond) {
				return nil
			}
			continue
		}
		var claim contract.Claim
		if json.Unmarshal(response.body, &claim) != nil || claim.Version != contract.Version ||
			!idPattern.MatchString(claim.ID) || !leasePattern.MatchString(claim.LeaseToken) || claim.LeaseSeconds != 90 {
			return errors.New("server returned an invalid job claim")
		}
		count++
		if err := c.execute(ctx, claim, scan, options.Timeout); err != nil {
			if ctx.Err() != nil {
				return nil
			}
			var status *httpError
			if errors.As(err, &status) && status.code == http.StatusConflict {
				log.Warn("job lease lost", "job_id", claim.ID)
				continue
			}
			return fmt.Errorf("job %s: %w", claim.ID, err)
		}
		log.Info("job result submitted", "job_id", claim.ID, "asset_kind", claim.Target.Kind)
	}
	return nil
}

func (c *Client) execute(ctx context.Context, claim contract.Claim, scan scannerFunc, timeout time.Duration) error {
	jobContext, cancelJob := context.WithCancel(ctx)
	defer cancelJob()
	heartbeatContext, stopHeartbeat := context.WithCancel(jobContext)
	heartbeatDone := make(chan error, 1)
	go func() {
		tick := time.NewTicker(25 * time.Second)
		defer tick.Stop()
		for {
			select {
			case <-heartbeatContext.Done():
				heartbeatDone <- nil
				return
			case <-tick.C:
				if _, err := c.request(heartbeatContext, claim.ID+"/heartbeat", claim.LeaseToken, nil, true); err != nil {
					if heartbeatContext.Err() != nil {
						heartbeatDone <- nil
						return
					}
					heartbeatDone <- err
					cancelJob()
					return
				}
			}
		}
	}()

	scanContext, stopScan := context.WithTimeout(jobContext, timeout)
	report := scan(scanContext, claim.Target)
	stopScan()
	stopHeartbeat()
	if err := <-heartbeatDone; err != nil {
		return fmt.Errorf("heartbeat: %w", err)
	}
	if err := jobContext.Err(); err != nil {
		return err
	}
	raw, err := json.Marshal(report)
	if err != nil {
		return fmt.Errorf("encode result: %w", err)
	}
	_, err = c.request(jobContext, claim.ID+"/results", claim.LeaseToken, raw, true)
	if err != nil {
		return fmt.Errorf("submit result: %w", err)
	}
	return nil
}

type httpError struct{ code int }

func (e *httpError) Error() string { return fmt.Sprintf("API returned HTTP %d", e.code) }

type response struct {
	status int
	body   []byte
}

func (c *Client) request(ctx context.Context, path, lease string, body []byte, retry bool) (response, error) {
	return c.send(ctx, http.MethodPost, jobsPath+path, lease, body, retry)
}

func (c *Client) send(ctx context.Context, method, path, lease string, body []byte, retry bool) (response, error) {
	var last error
	attempts := 1
	if retry {
		attempts = 3
	}
	for attempt := range attempts {
		req, err := http.NewRequestWithContext(ctx, method, c.origin+path, bytes.NewReader(body))
		if err != nil {
			return response{}, err
		}
		req.Header.Set("Authorization", "Bearer "+c.token)
		req.Header.Set("X-Aftermath-Detectors", "tls,lifecycle,dns,dependencies,cron,cron-policy,api,api-lifecycle,credential")
		if lease != "" {
			req.Header.Set("X-Lease-Token", lease)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		res, err := c.http.Do(req)
		if err == nil {
			raw, readErr := io.ReadAll(io.LimitReader(res.Body, 65_537))
			readErr = errors.Join(readErr, res.Body.Close())
			if res.StatusCode >= 200 && res.StatusCode < 300 && readErr == nil && len(raw) <= 65_536 {
				return response{status: res.StatusCode, body: raw}, nil
			}
			err = readErr
			if res.StatusCode < 200 || res.StatusCode >= 300 {
				err = &httpError{code: res.StatusCode}
				if res.StatusCode < 500 && res.StatusCode != http.StatusTooManyRequests {
					return response{}, err
				}
			} else if err == nil {
				err = errors.New("oversized runner API response")
			}
		}
		last = err
		if attempt+1 < attempts && !wait(ctx, time.Duration(1<<attempt)*300*time.Millisecond+time.Duration(rand.IntN(250))*time.Millisecond) {
			return response{}, ctx.Err()
		}
	}
	return response{}, last
}

func wait(ctx context.Context, duration time.Duration) bool {
	timer := time.NewTimer(duration)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

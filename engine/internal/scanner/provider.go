package scanner

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

var providerHTTP = &http.Client{
	Timeout:       8 * time.Second,
	CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
}

type providerStatusError struct {
	status   int
	location string
}

func (e *providerStatusError) Error() string {
	return fmt.Sprintf("provider returned HTTP %d", e.status)
}

func providerJSON(ctx context.Context, client *http.Client, method, endpoint, payload, accept string, limit int64, result any) (err error) {
	request, err := http.NewRequestWithContext(ctx, method, endpoint, strings.NewReader(payload))
	if err != nil {
		return err
	}
	request.Header.Set("Accept", accept)
	request.Header.Set("User-Agent", "Aftermath")
	if payload != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := client.Do(request)
	if err != nil {
		return errors.New("provider request failed")
	}
	defer func() { err = errors.Join(err, response.Body.Close()) }()
	if response.StatusCode != http.StatusOK {
		return &providerStatusError{status: response.StatusCode, location: response.Header.Get("Location")}
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || int64(len(raw)) > limit {
		return errors.New("provider response could not be read within its size limit")
	}
	if err := json.Unmarshal(raw, result); err != nil {
		return errors.New("provider returned invalid JSON")
	}
	return nil
}

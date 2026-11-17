// Package scan asks the desktop agent's local scan API whether a text holds
// sensitive data.
//
// The API is agent/panopticon_agent/localscan.py:
//
//	POST http://127.0.0.1:8897/scan
//	request:  {"text": "..."}
//	200:      {"matches": [{"category": "credit_card", "count": 1}], "masked_text": "..."}
//	errors:   {"error": "..."} with 400 bad request, 403 forbidden, 404, 405,
//	          413 text too large (over 1 MiB), 503 no policy yet
//
// Only the categories the company policy turns on are reported.
//
// Open question: the agent answers 403 to every caller without
// "Origin: chrome-extension://<allowed id>" (decision A67). How clipctl is allowed in
// is Evgenii's call, so until then every real call gets 403. clipctl does not fake
// the extension's Origin.
package scan

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"time"
)

// DefaultURL is the agent's scan endpoint (fixed port, decision A2).
const DefaultURL = "http://127.0.0.1:8897/scan"

// MaxTextBytes is the largest text the agent accepts; larger gets 413.
const MaxTextBytes = 1 << 20

// Timeout for one scan. Tier 2 (Presidio) on a long text takes a few seconds.
const Timeout = 30 * time.Second

// maxAnswerBytes caps what we read back: masked_text is at most about the size of
// the text we sent, plus the match list.
const maxAnswerBytes = 4 << 20

// ErrTooLarge is returned for a text over MaxTextBytes, before anything is sent.
var ErrTooLarge = errors.New("text over 1 MiB, the agent's limit")

// StatusError is a non-200 answer from the agent.
type StatusError struct {
	Code int
}

func (e *StatusError) Error() string {
	switch e.Code {
	case http.StatusForbidden:
		return "agent refused the request (403 Forbidden): clipctl is not an allowed caller yet"
	case http.StatusServiceUnavailable:
		return "agent has no policy yet (503 Service Unavailable)"
	case http.StatusRequestEntityTooLarge:
		return "agent refused the text as too large (413 Request Entity Too Large)"
	}
	return fmt.Sprintf("agent answered %d %s", e.Code, http.StatusText(e.Code))
}

// Match is one category the agent found and how many times.
type Match struct {
	Category string `json:"category"`
	Count    int    `json:"count"`
}

// Result is the agent's answer to a scan.
type Result struct {
	Matches    []Match `json:"matches"`
	MaskedText string  `json:"masked_text"`
}

// Client talks to the scan API.
type Client struct {
	URL  string
	HTTP *http.Client
}

// New returns a Client for url with a Timeout per scan.
func New(url string) *Client {
	return &Client{URL: url, HTTP: &http.Client{Timeout: Timeout}}
}

// Scan sends text to the agent and returns what it found.
// A non-200 answer is a *StatusError. Errors never contain the text.
func (c *Client) Scan(ctx context.Context, text string) (Result, error) {
	if len(text) > MaxTextBytes {
		return Result{}, ErrTooLarge
	}
	body, err := json.Marshal(map[string]string{"text": text})
	if err != nil {
		return Result{}, fmt.Errorf("encode request: %w", err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.URL, bytes.NewReader(body))
	if err != nil {
		return Result{}, fmt.Errorf("build request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.HTTP.Do(req)
	if err != nil {
		// The error names the URL and the cause (connection refused, timeout), never the body.
		return Result{}, fmt.Errorf("agent not reachable: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		io.Copy(io.Discard, io.LimitReader(resp.Body, maxAnswerBytes)) // so the connection can be reused
		return Result{}, &StatusError{Code: resp.StatusCode}
	}
	var res Result
	if err := json.NewDecoder(io.LimitReader(resp.Body, maxAnswerBytes)).Decode(&res); err != nil {
		return Result{}, fmt.Errorf("agent answer is not valid JSON: %w", err)
	}
	return res, nil
}

package scan

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

// fakeAgent starts a server that checks the request like the agent would and
// answers with status and body.
func fakeAgent(t *testing.T, status int, body string) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("method = %s, want POST", r.Method)
		}
		if ct := r.Header.Get("Content-Type"); ct != "application/json" {
			t.Errorf("Content-Type = %q, want application/json", ct)
		}
		var req struct {
			Text string `json:"text"`
		}
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Errorf("request body is not {\"text\": ...}: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestScanReturnsMatches(t *testing.T) {
	srv := fakeAgent(t, 200,
		`{"matches":[{"category":"credit_card","count":2}],"masked_text":"pay ****"}`)

	got, err := New(srv.URL).Scan(context.Background(), "pay 4111 1111 1111 1111")
	if err != nil {
		t.Fatalf("Scan: %v", err)
	}
	if len(got.Matches) != 1 || got.Matches[0] != (Match{"credit_card", 2}) {
		t.Errorf("Matches = %+v", got.Matches)
	}
	if got.MaskedText != "pay ****" {
		t.Errorf("MaskedText = %q", got.MaskedText)
	}
}

func TestScanCleanText(t *testing.T) {
	srv := fakeAgent(t, 200, `{"matches":[],"masked_text":"hello"}`)

	got, err := New(srv.URL).Scan(context.Background(), "hello")
	if err != nil {
		t.Fatalf("Scan: %v", err)
	}
	if len(got.Matches) != 0 {
		t.Errorf("Matches = %+v, want none", got.Matches)
	}
}

func TestScanErrorStatuses(t *testing.T) {
	for _, status := range []int{403, 503} {
		srv := fakeAgent(t, status, `{"error":"x"}`)

		_, err := New(srv.URL).Scan(context.Background(), "secret 4111111111111111")
		if err == nil {
			t.Errorf("status %d: want an error", status)
			continue
		}
		if !strings.Contains(err.Error(), strconv.Itoa(status)) {
			t.Errorf("status %d: error %q does not name the status", status, err)
		}
		if strings.Contains(err.Error(), "4111") {
			t.Errorf("status %d: error leaks the text: %q", status, err)
		}
	}
}

func TestScanAgentNotRunning(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	url := srv.URL
	srv.Close() // nothing listens there now

	if _, err := New(url).Scan(context.Background(), "hello"); err == nil {
		t.Error("want an error when the agent is not running")
	}
}

func TestScanTooLargeIsNotSent(t *testing.T) {
	called := false
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { called = true }))
	t.Cleanup(srv.Close)

	_, err := New(srv.URL).Scan(context.Background(), strings.Repeat("a", MaxBodyBytes+1))
	if !errors.Is(err, ErrTooLarge) {
		t.Errorf("err = %v, want ErrTooLarge", err)
	}
	if called {
		t.Error("a text over the limit was sent to the agent")
	}
}

func TestScanErrorKeepsStatusCode(t *testing.T) {
	srv := fakeAgent(t, 503, `{"error":"no policy yet"}`)

	_, err := New(srv.URL).Scan(context.Background(), "hello")
	var se *StatusError
	if !errors.As(err, &se) || se.Code != 503 {
		t.Errorf("err = %v, want *StatusError with Code 503", err)
	}
}

// The agent counts the JSON body, not the text (agent backlog B80): a text under
// 1 MiB whose escaped body is over it must be refused here, not sent for a 413.
func TestScanBodyOverLimitIsNotSent(t *testing.T) {
	called := false
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { called = true }))
	t.Cleanup(srv.Close)

	text := strings.Repeat(`"`, MaxBodyBytes/2+1) // each " is sent as \", two bytes
	_, err := New(srv.URL).Scan(context.Background(), text)
	if !errors.Is(err, ErrTooLarge) {
		t.Errorf("err = %v, want ErrTooLarge", err)
	}
	if called {
		t.Error("a body over the limit was sent to the agent")
	}
}

// <, > and & go out as themselves, not as 6-byte \u003c escapes, so code close to
// 1 MiB still fits; a body of exactly MaxBodyBytes is sent.
func TestScanNoHTMLEscapingAndExactLimit(t *testing.T) {
	var gotLen int
	var gotText string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		gotLen = len(raw)
		var req struct {
			Text string `json:"text"`
		}
		if err := json.Unmarshal(raw, &req); err != nil {
			t.Errorf("body is not JSON: %v", err)
		}
		gotText = req.Text
		w.Write([]byte(`{"matches":[]}`))
	}))
	t.Cleanup(srv.Close)

	overhead := len(`{"text":""}`)
	text := strings.Repeat("<&>", (MaxBodyBytes-overhead)/3)
	text += strings.Repeat("a", MaxBodyBytes-overhead-len(text))
	if _, err := New(srv.URL).Scan(context.Background(), text); err != nil {
		t.Fatalf("Scan: %v", err)
	}
	if gotLen != MaxBodyBytes {
		t.Errorf("body length = %d, want %d", gotLen, MaxBodyBytes)
	}
	if gotText != text {
		t.Error("the agent did not get the text back unchanged")
	}
}

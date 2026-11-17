package main

import (
	"bytes"
	"context"
	"strings"
	"testing"

	"github.com/Dit-Commit/panopticon/clipctl/internal/scan"
)

const secret = "pay 4111 1111 1111 1111"

// fakeClip is a clipboard holding text, or sending each of changes on Watch.
type fakeClip struct {
	text    string
	err     error
	changes []string
}

func (f *fakeClip) Read(context.Context) (string, error) { return f.text, f.err }

func (f *fakeClip) Watch(ctx context.Context) <-chan string {
	out := make(chan string)
	go func() {
		defer close(out)
		for _, c := range f.changes {
			out <- c
		}
	}()
	return out
}

// fakeAgent answers each text with the result or error mapped to it.
type fakeAgent struct {
	results map[string]scan.Result
	errs    map[string]error
	calls   int
}

func (f *fakeAgent) Scan(_ context.Context, text string) (scan.Result, error) {
	f.calls++
	if err := f.errs[text]; err != nil {
		return scan.Result{}, err
	}
	return f.results[text], nil
}

func runCmd(t *testing.T, cmd string, src *fakeClip, sc *fakeAgent) (code int, stdout, stderr string) {
	t.Helper()
	var out, errOut bytes.Buffer
	code = run(context.Background(), cmd, src, sc, &out, &errOut)
	if strings.Contains(out.String()+errOut.String(), "4111") {
		t.Errorf("output leaks the clipboard text:\n%s%s", out.String(), errOut.String())
	}
	return code, out.String(), errOut.String()
}

func TestCheckFound(t *testing.T) {
	agent := &fakeAgent{results: map[string]scan.Result{
		secret: {Matches: []scan.Match{{Category: "iban", Count: 1}, {Category: "credit_card", Count: 2}}},
	}}
	code, out, _ := runCmd(t, "check", &fakeClip{text: secret}, agent)
	if code != exitFound {
		t.Errorf("exit = %d, want %d", code, exitFound)
	}
	if want := "credit_card (2), iban (1)"; !strings.Contains(out, want) {
		t.Errorf("stdout = %q, want it to contain %q", out, want)
	}
}

func TestCheckClean(t *testing.T) {
	code, out, _ := runCmd(t, "check", &fakeClip{text: "hello"}, &fakeAgent{})
	if code != exitClean || !strings.Contains(out, "clean") {
		t.Errorf("exit = %d, stdout = %q", code, out)
	}
}

func TestCheckEmptyClipboardSkipsTheAgent(t *testing.T) {
	agent := &fakeAgent{}
	code, out, _ := runCmd(t, "check", &fakeClip{text: "  \n"}, agent)
	if code != exitClean || !strings.Contains(out, "empty") {
		t.Errorf("exit = %d, stdout = %q", code, out)
	}
	if agent.calls != 0 {
		t.Errorf("agent called %d times for an empty clipboard", agent.calls)
	}
}

func TestCheckAgentErrors(t *testing.T) {
	for _, err := range []error{&scan.StatusError{Code: 403}, &scan.StatusError{Code: 503}, scan.ErrTooLarge} {
		agent := &fakeAgent{errs: map[string]error{secret: err}}
		code, out, errOut := runCmd(t, "check", &fakeClip{text: secret}, agent)
		if code != exitError {
			t.Errorf("%v: exit = %d, want %d", err, code, exitError)
		}
		if out != "" || !strings.Contains(errOut, err.Error()) {
			t.Errorf("%v: stdout = %q, stderr = %q", err, out, errOut)
		}
	}
}

func TestWatchReportsFindingsAndSurvivesErrors(t *testing.T) {
	agent := &fakeAgent{
		results: map[string]scan.Result{secret: {Matches: []scan.Match{{Category: "credit_card", Count: 1}}}},
		errs:    map[string]error{"agent down": &scan.StatusError{Code: 503}},
	}
	src := &fakeClip{changes: []string{"agent down", "hello", secret}}
	code, out, errOut := runCmd(t, "watch", src, agent)
	if code != exitClean {
		t.Errorf("exit = %d", code)
	}
	if agent.calls != 3 {
		t.Errorf("agent called %d times, want 3 (an error must not stop the watch)", agent.calls)
	}
	if strings.Count(out, "\n") != 1 || !strings.Contains(out, "credit_card (1)") {
		t.Errorf("stdout = %q, want one line for the card", out)
	}
	if !strings.Contains(errOut, "503") {
		t.Errorf("stderr = %q, want the 503", errOut)
	}
}

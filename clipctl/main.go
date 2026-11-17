// Command clipctl checks the clipboard for sensitive data by asking the desktop
// agent's local scan API (127.0.0.1:8897, POST /scan).
//
//	clipctl check   read the clipboard once; exit 1 if anything sensitive is found
//	clipctl watch   keep running and check every new clipboard text
//
// It prints categories and counts only, never the clipboard text.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/Dit-Commit/panopticon/clipctl/internal/clip"
	"github.com/Dit-Commit/panopticon/clipctl/internal/scan"
)

const usage = `usage: clipctl <command>

commands:
  check   check the current clipboard text once
          exit 0: clean or empty, 1: sensitive data found, 2: error
  watch   check every new clipboard text until Ctrl+C

The agent must be running: clipctl asks its scan API at ` + scan.DefaultURL + `.
`

const (
	exitClean = 0
	exitFound = 1
	exitError = 2
)

// Scanner is what clipctl needs from the agent; *scan.Client implements it.
type Scanner interface {
	Scan(ctx context.Context, text string) (scan.Result, error)
}

func main() {
	if len(os.Args) != 2 {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(exitError)
	}
	cmd := os.Args[1]
	switch cmd {
	case "-h", "--help", "help":
		fmt.Print(usage)
		return
	case "check", "watch":
	default:
		fmt.Fprintf(os.Stderr, "clipctl: unknown command %q\n\n%s", cmd, usage)
		os.Exit(exitError)
	}

	src, err := clip.New()
	if err != nil {
		fmt.Fprintln(os.Stderr, "clipctl:", err)
		os.Exit(exitError)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	os.Exit(run(ctx, cmd, src, scan.New(scan.DefaultURL), os.Stdout, os.Stderr))
}

// run executes cmd ("check" or "watch") and returns the exit code.
func run(ctx context.Context, cmd string, src clip.Source, sc Scanner, stdout, stderr io.Writer) int {
	switch cmd {
	case "check":
		return runCheck(ctx, src, sc, stdout, stderr)
	case "watch":
		return runWatch(ctx, src, sc, stdout, stderr)
	}
	fmt.Fprintf(stderr, "clipctl: unknown command %q\n", cmd)
	return exitError
}

func runCheck(ctx context.Context, src clip.Source, sc Scanner, stdout, stderr io.Writer) int {
	text, err := src.Read(ctx)
	if err != nil {
		fmt.Fprintln(stderr, "clipctl:", err)
		return exitError
	}
	line, code := checkText(ctx, sc, text)
	if code == exitError {
		fmt.Fprintln(stderr, "clipctl:", line)
	} else {
		fmt.Fprintln(stdout, line)
	}
	return code
}

func runWatch(ctx context.Context, src clip.Source, sc Scanner, stdout, stderr io.Writer) int {
	fmt.Fprintln(stderr, "clipctl: watching the clipboard (Ctrl+C to stop)")
	for text := range src.Watch(ctx) {
		line, code := checkText(ctx, sc, text)
		stamp := time.Now().Format("15:04:05")
		switch code {
		case exitFound:
			fmt.Fprintf(stdout, "%s %s\n", stamp, line)
		case exitError:
			// One failed scan (agent restarting, no policy yet) doesn't stop the watch.
			fmt.Fprintf(stderr, "%s clipctl: %s\n", stamp, line)
		}
	}
	return exitClean
}

// checkText scans one clipboard text and returns a line to print and an exit code.
// The line never contains the text.
func checkText(ctx context.Context, sc Scanner, text string) (string, int) {
	if strings.TrimSpace(text) == "" {
		return "clipboard is empty", exitClean
	}
	res, err := sc.Scan(ctx, text)
	switch {
	case errors.Is(err, scan.ErrTooLarge):
		return "not checked: " + err.Error(), exitError
	case err != nil:
		return err.Error(), exitError
	case len(res.Matches) == 0:
		return "clipboard clean", exitClean
	}
	return "sensitive data in clipboard: " + describe(res.Matches), exitFound
}

// describe lists the matches as "credit_card (2), iban (1)", sorted by category.
func describe(ms []scan.Match) string {
	ms = append([]scan.Match(nil), ms...)
	sort.Slice(ms, func(i, j int) bool { return ms[i].Category < ms[j].Category })
	parts := make([]string, len(ms))
	for i, m := range ms {
		parts[i] = fmt.Sprintf("%s (%d)", m.Category, m.Count)
	}
	return strings.Join(parts, ", ")
}

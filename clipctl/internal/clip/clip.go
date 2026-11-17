// Package clip reads the system clipboard.
//
// It wraps golang.design/x/clipboard v0.11, which needs cgo and X11 on Linux
// (on Wayland it goes through XWayland).
package clip

import (
	"context"
	"errors"
	"fmt"

	"golang.design/x/clipboard"
)

// Source gives the clipboard's text, once or as a stream of changes.
// main uses this interface, so it can be tested with a fake clipboard.
type Source interface {
	// Read returns the current clipboard text, or "" if it holds no text.
	Read(ctx context.Context) (string, error)
	// Watch sends each new clipboard text until ctx is done, then closes the channel.
	Watch(ctx context.Context) <-chan string
}

type system struct{}

// New returns the system clipboard, or an error if none is reachable
// (for example, no display).
func New() (Source, error) {
	if err := clipboard.Init(); err != nil {
		return nil, fmt.Errorf("clipboard unavailable: %w", err)
	}
	return system{}, nil
}

func (system) Read(ctx context.Context) (string, error) {
	b, err := clipboard.Read(ctx, clipboard.FmtText)
	if errors.Is(err, clipboard.ErrNoData) {
		return "", nil
	}
	if err != nil {
		return "", fmt.Errorf("read clipboard: %w", err)
	}
	return string(b), nil
}

func (system) Watch(ctx context.Context) <-chan string {
	out := make(chan string)
	go func() {
		defer close(out)
		for d := range clipboard.Watch(ctx, clipboard.FmtText) {
			select {
			case out <- string(d.Bytes):
			case <-ctx.Done():
				return
			}
		}
	}()
	return out
}

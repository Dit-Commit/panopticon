// Package dbtest gives tests a fresh, migrated database. Tests that use it are skipped
// unless TEST_DATABASE_URL points at a Postgres the test may create databases in, e.g.
// postgres://sentinel:sentinel@localhost:5432/sentinel?sslmode=disable (the compose db).
package dbtest

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"

	"github.com/Dit-Commit/panopticon/server/internal/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// ServerDir is the server/ directory, so tests can read migrations/ and seed/ from disk.
func ServerDir() string {
	_, file, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(file), "..", "..")
}

// New creates an empty database, applies every migration and drops it when the test ends.
func New(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool, _ := NewEmpty(t)
	if _, err := db.Migrate(context.Background(), pool, os.DirFS(ServerDir()), "migrations"); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	return pool
}

// NewEmpty creates an empty database (no migrations) and returns a pool on it and its URL.
func NewEmpty(t *testing.T) (*pgxpool.Pool, string) {
	t.Helper()
	base := os.Getenv("TEST_DATABASE_URL")
	if base == "" {
		t.Skip("TEST_DATABASE_URL not set")
	}
	ctx := context.Background()

	admin, err := pgx.Connect(ctx, base)
	if err != nil {
		t.Fatalf("connect TEST_DATABASE_URL: %v", err)
	}
	b := make([]byte, 6)
	rand.Read(b)
	name := "panopticon_test_" + hex.EncodeToString(b)
	if _, err := admin.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		admin.Close(ctx)
		t.Fatalf("create database: %v", err)
	}

	u, err := url.Parse(base)
	if err != nil {
		t.Fatalf("parse TEST_DATABASE_URL: %v", err)
	}
	u.Path = "/" + name
	pool, err := db.Connect(ctx, u.String(), 5*time.Second)
	if err != nil {
		t.Fatalf("connect test database: %v", err)
	}

	t.Cleanup(func() {
		pool.Close()
		admin.Exec(ctx, "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)")
		admin.Close(ctx)
	})
	return pool, u.String()
}

package main

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"regexp"

	"github.com/Dit-Commit/panopticon/server/internal/api"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	ctx := context.Background()

	// Fetch the database
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		log.Fatal("DATABASE_URL is not set")
	}

	pool, err := pgxpool.New(ctx, dbURL)
	if err != nil {
		log.Fatalf("could not create pgxpool: %v", err)
	}
	defer pool.Close()

	if err := pool.Ping(ctx); err != nil {
		log.Fatalf("could not ping database: %v", err)
	}
	hk := os.Getenv("HASH_KEY")
	hkRegex := regexp.MustCompile("^[0-9a-f]{64}$")
	if !hkRegex.MatchString(hk) {
		log.Fatal("HASH_KEY must be 64 lowercase hex character")
	}

	api := &api.API{DB: pool, HashKey: hk}

	router := chi.NewRouter()
	router.Use(middleware.Logger, middleware.Recoverer)
	router.Get("/api/health", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
	})
	router.Post("/api/agents/register", api.Register)

	log.Printf("listening on :%s", port)
	log.Fatal(http.ListenAndServe(":"+port, router))
}

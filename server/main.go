package main

import (
	"context"
	"log"
	"net/http"
	"os"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"
)

func main() {
	ctx := context.Background()

	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	dbUrl := os.Getenv("DATABASE_URL")
	if dbUrl == "" {
		log.Fatal("Could not fetch DATABASE_URL")
	}

	pool, err := pgxpool.New(ctx, dbUrl)
	if err != nil {
		log.Fatal("Could not fetch pgxpool")
	}

	pool, err = pgxpool.New(ctx, dbUrl)
	if err != nil {
		log.Fatal("Could not create pgxpool")
	}
	err = pool.Ping(ctx)
	if err != nil {
		log.Fatal("Could ping with context")
	}

	defer pool.Close()

	router := chi.NewRouter()
	router.Use(middleware.Logger, middleware.Recoverer)
	router.Get("/api/health", func(w http.ResponseWriter, r *http.Request) {
		// TODO: set Content-Type to application/json
		// TODO: json.NewEncoder(w).Encode(map[string]string{"status": "ok"})
	})

	// TODO: log which port you're on, then log.Fatal(http.ListenAndServe(":"+port, r))
}

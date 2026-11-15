package api // main api file for the API impl

import "github.com/jackc/pgx/v5/pgxpool"

type API struct {
	DB *pgxpool.Pool
	HashKey string
}

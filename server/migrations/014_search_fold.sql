-- Accent-insensitive dashboard search: "μαρια" or "ΜΑΡΙΑ" finds "Μαρία", "jose" finds "José".
-- ILIKE only ignored case. search_fold() mirrors the dashboard's client-side normalize():
-- lowercase, strip accents (unaccent covers Greek tonos/dialytika and Latin), final sigma as sigma.
-- unaccent ships with the official postgres image and is a trusted extension (PG 13+), so the
-- database owner can create it without superuser.
CREATE EXTENSION IF NOT EXISTS unaccent;

-- IMMUTABLE so the planner folds search_fold($1) once per query; the dictionary is named
-- explicitly (schema-qualified) so the result doesn't depend on search_path.
CREATE OR REPLACE FUNCTION search_fold(t TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT AS $$
    SELECT translate(lower(unaccent('unaccent'::regdictionary, t)), 'ς', 'σ')
$$;

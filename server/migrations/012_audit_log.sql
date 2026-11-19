-- Audit log (GDPR issue #11, accountability, Art. 5(2)): who saw whose identity, and when.
-- Until now the only record of a reveal was one line in the server's stdout, which a log rotation
-- or a recreated container drops. One row per successful reveal (POST /api/employees/{id}/reveal),
-- written in the same transaction that reads the name: no row, no name.
--
-- employee_id has no foreign key on purpose: the trail must outlive the employee row (an erased
-- employee still shows that someone looked them up, by id only). The actor is the dashboard
-- user name from DASHBOARD_USERS. Rows are deleted by retention after jobs.AuditRetention.
CREATE TABLE audit_log (
    id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    actor        TEXT        NOT NULL,
    actor_role   TEXT        NOT NULL CHECK (actor_role IN ('analyst', 'reviewer')),
    action       TEXT        NOT NULL CHECK (action IN ('reveal')),
    employee_id  UUID        NOT NULL
);
CREATE INDEX audit_log_at ON audit_log (at);

-- Append-only from the application's side: a row is never edited. (Retention may still delete
-- old rows; someone with direct database access can do anything, which the DPIA has to cover.)
CREATE FUNCTION audit_log_no_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'audit_log rows are append-only';
END;
$$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
    FOR EACH ROW EXECUTE FUNCTION audit_log_no_update();

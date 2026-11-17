-- DEMO ONLY. seed/demo.sql gave its 50 fake employees addresses at gmail.com, a real public
-- domain, so an address like netemployee7@gmail.com could belong to a real person. The seed now
-- uses example.com, which is reserved for examples (RFC 2606). This brings databases seeded
-- before that change in line, so every environment uses the same addresses.
-- It touches only the seed's own pattern, netemployee<N>@gmail.com: no effect on a database
-- without the demo seed. The NOT EXISTS guard skips a row whose new address is already taken,
-- instead of failing the migration on the unique email.
UPDATE employees e
SET email = replace(e.email, '@gmail.com', '@example.com')
WHERE e.email ~ '^netemployee[0-9]+@gmail\.com$'
  AND NOT EXISTS (
      SELECT 1 FROM employees x WHERE x.email = replace(e.email, '@gmail.com', '@example.com'));

-- Search across alphabets: a name stored in Greek is found by a Latin query and the other way round
-- ("maria" finds "Μαρία", "μαρια" finds "Maria", "αφμ" finds "afm"). search_fold() (migration 014)
-- now also writes Greek in Latin letters, following ELOT 743 like Greek passports and exactly like
-- the dashboard's fold() (dashboard/src/sentinel/search/fold.ts); the two share their test cases.
--   ου → ou; αυ/ευ/ηυ → af/ef/if before θ κ ξ π σ τ φ χ ψ or at the end, else av/ev/iv;
--   γ before γ/ξ/χ → n; θ → th, χ → ch, ψ → ps; η/ι → i, υ → y, ω → o; μπ/ντ stay mp/nt.
--   A diaeresis breaks a pair ("αϋ" → "ay"), so ϊ/ϋ are written out before unaccent drops it.
-- Text without Greek letters skips the regular expressions (hostnames, most snippets).
CREATE OR REPLACE FUNCTION search_fold(t TEXT) RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE STRICT AS $$
DECLARE
    s TEXT := unaccent('unaccent'::regdictionary, translate(lower(t), 'ϊΐϋΰ', 'iiyy'));
BEGIN
    IF s !~ '[α-ω]' THEN
        RETURN s;
    END IF;
    s := replace(s, 'ου', 'ou');
    -- v before a vowel or voiced consonant (i/y: a ϊ/ϋ written out above), f everywhere else.
    s := regexp_replace(s, '([αεη])υ(?=[αβγδεζηιλμνορυωiy])', '\1β', 'g');
    s := regexp_replace(s, '([αεη])υ', '\1φ', 'g');
    s := regexp_replace(s, 'γ(?=[γξχ])', 'ν', 'g');
    s := replace(replace(replace(s, 'θ', 'th'), 'χ', 'ch'), 'ψ', 'ps');
    RETURN translate(s, 'αβγδεζηικλμνξοπρσςτυφω', 'avgdeziiklmnxoprsstyfo');
END
$$;

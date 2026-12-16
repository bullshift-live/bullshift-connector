-- Run with psql -1 -v ON_ERROR_STOP=1 so the schema and ledger commit together.
SET LOCAL search_path = public;
DO $$ BEGIN PERFORM pg_advisory_xact_lock(1599509692, 1); END $$;

CREATE TABLE IF NOT EXISTS public.vm_schema_migrations (
    version integer PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
);

SELECT NOT EXISTS (SELECT FROM public.vm_schema_migrations WHERE version = 1) AS needs_initial,
       to_regclass('public._prisma_migrations') IS NOT NULL AS has_legacy_history
\gset
\if :needs_initial
    \if :has_legacy_history
        DO $$
        BEGIN
            -- The integration guest shipped with the cloud schema through this revision.
            IF NOT EXISTS (
                SELECT FROM public._prisma_migrations
                WHERE migration_name = '20261207133000_playbook_workspace_events'
                  AND finished_at IS NOT NULL AND rolled_back_at IS NULL
            ) OR EXISTS (
                SELECT FROM public._prisma_migrations
                WHERE finished_at IS NULL AND rolled_back_at IS NULL
            ) THEN
                RAISE EXCEPTION 'Unsupported legacy integration schema or incomplete legacy migration';
            END IF;
        END
        $$;
    \else
        \ir migrations/001_initial.sql
    \endif
    INSERT INTO public.vm_schema_migrations (version) VALUES (1);
\endif

SELECT NOT EXISTS (SELECT FROM public.vm_schema_migrations WHERE version = 2) AS needs_drive_grants
\gset
\if :needs_drive_grants
    \ir migrations/002_drive_grants.sql
    INSERT INTO public.vm_schema_migrations (version) VALUES (2);
\endif

-- Existing integration guests may already have this table from the original build.
CREATE TABLE IF NOT EXISTS public.vm_drive_grants (
    user_id uuid PRIMARY KEY REFERENCES public.app_users(id) ON UPDATE CASCADE ON DELETE CASCADE,
    google_sub text NOT NULL,
    email text,
    refresh_token text NOT NULL
);

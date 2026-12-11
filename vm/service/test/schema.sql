-- Run against a fresh standalone database with both guest schemas installed.
BEGIN;

DO $$
DECLARE
    owner_id uuid := gen_random_uuid();
    mailbox_id uuid := gen_random_uuid();
    session_id uuid := gen_random_uuid();
    person_id uuid := gen_random_uuid();
BEGIN
    IF (SELECT array_agg(version ORDER BY version) FROM public.vm_schema_migrations) IS DISTINCT FROM ARRAY[1,2]
       OR to_regclass('public._prisma_migrations') IS NOT NULL
       OR to_regclass('public.subscriptions') IS NOT NULL
       OR NOT EXISTS (SELECT FROM public.telegram_api_clock WHERE singleton) THEN
        RAISE EXCEPTION 'Standalone schema or startup seed is missing';
    END IF;

    INSERT INTO public.app_users (id, name, personal_telegram_enabled) VALUES (owner_id, 'Fixture', true);
    INSERT INTO public."GmailMailbox" (id, "userId", "googleSub", email, "refreshToken", "knowledgeEnabled")
        VALUES (mailbox_id, owner_id, 'google-fixture', 'fixture@example.com', 'fixture', true);
    INSERT INTO public.knowledge_items (user_id, kind, title, gmail_mailbox_id)
        VALUES (owner_id, 'document', 'Fixture', mailbox_id);
    UPDATE public."GmailMailbox" SET revoked = true WHERE id = mailbox_id;
    IF EXISTS (SELECT FROM public.knowledge_items WHERE gmail_mailbox_id = mailbox_id) THEN
        RAISE EXCEPTION 'Gmail revocation left searchable documents';
    END IF;

    INSERT INTO public.auth_identities (user_id, provider, subject, name)
        VALUES (owner_id, 'telegram', '100', 'Fixture');
    INSERT INTO public.people (id, user_id, name) VALUES (person_id, owner_id, 'Contact');
    INSERT INTO public.people_identities (user_id, provider, external_id, person_id)
        VALUES (owner_id, 'telegram', '101', person_id);
    INSERT INTO public.telegram_sessions
        (id, token_hash, session_ciphertext, session_iv, session_auth_tag, telegram_user, app_owner_id)
        VALUES (session_id, sha256(session_id::text::bytea), '\x', decode(repeat('00', 12), 'hex'),
                decode(repeat('00', 16), 'hex'), '{"id":"100"}', owner_id);
    INSERT INTO public.telegram_selected_chats (session_id, chat_id) VALUES (session_id, '101');
    IF NOT EXISTS (SELECT FROM public.telegram_portrait_grants WHERE user_id = owner_id AND chat_id = '101') THEN
        RAISE EXCEPTION 'Telegram chat selection did not register a scoped context grant';
    END IF;
    UPDATE public.telegram_sessions SET revoked_at = now() WHERE id = session_id;
    IF EXISTS (SELECT FROM public.telegram_portrait_grants WHERE user_id = owner_id AND chat_id = '101') THEN
        RAISE EXCEPTION 'Revoked Telegram session still grants context access';
    END IF;
END
$$;

ROLLBACK;

-- Initial schema for the standalone integration guest.
-- Preserve the storage names used by existing guest disks and provider queries.

CREATE TABLE public.telegram_context_messages (
    user_id uuid NOT NULL,
    session_id uuid NOT NULL,
    chat_id text NOT NULL,
    message_id integer NOT NULL,
    sent_at timestamp with time zone NOT NULL,
    outgoing boolean NOT NULL,
    body text NOT NULL,
    verified_at timestamp with time zone DEFAULT now() NOT NULL,
    invitation_eligible boolean DEFAULT false NOT NULL,
    portrait_source_verified boolean DEFAULT false NOT NULL,
    voice_document_id text,
    portrait_attachment jsonb,
    action_reply_to_id integer
);

CREATE TABLE public."GmailDraft" (
    id uuid NOT NULL,
    "messageId" uuid NOT NULL,
    recipient text NOT NULL,
    thread text NOT NULL,
    options text[],
    state text DEFAULT 'ready'::text NOT NULL,
    selected text,
    revision text,
    display_translations jsonb
);

CREATE TABLE public."GmailMailbox" (
    id uuid NOT NULL,
    "userId" uuid NOT NULL,
    "googleSub" text NOT NULL,
    email text NOT NULL,
    "refreshToken" text NOT NULL,
    revoked boolean DEFAULT false NOT NULL,
    cursor text,
    baseline text,
    page text,
    scanned integer DEFAULT 0 NOT NULL,
    due timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    claim uuid,
    failures integer DEFAULT 0 NOT NULL,
    "knowledgeEnabled" boolean DEFAULT false NOT NULL,
    "knowledgeDue" timestamp(6) with time zone DEFAULT now() NOT NULL,
    "knowledgeClaim" uuid,
    "knowledgePage" text,
    "knowledgeHistory" text,
    "knowledgeBaseline" text,
    "knowledgeFailures" integer DEFAULT 0 NOT NULL
);

CREATE TABLE public."GmailMessage" (
    id uuid NOT NULL,
    "mailboxId" uuid NOT NULL,
    source text NOT NULL,
    thread text NOT NULL,
    labels text[],
    name text NOT NULL,
    recipient text NOT NULL,
    subject text NOT NULL,
    preview text NOT NULL,
    "sentAt" timestamp(6) with time zone NOT NULL,
    live boolean DEFAULT false NOT NULL,
    handled boolean DEFAULT false NOT NULL,
    "meetingScanDue" timestamp with time zone,
    summary_translations jsonb
);

CREATE TABLE public.app_sessions (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    token_hash text NOT NULL,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    expires_at timestamp(6) with time zone DEFAULT (now() + '30 days'::interval) NOT NULL
);

CREATE TABLE public.app_users (
    id uuid NOT NULL,
    email text,
    name text NOT NULL,
    preferences jsonb DEFAULT '{"language": "ru", "hint_types": ["fact_check", "question", "goal", "tactic", "progress"], "hint_frequency": "rare", "retain_transcript": true, "hint_cooldown_seconds": 5}'::jsonb NOT NULL,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    personal_telegram_enabled boolean,
    personal_telegram_generation integer DEFAULT 0 NOT NULL,
    glasses_notification_preferences jsonb DEFAULT '{}'::jsonb NOT NULL
);

CREATE TABLE public.auth_identities (
    provider text NOT NULL,
    subject text NOT NULL,
    user_id uuid NOT NULL,
    email text,
    name text NOT NULL,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    CONSTRAINT auth_identities_provider_check CHECK ((provider = ANY (ARRAY['telegram'::text, 'google'::text])))
);

CREATE TABLE public.calendar_publications (
    meeting_id uuid NOT NULL,
    user_id uuid NOT NULL,
    google_sub text NOT NULL,
    published_at timestamp with time zone,
    event_id text NOT NULL
);

CREATE TABLE public.meetings (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    title text NOT NULL,
    type text NOT NULL,
    person_id uuid,
    goals jsonb NOT NULL,
    user_role text DEFAULT ''::text NOT NULL,
    instructions text DEFAULT ''::text NOT NULL,
    scheduled_at timestamp(6) with time zone,
    language text DEFAULT 'ru'::text NOT NULL,
    hint_frequency text DEFAULT 'rare'::text NOT NULL,
    hint_types jsonb DEFAULT '["fact_check", "question", "goal", "tactic", "progress"]'::jsonb NOT NULL,
    retain_transcript boolean DEFAULT true NOT NULL,
    status text DEFAULT 'draft'::text NOT NULL,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    origin_key text,
    preparation_scope jsonb,
    calendar_scheduled_at timestamp with time zone,
    calendar_sync_issue text,
    calendar_seen_at timestamp with time zone,
    request_id uuid,
    hint_cooldown_seconds integer DEFAULT 5 NOT NULL,
    last_auto_hint_at timestamp(6) with time zone,
    title_translations jsonb,
    CONSTRAINT meetings_goals_check CHECK (((jsonb_array_length(goals) >= 1) AND (jsonb_array_length(goals) <= 3))),
    CONSTRAINT meetings_hint_cooldown_seconds_check CHECK ((hint_cooldown_seconds >= 0)),
    CONSTRAINT meetings_hint_frequency_check CHECK ((hint_frequency = ANY (ARRAY['rare'::text, 'normal'::text, 'frequent'::text, 'on_demand'::text]))),
    CONSTRAINT meetings_language_check CHECK ((language = ANY (ARRAY['ru'::text, 'en'::text]))),
    CONSTRAINT meetings_status_check CHECK ((status = ANY (ARRAY['draft'::text, 'ending'::text, 'ended'::text]))),
    CONSTRAINT meetings_type_check CHECK ((type = ANY (ARRAY['technical_debate'::text, 'negotiation'::text, 'job_interview'::text, 'introduction'::text])))
);

CREATE TABLE public.people (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    notes text DEFAULT ''::text NOT NULL,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.google_connections (
    user_id uuid NOT NULL,
    google_sub text NOT NULL,
    email text,
    refresh_token text NOT NULL,
    scopes jsonb NOT NULL,
    connected_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    next_preparation_scan timestamp with time zone DEFAULT now() NOT NULL,
    preparation_scan_token uuid,
    live_preference_set boolean DEFAULT false NOT NULL,
    live_enabled boolean DEFAULT false NOT NULL,
    sync_status text DEFAULT 'idle'::text NOT NULL,
    last_synced_at timestamp with time zone,
    live_due timestamp with time zone DEFAULT now() NOT NULL,
    live_claim uuid,
    live_window timestamp with time zone,
    live_page text,
    live_cursor text,
    live_reconciling boolean DEFAULT false NOT NULL,
    calendar_not_before timestamp with time zone
);

CREATE TABLE public.google_oauth_flows (
    id uuid NOT NULL,
    purpose text NOT NULL,
    state_hash text NOT NULL,
    poll_hash text NOT NULL,
    browser_hash text NOT NULL,
    user_id uuid,
    session_id uuid,
    nonce text NOT NULL,
    code_verifier text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    identity jsonb,
    credentials text,
    error text,
    expires_at timestamp(6) with time zone NOT NULL
);

CREATE TABLE public.meeting_participants (
    meeting_id uuid NOT NULL,
    person_id uuid NOT NULL,
    "position" integer NOT NULL
);

CREATE TABLE public.knowledge_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    kind text NOT NULL,
    title text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    status text DEFAULT 'ready'::text NOT NULL,
    person_id uuid,
    condition text,
    source_id uuid,
    date date,
    connection_id uuid,
    page_ref text,
    origin_key text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    content_digest text,
    telegram_grant_id uuid,
    telegram_message_id integer,
    gmail_mailbox_id uuid,
    notion_edited_at timestamp with time zone,
    CONSTRAINT knowledge_items_condition_check CHECK ((condition = ANY (ARRAY['price'::text, 'scope'::text, 'start'::text, 'request'::text]))),
    CONSTRAINT knowledge_items_kind_check CHECK ((kind = ANY (ARRAY['document'::text, 'rule'::text, 'decision'::text, 'gbrain'::text]))),
    CONSTRAINT knowledge_items_status_check CHECK ((status = ANY (ARRAY['ready'::text, 'processing'::text, 'failed'::text])))
);

CREATE TABLE public.knowledge_passages (
    item_id uuid NOT NULL,
    ordinal integer NOT NULL,
    text text NOT NULL,
    location text,
    display_translations jsonb DEFAULT '{}'::jsonb NOT NULL
);

CREATE TABLE public.people_identities (
    user_id uuid NOT NULL,
    provider text NOT NULL,
    external_id text NOT NULL,
    person_id uuid NOT NULL
);

CREATE TABLE public.telegram_context_cursors (
    user_id uuid NOT NULL,
    session_id uuid NOT NULL,
    chat_id text NOT NULL,
    provider text DEFAULT 'telegram'::text NOT NULL,
    grant_id uuid DEFAULT gen_random_uuid() NOT NULL,
    high_id integer DEFAULT 0 NOT NULL,
    before_id integer,
    read_older boolean DEFAULT false NOT NULL,
    checked boolean DEFAULT false NOT NULL,
    failures integer DEFAULT 0 NOT NULL,
    access_hash text,
    dialog_offset jsonb,
    next_at timestamp with time zone DEFAULT now() NOT NULL,
    fresh_until timestamp with time zone,
    invitation_since timestamp with time zone DEFAULT now() NOT NULL,
    invitation_last_claim timestamp with time zone,
    webhook_generation bigint DEFAULT 0 NOT NULL,
    last_webhook_at timestamp with time zone,
    portrait_bootstrap_at timestamp(3) with time zone DEFAULT now() NOT NULL,
    attachment_rescan_resume integer,
    CONSTRAINT telegram_context_cursors_provider_check CHECK ((provider = 'telegram'::text))
);

CREATE TABLE public.telegram_selected_chats (
    session_id uuid NOT NULL,
    chat_id text NOT NULL,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    inbox_read_max integer DEFAULT 0 NOT NULL,
    inbox_replied_ids integer[] DEFAULT '{}'::integer[] NOT NULL,
    inbox_check_after timestamp with time zone
);

CREATE TABLE public.telegram_sessions (
    id uuid NOT NULL,
    token_hash bytea NOT NULL,
    session_ciphertext bytea NOT NULL,
    session_iv bytea NOT NULL,
    session_auth_tag bytea NOT NULL,
    telegram_user jsonb NOT NULL,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    last_seen_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    expires_at timestamp(6) with time zone DEFAULT (now() + '30 days'::interval) NOT NULL,
    revoked_at timestamp(6) with time zone,
    connection_token uuid,
    connection_expires_at timestamp with time zone,
    app_owner_id uuid,
    live_owned boolean DEFAULT false NOT NULL,
    live_failures integer DEFAULT 0 NOT NULL,
    live_rpc_after timestamp with time zone,
    live_next_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT telegram_sessions_auth_tag_check CHECK ((octet_length(session_auth_tag) = 16)),
    CONSTRAINT telegram_sessions_iv_check CHECK ((octet_length(session_iv) = 12)),
    CONSTRAINT telegram_sessions_token_hash_check CHECK ((octet_length(token_hash) = 32))
);

CREATE TABLE public.mcp_connections (
    id uuid NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    server_url text NOT NULL,
    server_name text,
    status text DEFAULT 'pending'::text NOT NULL,
    issuer text,
    scope text,
    oauth_client_encrypted text,
    oauth_tokens_encrypted text,
    connected_at timestamp(6) with time zone,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp(6) with time zone NOT NULL
);

CREATE TABLE public.mcp_oauth_flows (
    id uuid NOT NULL,
    connection_id uuid NOT NULL,
    user_id uuid NOT NULL,
    state_hash text NOT NULL,
    payload_encrypted text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    expires_at timestamp(6) with time zone NOT NULL,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.meeting_briefings (
    id uuid NOT NULL,
    meeting_id uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    payload jsonb,
    error text,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp(6) with time zone NOT NULL,
    calendar_scope jsonb,
    claim_attempt integer DEFAULT 0 NOT NULL
);

CREATE TABLE public.meeting_knowledge_sources (
    meeting_id uuid NOT NULL,
    user_id uuid NOT NULL,
    item_id uuid NOT NULL,
    "position" integer NOT NULL,
    CONSTRAINT meeting_knowledge_sources_position_check CHECK ((("position" >= 0) AND ("position" <= 9)))
);

CREATE TABLE public.meeting_materials (
    id uuid NOT NULL,
    meeting_id uuid NOT NULL,
    type text NOT NULL,
    title text NOT NULL,
    status text NOT NULL,
    content text,
    filename text,
    source_url text,
    error text,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    updated_at timestamp(6) with time zone NOT NULL,
    index_status text DEFAULT 'pending'::text NOT NULL,
    index_attempt_id uuid,
    index_started_at timestamp(6) with time zone,
    index_error text,
    origin_key text,
    telegram_grant_id uuid,
    index_failures integer DEFAULT 0 NOT NULL,
    index_retry_at timestamp with time zone,
    request_id uuid
);

CREATE TABLE public.meeting_mcp_sources (
    meeting_id uuid NOT NULL,
    connection_id uuid NOT NULL,
    created_at timestamp(6) with time zone DEFAULT CURRENT_TIMESTAMP NOT NULL
);

CREATE TABLE public.meeting_telegram_chats (
    meeting_id uuid NOT NULL,
    session_id uuid NOT NULL,
    chat_id text NOT NULL
);

CREATE TABLE public.telegram_group_notification_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id uuid NOT NULL,
    chat_id text NOT NULL,
    grant_id uuid NOT NULL,
    message_id integer NOT NULL,
    sender_id text,
    sender_name text,
    outgoing boolean NOT NULL,
    body text NOT NULL,
    voice_document_id text,
    sent_at timestamp with time zone NOT NULL,
    dismissed boolean DEFAULT false NOT NULL,
    draft_id uuid,
    random_id bigint,
    approved_text text,
    sent boolean DEFAULT false NOT NULL,
    voice_enrollment_due timestamp with time zone DEFAULT now(),
    voice_enrollment_token uuid,
    voice_enrollment_sample jsonb,
    voice_enrollment_person uuid,
    reply_to_id integer,
    link_preview text,
    reply_received_at timestamp with time zone DEFAULT clock_timestamp()
);

CREATE TABLE public.telegram_personal_invitation_cursors (
    session_id uuid NOT NULL,
    chat_id text NOT NULL,
    grant_id uuid DEFAULT gen_random_uuid() NOT NULL,
    peer jsonb NOT NULL,
    title text NOT NULL,
    high_id integer NOT NULL,
    next_at timestamp with time zone DEFAULT now() NOT NULL,
    lease_token uuid,
    failures integer DEFAULT 0 NOT NULL,
    dialogue jsonb DEFAULT '[]'::jsonb NOT NULL,
    dialogue_expires_at timestamp with time zone,
    owns_invitations boolean DEFAULT true NOT NULL,
    pending_voice jsonb,
    burst_first_id integer
);

CREATE TABLE public.notion_connections (
    user_id uuid NOT NULL,
    workspace_id uuid NOT NULL,
    workspace_name text NOT NULL,
    credentials text NOT NULL,
    lease uuid,
    due timestamp with time zone DEFAULT now() NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    synced_at timestamp with time zone
);

CREATE TABLE public.notion_oauth_states (
    user_id uuid NOT NULL,
    state_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    claimed boolean DEFAULT false NOT NULL,
    completion_hash text,
    sealed_grant text
);

CREATE TABLE public.request_budgets (
    key_hash text NOT NULL,
    used integer NOT NULL,
    expires_at timestamp with time zone NOT NULL
);

CREATE TABLE public.telegram_api_clock (
    singleton boolean NOT NULL,
    next_at timestamp with time zone NOT NULL,
    CONSTRAINT telegram_api_clock_singleton_check CHECK (singleton)
);

CREATE TABLE public.telegram_context_accounts (
    user_id uuid NOT NULL,
    provider text DEFAULT 'telegram'::text NOT NULL,
    available_at timestamp with time zone DEFAULT now() NOT NULL,
    lease_token uuid,
    CONSTRAINT telegram_context_accounts_provider_check CHECK ((provider = 'telegram'::text))
);

CREATE TABLE public.telegram_context_verifications (
    grant_id uuid NOT NULL,
    message_id integer NOT NULL,
    generation bigint NOT NULL
);

CREATE TABLE public.telegram_dialog_previews (
    session_id uuid NOT NULL,
    chat_id text NOT NULL,
    sealed bytea NOT NULL,
    expires_at timestamp with time zone NOT NULL
);

CREATE TABLE public.telegram_dialog_read_jobs (
    user_id uuid NOT NULL,
    session_id uuid NOT NULL,
    cursor text NOT NULL,
    due timestamp with time zone,
    expires_at timestamp with time zone NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    claim uuid,
    sealed bytea
);

CREATE TABLE public.telegram_glasses_notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    grant_id uuid NOT NULL,
    message_id integer NOT NULL,
    dismissed boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);

CREATE TABLE public.telegram_login_challenges (
    id uuid NOT NULL,
    owner_id uuid,
    generation integer,
    sealed bytea NOT NULL,
    password_required boolean DEFAULT false NOT NULL,
    lease uuid,
    lease_until timestamp with time zone,
    expires_at timestamp with time zone DEFAULT (now() + '00:10:00'::interval) NOT NULL
);

CREATE TABLE public.telegram_reply_drafts (
    id uuid NOT NULL,
    grant_id uuid NOT NULL,
    person_id uuid NOT NULL,
    message_id integer NOT NULL,
    source_digest text NOT NULL,
    text text NOT NULL,
    random_id bigint NOT NULL,
    dispatch_started boolean DEFAULT false NOT NULL,
    sent boolean DEFAULT false NOT NULL,
    display_translations jsonb,
    CONSTRAINT telegram_reply_drafts_check CHECK (((NOT sent) OR dispatch_started))
);

ALTER TABLE ONLY public."GmailDraft"
    ADD CONSTRAINT "GmailDraft_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."GmailMailbox"
    ADD CONSTRAINT "GmailMailbox_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public."GmailMessage"
    ADD CONSTRAINT "GmailMessage_pkey" PRIMARY KEY (id);

ALTER TABLE ONLY public.app_sessions
    ADD CONSTRAINT app_sessions_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.app_users
    ADD CONSTRAINT app_users_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.auth_identities
    ADD CONSTRAINT auth_identities_pkey PRIMARY KEY (provider, subject);

ALTER TABLE ONLY public.calendar_publications
    ADD CONSTRAINT calendar_publications_meeting_owner UNIQUE (meeting_id, user_id);

ALTER TABLE ONLY public.calendar_publications
    ADD CONSTRAINT calendar_publications_owner_event UNIQUE (user_id, google_sub, event_id);

ALTER TABLE ONLY public.calendar_publications
    ADD CONSTRAINT calendar_publications_pkey PRIMARY KEY (meeting_id);

ALTER TABLE ONLY public.google_connections
    ADD CONSTRAINT google_connections_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.google_oauth_flows
    ADD CONSTRAINT google_oauth_flows_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.knowledge_items
    ADD CONSTRAINT knowledge_items_id_user_id_key UNIQUE (id, user_id);

ALTER TABLE ONLY public.knowledge_items
    ADD CONSTRAINT knowledge_items_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.knowledge_items
    ADD CONSTRAINT knowledge_items_user_id_origin_key_key UNIQUE (user_id, origin_key);

ALTER TABLE ONLY public.knowledge_passages
    ADD CONSTRAINT knowledge_passages_pkey PRIMARY KEY (item_id, ordinal);

ALTER TABLE ONLY public.mcp_connections
    ADD CONSTRAINT mcp_connections_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.mcp_oauth_flows
    ADD CONSTRAINT mcp_oauth_flows_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.meeting_briefings
    ADD CONSTRAINT meeting_briefings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.meeting_knowledge_sources
    ADD CONSTRAINT meeting_knowledge_sources_meeting_id_position_key UNIQUE (meeting_id, "position");

ALTER TABLE ONLY public.meeting_knowledge_sources
    ADD CONSTRAINT meeting_knowledge_sources_pkey PRIMARY KEY (meeting_id, item_id);

ALTER TABLE ONLY public.meeting_materials
    ADD CONSTRAINT meeting_materials_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.meeting_mcp_sources
    ADD CONSTRAINT meeting_mcp_sources_pkey PRIMARY KEY (meeting_id, connection_id);

ALTER TABLE ONLY public.meeting_participants
    ADD CONSTRAINT meeting_participants_pkey PRIMARY KEY (meeting_id, person_id);

ALTER TABLE ONLY public.meeting_telegram_chats
    ADD CONSTRAINT meeting_telegram_chats_pkey PRIMARY KEY (meeting_id, session_id, chat_id);

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_id_owner UNIQUE (id, user_id);

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.notion_connections
    ADD CONSTRAINT notion_connections_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.notion_oauth_states
    ADD CONSTRAINT notion_oauth_states_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.notion_oauth_states
    ADD CONSTRAINT notion_oauth_states_state_hash_key UNIQUE (state_hash);

ALTER TABLE ONLY public.people
    ADD CONSTRAINT people_id_owner UNIQUE (id, user_id);

ALTER TABLE ONLY public.people_identities
    ADD CONSTRAINT people_identities_pkey PRIMARY KEY (user_id, provider, external_id);

ALTER TABLE ONLY public.people
    ADD CONSTRAINT people_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.request_budgets
    ADD CONSTRAINT request_budgets_pkey PRIMARY KEY (key_hash);

ALTER TABLE ONLY public.telegram_api_clock
    ADD CONSTRAINT telegram_api_clock_pkey PRIMARY KEY (singleton);

ALTER TABLE ONLY public.telegram_context_accounts
    ADD CONSTRAINT telegram_context_accounts_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.telegram_context_cursors
    ADD CONSTRAINT telegram_context_cursors_grant_id_key UNIQUE (grant_id);

ALTER TABLE ONLY public.telegram_context_cursors
    ADD CONSTRAINT telegram_context_cursors_pkey PRIMARY KEY (user_id, session_id, chat_id);

ALTER TABLE ONLY public.telegram_context_messages
    ADD CONSTRAINT telegram_context_messages_pkey PRIMARY KEY (user_id, session_id, chat_id, message_id);

ALTER TABLE ONLY public.telegram_context_verifications
    ADD CONSTRAINT telegram_context_verifications_pkey PRIMARY KEY (grant_id, message_id);

ALTER TABLE ONLY public.telegram_dialog_previews
    ADD CONSTRAINT telegram_dialog_previews_pkey PRIMARY KEY (session_id, chat_id);

ALTER TABLE ONLY public.telegram_dialog_read_jobs
    ADD CONSTRAINT telegram_dialog_read_jobs_pkey PRIMARY KEY (session_id, cursor);

ALTER TABLE ONLY public.telegram_glasses_notifications
    ADD CONSTRAINT telegram_glasses_notifications_grant_id_message_id_key UNIQUE (grant_id, message_id);

ALTER TABLE ONLY public.telegram_glasses_notifications
    ADD CONSTRAINT telegram_glasses_notifications_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.telegram_group_notification_messages
    ADD CONSTRAINT telegram_group_notification_messages_grant_id_message_id_key UNIQUE (grant_id, message_id);

ALTER TABLE ONLY public.telegram_group_notification_messages
    ADD CONSTRAINT telegram_group_notification_messages_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.telegram_login_challenges
    ADD CONSTRAINT telegram_login_challenges_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.telegram_personal_invitation_cursors
    ADD CONSTRAINT telegram_personal_invitation_cursors_pkey PRIMARY KEY (session_id, chat_id);

ALTER TABLE ONLY public.telegram_reply_drafts
    ADD CONSTRAINT telegram_reply_drafts_grant_id_person_id_message_id_key UNIQUE (grant_id, person_id, message_id);

ALTER TABLE ONLY public.telegram_reply_drafts
    ADD CONSTRAINT telegram_reply_drafts_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.telegram_reply_drafts
    ADD CONSTRAINT telegram_reply_drafts_random_id_key UNIQUE (random_id);

ALTER TABLE ONLY public.telegram_selected_chats
    ADD CONSTRAINT telegram_selected_chats_pkey PRIMARY KEY (session_id, chat_id);

ALTER TABLE ONLY public.telegram_sessions
    ADD CONSTRAINT telegram_sessions_app_owner_id_key UNIQUE (app_owner_id);

ALTER TABLE ONLY public.telegram_sessions
    ADD CONSTRAINT telegram_sessions_pkey PRIMARY KEY (id);

CREATE UNIQUE INDEX "GmailDraft_messageId_key" ON public."GmailDraft" USING btree ("messageId");

CREATE INDEX "GmailMailbox_knowledgeEnabled_knowledgeDue_idx" ON public."GmailMailbox" USING btree ("knowledgeEnabled", "knowledgeDue");

CREATE UNIQUE INDEX "GmailMailbox_userId_key" ON public."GmailMailbox" USING btree ("userId");

CREATE INDEX "GmailMessage_mailboxId_sentAt_idx" ON public."GmailMessage" USING btree ("mailboxId", "sentAt");

CREATE UNIQUE INDEX "GmailMessage_mailboxId_source_key" ON public."GmailMessage" USING btree ("mailboxId", source);

CREATE INDEX "GmailMessage_meetingScanDue_idx" ON public."GmailMessage" USING btree ("meetingScanDue");

CREATE UNIQUE INDEX app_sessions_token_hash_key ON public.app_sessions USING btree (token_hash);

CREATE INDEX app_sessions_user_idx ON public.app_sessions USING btree (user_id);

CREATE UNIQUE INDEX auth_identities_user_id_provider_key ON public.auth_identities USING btree (user_id, provider);

CREATE INDEX google_live_scan_due ON public.google_connections USING btree (live_due) WHERE live_enabled;

CREATE UNIQUE INDEX google_oauth_flows_poll_hash_key ON public.google_oauth_flows USING btree (poll_hash);

CREATE UNIQUE INDEX google_oauth_flows_state_hash_key ON public.google_oauth_flows USING btree (state_hash);

CREATE INDEX google_preparation_scan_due ON public.google_connections USING btree (next_preparation_scan, user_id);

CREATE INDEX knowledge_decision_telegram ON public.knowledge_items USING btree (telegram_grant_id) WHERE (telegram_grant_id IS NOT NULL);

CREATE INDEX knowledge_items_gmail_mailbox_id_idx ON public.knowledge_items USING btree (gmail_mailbox_id);

CREATE INDEX knowledge_passages_search ON public.knowledge_passages USING gin (to_tsvector('simple'::regconfig, text));

CREATE UNIQUE INDEX materials_origin_key ON public.meeting_materials USING btree (meeting_id, origin_key);

CREATE UNIQUE INDEX mcp_connections_user_id_server_url_key ON public.mcp_connections USING btree (user_id, server_url);

CREATE INDEX mcp_connections_user_status_idx ON public.mcp_connections USING btree (user_id, status);

CREATE UNIQUE INDEX mcp_oauth_flows_state_hash_key ON public.mcp_oauth_flows USING btree (state_hash);

CREATE INDEX mcp_oauth_flows_user_expiry_idx ON public.mcp_oauth_flows USING btree (user_id, expires_at);

CREATE UNIQUE INDEX meeting_briefings_meeting_id_key ON public.meeting_briefings USING btree (meeting_id);

CREATE INDEX meeting_knowledge_item_idx ON public.meeting_knowledge_sources USING btree (item_id);

CREATE INDEX meeting_material_telegram_grant ON public.meeting_materials USING btree (telegram_grant_id) WHERE (telegram_grant_id IS NOT NULL);

CREATE INDEX meeting_materials_index_queue_idx ON public.meeting_materials USING btree (index_status, status, updated_at);

CREATE INDEX meeting_materials_meeting_created_idx ON public.meeting_materials USING btree (meeting_id, created_at);

CREATE UNIQUE INDEX meeting_materials_meeting_id_request_id_key ON public.meeting_materials USING btree (meeting_id, request_id);

CREATE INDEX meeting_materials_status_updated_idx ON public.meeting_materials USING btree (status, updated_at);

CREATE INDEX meeting_mcp_sources_connection_idx ON public.meeting_mcp_sources USING btree (connection_id);

CREATE INDEX meeting_participants_person_id_idx ON public.meeting_participants USING btree (person_id);

CREATE INDEX meeting_telegram_chats_grant ON public.meeting_telegram_chats USING btree (session_id, chat_id);

CREATE INDEX meetings_context_schedule_idx ON public.meetings USING btree (scheduled_at) WHERE ((status = 'draft'::text) AND (origin_key IS NULL));

CREATE UNIQUE INDEX meetings_origin_key ON public.meetings USING btree (user_id, origin_key);

CREATE UNIQUE INDEX meetings_user_id_request_id_key ON public.meetings USING btree (user_id, request_id);

CREATE INDEX meetings_user_schedule_idx ON public.meetings USING btree (user_id, scheduled_at);

CREATE INDEX notion_sync_due ON public.notion_connections USING btree (due);

CREATE INDEX people_identity_person ON public.people_identities USING btree (person_id);

CREATE UNIQUE INDEX people_one_telegram_contact ON public.people_identities USING btree (person_id) WHERE (provider = 'telegram'::text);

CREATE INDEX people_user_idx ON public.people USING btree (user_id);

CREATE INDEX personal_invitation_window ON public.telegram_context_messages USING btree (user_id, session_id, chat_id, sent_at) WHERE invitation_eligible;

CREATE INDEX request_budget_expiry ON public.request_budgets USING btree (expires_at);

CREATE INDEX telegram_context_account_due ON public.telegram_context_accounts USING btree (available_at, user_id);

CREATE INDEX telegram_context_chat_due ON public.telegram_context_cursors USING btree (user_id, next_at);

CREATE INDEX telegram_context_global_due ON public.telegram_context_cursors USING btree (next_at, user_id, session_id, chat_id);

CREATE INDEX telegram_context_text ON public.telegram_context_messages USING gin (to_tsvector('simple'::regconfig, body));

CREATE INDEX telegram_context_verification_order ON public.telegram_context_verifications USING btree (grant_id, generation, message_id);

CREATE INDEX telegram_context_verify_due ON public.telegram_context_messages USING btree (user_id, session_id, chat_id, verified_at, message_id);

CREATE INDEX telegram_dialog_preview_expiry ON public.telegram_dialog_previews USING btree (expires_at);

CREATE INDEX telegram_dialog_read_due ON public.telegram_dialog_read_jobs USING btree (due);

CREATE INDEX telegram_dialog_read_expiry ON public.telegram_dialog_read_jobs USING btree (expires_at);

CREATE INDEX telegram_glasses_unread ON public.telegram_glasses_notifications USING btree (grant_id, created_at) WHERE (NOT dismissed);

CREATE INDEX telegram_group_notification_unread ON public.telegram_group_notification_messages USING btree (grant_id, sent_at) WHERE ((NOT dismissed) AND (NOT outgoing));

CREATE INDEX telegram_live_candidates ON public.telegram_sessions USING btree (live_next_at, id) WHERE ((revoked_at IS NULL) AND (app_owner_id IS NOT NULL));

CREATE INDEX telegram_login_challenge_expiry ON public.telegram_login_challenges USING btree (expires_at);

CREATE INDEX telegram_personal_invitation_dialogue_expiry ON public.telegram_personal_invitation_cursors USING btree (dialogue_expires_at);

CREATE INDEX telegram_personal_invitation_due ON public.telegram_personal_invitation_cursors USING btree (next_at);

CREATE INDEX telegram_sessions_last_seen_idx ON public.telegram_sessions USING btree (last_seen_at);

CREATE UNIQUE INDEX telegram_sessions_token_hash_key ON public.telegram_sessions USING btree (token_hash);

ALTER TABLE ONLY public."GmailDraft"
    ADD CONSTRAINT "GmailDraft_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES public."GmailMessage"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."GmailMailbox"
    ADD CONSTRAINT "GmailMailbox_userId_fkey" FOREIGN KEY ("userId") REFERENCES public.app_users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public."GmailMessage"
    ADD CONSTRAINT "GmailMessage_mailboxId_fkey" FOREIGN KEY ("mailboxId") REFERENCES public."GmailMailbox"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.app_sessions
    ADD CONSTRAINT app_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.auth_identities
    ADD CONSTRAINT auth_identities_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.calendar_publications
    ADD CONSTRAINT calendar_publications_meeting_id_user_id_fkey FOREIGN KEY (meeting_id, user_id) REFERENCES public.meetings(id, user_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.google_connections
    ADD CONSTRAINT google_connections_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.google_oauth_flows
    ADD CONSTRAINT google_oauth_flows_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.app_sessions(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.google_oauth_flows
    ADD CONSTRAINT google_oauth_flows_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.knowledge_items
    ADD CONSTRAINT knowledge_items_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES public.mcp_connections(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.knowledge_items
    ADD CONSTRAINT knowledge_items_gmail_mailbox_id_fkey FOREIGN KEY (gmail_mailbox_id) REFERENCES public."GmailMailbox"(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.knowledge_items
    ADD CONSTRAINT knowledge_items_person_id_fkey FOREIGN KEY (person_id) REFERENCES public.people(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.knowledge_items
    ADD CONSTRAINT knowledge_items_source_id_fkey FOREIGN KEY (source_id) REFERENCES public.knowledge_items(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.knowledge_items
    ADD CONSTRAINT knowledge_items_telegram_grant_id_fkey FOREIGN KEY (telegram_grant_id) REFERENCES public.telegram_context_cursors(grant_id) ON DELETE SET NULL;

ALTER TABLE ONLY public.knowledge_items
    ADD CONSTRAINT knowledge_items_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.knowledge_passages
    ADD CONSTRAINT knowledge_passages_item_id_fkey FOREIGN KEY (item_id) REFERENCES public.knowledge_items(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.mcp_connections
    ADD CONSTRAINT mcp_connections_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.mcp_oauth_flows
    ADD CONSTRAINT mcp_oauth_flows_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES public.mcp_connections(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.mcp_oauth_flows
    ADD CONSTRAINT mcp_oauth_flows_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.meeting_briefings
    ADD CONSTRAINT meeting_briefings_meeting_id_fkey FOREIGN KEY (meeting_id) REFERENCES public.meetings(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.meeting_knowledge_sources
    ADD CONSTRAINT meeting_knowledge_sources_item_id_user_id_fkey FOREIGN KEY (item_id, user_id) REFERENCES public.knowledge_items(id, user_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.meeting_knowledge_sources
    ADD CONSTRAINT meeting_knowledge_sources_meeting_id_user_id_fkey FOREIGN KEY (meeting_id, user_id) REFERENCES public.meetings(id, user_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.meeting_materials
    ADD CONSTRAINT meeting_materials_meeting_id_fkey FOREIGN KEY (meeting_id) REFERENCES public.meetings(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.meeting_materials
    ADD CONSTRAINT meeting_materials_telegram_grant_id_fkey FOREIGN KEY (telegram_grant_id) REFERENCES public.telegram_context_cursors(grant_id) ON DELETE SET NULL;

ALTER TABLE ONLY public.meeting_mcp_sources
    ADD CONSTRAINT meeting_mcp_sources_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES public.mcp_connections(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.meeting_mcp_sources
    ADD CONSTRAINT meeting_mcp_sources_meeting_id_fkey FOREIGN KEY (meeting_id) REFERENCES public.meetings(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.meeting_participants
    ADD CONSTRAINT meeting_participants_meeting_id_fkey FOREIGN KEY (meeting_id) REFERENCES public.meetings(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.meeting_participants
    ADD CONSTRAINT meeting_participants_person_id_fkey FOREIGN KEY (person_id) REFERENCES public.people(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.meeting_telegram_chats
    ADD CONSTRAINT meeting_telegram_chats_meeting_id_fkey FOREIGN KEY (meeting_id) REFERENCES public.meetings(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.meeting_telegram_chats
    ADD CONSTRAINT meeting_telegram_chats_session_id_chat_id_fkey FOREIGN KEY (session_id, chat_id) REFERENCES public.telegram_selected_chats(session_id, chat_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_person_id_fkey FOREIGN KEY (person_id) REFERENCES public.people(id) ON UPDATE CASCADE ON DELETE SET NULL;

ALTER TABLE ONLY public.meetings
    ADD CONSTRAINT meetings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.notion_connections
    ADD CONSTRAINT notion_connections_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.notion_oauth_states
    ADD CONSTRAINT notion_oauth_states_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.people_identities
    ADD CONSTRAINT people_identities_person_id_user_id_fkey FOREIGN KEY (person_id, user_id) REFERENCES public.people(id, user_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.people
    ADD CONSTRAINT people_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_users(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_context_accounts
    ADD CONSTRAINT telegram_context_accounts_user_id_provider_fkey FOREIGN KEY (user_id, provider) REFERENCES public.auth_identities(user_id, provider) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_context_cursors
    ADD CONSTRAINT telegram_context_cursors_session_id_chat_id_fkey FOREIGN KEY (session_id, chat_id) REFERENCES public.telegram_selected_chats(session_id, chat_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_context_cursors
    ADD CONSTRAINT telegram_context_cursors_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.telegram_context_accounts(user_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_context_cursors
    ADD CONSTRAINT telegram_context_cursors_user_id_provider_chat_id_fkey FOREIGN KEY (user_id, provider, chat_id) REFERENCES public.people_identities(user_id, provider, external_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_context_messages
    ADD CONSTRAINT telegram_context_messages_user_id_session_id_chat_id_fkey FOREIGN KEY (user_id, session_id, chat_id) REFERENCES public.telegram_context_cursors(user_id, session_id, chat_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_context_verifications
    ADD CONSTRAINT telegram_context_verifications_grant_id_fkey FOREIGN KEY (grant_id) REFERENCES public.telegram_context_cursors(grant_id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_dialog_previews
    ADD CONSTRAINT telegram_dialog_previews_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.telegram_sessions(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_dialog_read_jobs
    ADD CONSTRAINT telegram_dialog_read_jobs_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.telegram_sessions(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_dialog_read_jobs
    ADD CONSTRAINT telegram_dialog_read_jobs_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.app_users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_glasses_notifications
    ADD CONSTRAINT telegram_glasses_notifications_grant_id_fkey FOREIGN KEY (grant_id) REFERENCES public.telegram_context_cursors(grant_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_group_notification_messages
    ADD CONSTRAINT telegram_group_notification_messag_voice_enrollment_person_fkey FOREIGN KEY (voice_enrollment_person) REFERENCES public.people(id) ON DELETE SET NULL;

ALTER TABLE ONLY public.telegram_group_notification_messages
    ADD CONSTRAINT telegram_group_notification_messages_session_id_chat_id_fkey FOREIGN KEY (session_id, chat_id) REFERENCES public.telegram_personal_invitation_cursors(session_id, chat_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_login_challenges
    ADD CONSTRAINT telegram_login_challenges_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES public.app_users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_personal_invitation_cursors
    ADD CONSTRAINT telegram_personal_invitation_cursors_session_id_chat_id_fkey FOREIGN KEY (session_id, chat_id) REFERENCES public.telegram_selected_chats(session_id, chat_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_reply_drafts
    ADD CONSTRAINT telegram_reply_drafts_grant_id_fkey FOREIGN KEY (grant_id) REFERENCES public.telegram_context_cursors(grant_id) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_reply_drafts
    ADD CONSTRAINT telegram_reply_drafts_person_id_fkey FOREIGN KEY (person_id) REFERENCES public.people(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_selected_chats
    ADD CONSTRAINT telegram_selected_chats_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.telegram_sessions(id) ON UPDATE CASCADE ON DELETE CASCADE;

ALTER TABLE ONLY public.telegram_sessions
    ADD CONSTRAINT telegram_sessions_app_owner_id_fkey FOREIGN KEY (app_owner_id) REFERENCES public.app_users(id) ON DELETE CASCADE;

CREATE FUNCTION public.clear_edited_meeting_title_translations() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.title IS DISTINCT FROM NEW.title THEN NEW.title_translations := NULL; END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.clear_gmail_knowledge() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM knowledge_items WHERE gmail_mailbox_id=NEW.id;
  NEW."knowledgeClaim" := NULL;
  NEW."knowledgeHistory" := NULL;
  NEW."knowledgeBaseline" := NULL;
  NEW."knowledgePage" := NULL;
  NEW."knowledgeFailures" := 0;
  NEW."knowledgeDue" := now();
  RETURN NEW;
END $$;

CREATE FUNCTION public.clear_passage_translations() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.text IS DISTINCT FROM NEW.text OR OLD.location IS DISTINCT FROM NEW.location THEN
    NEW.display_translations := '{}';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.discard_revoked_gmail_summaries() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  UPDATE "GmailMessage" SET summary_translations=NULL WHERE "mailboxId"=NEW.id AND summary_translations IS NOT NULL;
  RETURN NEW;
END $$;

CREATE FUNCTION public.discard_unavailable_gmail_summary() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.handled OR NOT (NEW.labels @> ARRAY['INBOX','UNREAD']::text[]) OR NEW.labels && ARRAY['SPAM','TRASH','SENT','DRAFT']::text[]
    OR (OLD.subject,OLD.preview,OLD.thread,OLD.source,OLD."mailboxId") IS DISTINCT FROM (NEW.subject,NEW.preview,NEW.thread,NEW.source,NEW."mailboxId") THEN
    NEW.summary_translations := NULL;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION public.notify_glasses_telegram_message() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
 IF TG_OP='DELETE' THEN
   DELETE FROM telegram_glasses_notifications n USING telegram_context_cursors c
   WHERE n.grant_id=c.grant_id AND (c.session_id,c.chat_id)=(OLD.session_id,OLD.chat_id) AND n.message_id=OLD.message_id;
 -- Reserve the incoming ID before the cursor advances. The API checks source
 -- verification and content at read time, including later voice transcription.
 ELSIF NOT NEW.outgoing THEN
   INSERT INTO telegram_glasses_notifications(grant_id,message_id)
   SELECT grant_id,NEW.message_id FROM telegram_context_cursors c WHERE c.session_id=NEW.session_id AND c.chat_id=NEW.chat_id
     AND c.checked AND NEW.message_id>c.high_id AND NEW.sent_at>=date_trunc('second',c.portrait_bootstrap_at)
   ON CONFLICT DO NOTHING;
 END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION public.on_telegram_context_grant() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_TABLE_NAME='telegram_selected_chats' THEN
    PERFORM register_telegram_context(NULL,NEW.session_id,NEW.chat_id);
  ELSIF NEW.provider='telegram' THEN
    IF TG_TABLE_NAME='people_identities' THEN
      PERFORM register_telegram_context(NEW.user_id,NULL,NEW.external_id);
    ELSE
      PERFORM register_telegram_context(NEW.user_id,NULL,NULL);
    END IF;
  END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION public.register_telegram_context(owner_id uuid, selected_session uuid, selected_chat text) RETURNS void
    LANGUAGE plpgsql
    AS $_$
BEGIN
  INSERT INTO telegram_context_accounts(user_id)
    SELECT user_id FROM auth_identities WHERE provider='telegram' AND (owner_id IS NULL OR user_id=owner_id)
    AND (selected_session IS NULL OR subject=(SELECT telegram_user->>'id' FROM telegram_sessions WHERE id=selected_session))
    ON CONFLICT DO NOTHING;
  INSERT INTO telegram_context_cursors(user_id,session_id,chat_id)
    SELECT a.user_id,s.id,g.chat_id FROM telegram_selected_chats g JOIN telegram_sessions s ON s.id=g.session_id
    JOIN auth_identities a ON a.provider='telegram' AND a.subject=s.telegram_user->>'id'
    JOIN people_identities p ON p.user_id=a.user_id AND p.provider='telegram' AND p.external_id=g.chat_id
    WHERE s.revoked_at IS NULL AND s.expires_at>now() AND g.chat_id ~ '^[1-9][0-9]*$'
      AND (owner_id IS NULL OR a.user_id=owner_id) AND (selected_session IS NULL OR s.id=selected_session)
      AND (selected_chat IS NULL OR g.chat_id=selected_chat)
    ON CONFLICT DO NOTHING;
END $_$;

CREATE FUNCTION public.select_personal_invitation_reader() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  NEW.owns_invitations := NOT EXISTS (
    SELECT 1 FROM telegram_context_cursors mapped JOIN telegram_sessions s ON s.id=mapped.session_id
    WHERE mapped.user_id=s.app_owner_id AND mapped.session_id=NEW.session_id AND mapped.chat_id=NEW.chat_id);
  RETURN NEW;
END $$;

CREATE FUNCTION public.transfer_personal_invitation_reader() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  UPDATE telegram_personal_invitation_cursors pc SET owns_invitations=true,
    high_id=greatest(pc.high_id,OLD.high_id),next_at=clock_timestamp()
  FROM telegram_sessions s WHERE s.id=pc.session_id AND s.app_owner_id=OLD.user_id
    AND pc.session_id=OLD.session_id AND pc.chat_id=OLD.chat_id AND NOT pc.owns_invitations;
  RETURN OLD;
END $$;

CREATE VIEW public.telegram_active_group_notification_messages AS
 SELECT n.id,
    n.session_id,
    n.chat_id,
    n.grant_id,
    n.message_id,
    n.sender_id,
    n.sender_name,
    n.outgoing,
    n.body,
    n.voice_document_id,
    n.sent_at,
    n.dismissed,
    n.draft_id,
    n.random_id,
    n.approved_text,
    n.sent,
    u.id AS user_id,
    c.peer,
    c.title,
    (u.preferences ->> 'language'::text) AS language
   FROM (((public.telegram_group_notification_messages n
     JOIN public.telegram_personal_invitation_cursors c USING (session_id, chat_id, grant_id))
     JOIN public.telegram_sessions s ON ((s.id = c.session_id)))
     JOIN public.app_users u ON ((u.id = s.app_owner_id)))
  WHERE (((c.peer ->> 'kind'::text) = ANY (ARRAY['chat'::text, 'channel'::text])) AND (s.revoked_at IS NULL) AND (s.expires_at > now()) AND u.personal_telegram_enabled AND (EXISTS ( SELECT 1
           FROM public.auth_identities a
          WHERE ((a.user_id = u.id) AND (a.provider = 'telegram'::text) AND (a.subject = (s.telegram_user ->> 'id'::text))))));

CREATE VIEW public.telegram_portrait_grants AS
 SELECT c.grant_id,
    c.user_id,
    c.session_id,
    c.chat_id,
    i.person_id
   FROM (((((public.telegram_context_cursors c
     JOIN public.telegram_selected_chats g ON (((g.session_id = c.session_id) AND (g.chat_id = c.chat_id))))
     JOIN public.telegram_sessions s ON ((s.id = c.session_id)))
     JOIN public.app_users u ON ((u.id = c.user_id)))
     JOIN public.auth_identities a ON (((a.user_id = c.user_id) AND (a.provider = 'telegram'::text) AND (a.subject = (s.telegram_user ->> 'id'::text)))))
     JOIN public.people_identities i ON (((i.user_id = c.user_id) AND (i.provider = 'telegram'::text) AND (i.external_id = c.chat_id))))
  WHERE ((s.revoked_at IS NULL) AND (s.expires_at > statement_timestamp()) AND (c.chat_id <> a.subject) AND ((u.personal_telegram_enabled IS NULL) OR (u.personal_telegram_enabled AND (s.app_owner_id = u.id))));

CREATE VIEW public.telegram_reply_notification_sources AS
 SELECT n.id,
    g.user_id,
    n.grant_id,
    n.message_id,
    g.person_id,
    p.name,
    m.body AS text,
    m.sent_at,
    encode(sha256((convert_to(m.body, 'UTF8'::name) ||
        CASE
            WHEN (m.voice_document_id IS NULL) THEN '\x'::bytea
            ELSE (decode('00'::text, 'hex'::text) || convert_to(m.voice_document_id, 'UTF8'::name))
        END)), 'hex'::text) AS revision,
    n.dismissed,
    n.created_at,
    g.chat_id,
    n.created_at AS received_at
   FROM ((((public.telegram_glasses_notifications n
     JOIN public.telegram_portrait_grants g USING (grant_id))
     JOIN public.telegram_selected_chats sc ON (((sc.session_id = g.session_id) AND (sc.chat_id = g.chat_id))))
     JOIN public.people p ON (((p.user_id = g.user_id) AND (p.id = g.person_id))))
     JOIN public.telegram_context_messages m ON (((m.user_id = g.user_id) AND (m.session_id = g.session_id) AND (m.chat_id = g.chat_id) AND (m.message_id = n.message_id))))
  WHERE ((n.message_id > sc.inbox_read_max) AND (NOT (n.message_id = ANY (sc.inbox_replied_ids))) AND (NOT m.outgoing) AND m.invitation_eligible AND (m.portrait_source_verified OR (m.voice_document_id IS NOT NULL)) AND (btrim(m.body) <> ''::text))
UNION ALL
 SELECT n.id,
    n.user_id,
    n.grant_id,
    n.message_id,
    NULL::uuid AS person_id,
    concat_ws(' · '::text, n.title, COALESCE(NULLIF(n.sender_name, ''::text), n.sender_id)) AS name,
    n.body AS text,
    n.sent_at,
    encode(sha256(convert_to(n.body, 'UTF8'::name)), 'hex'::text) AS revision,
    n.dismissed,
    n.sent_at AS created_at,
    n.chat_id,
    m.reply_received_at AS received_at
   FROM (public.telegram_active_group_notification_messages n
     JOIN public.telegram_group_notification_messages m ON ((m.id = n.id)))
  WHERE ((NOT n.outgoing) AND (EXISTS ( SELECT
           FROM public.telegram_selected_chats sc
          WHERE (((sc.session_id = n.session_id) AND (sc.chat_id = n.chat_id)) AND (n.message_id > sc.inbox_read_max) AND (NOT (n.message_id = ANY (sc.inbox_replied_ids)))))));

CREATE TRIGGER clear_edited_meeting_title_translations BEFORE UPDATE OF title ON public.meetings FOR EACH ROW EXECUTE FUNCTION public.clear_edited_meeting_title_translations();

CREATE TRIGGER clear_passage_translations_on_edit BEFORE UPDATE OF text, location ON public.knowledge_passages FOR EACH ROW EXECUTE FUNCTION public.clear_passage_translations();

CREATE TRIGGER discard_revoked_gmail_summaries AFTER UPDATE OF revoked ON public."GmailMailbox" FOR EACH ROW WHEN ((new.revoked AND (NOT old.revoked))) EXECUTE FUNCTION public.discard_revoked_gmail_summaries();

CREATE TRIGGER discard_unavailable_gmail_summary BEFORE UPDATE OF labels, handled, subject, preview, thread, source, "mailboxId" ON public."GmailMessage" FOR EACH ROW WHEN ((old.summary_translations IS NOT NULL)) EXECUTE FUNCTION public.discard_unavailable_gmail_summary();

CREATE TRIGGER glasses_incoming AFTER INSERT OR DELETE ON public.telegram_context_messages FOR EACH ROW EXECUTE FUNCTION public.notify_glasses_telegram_message();

CREATE TRIGGER gmail_knowledge_revoked BEFORE UPDATE ON public."GmailMailbox" FOR EACH ROW WHEN (((new.revoked AND (NOT old.revoked)) OR (old."knowledgeEnabled" AND (NOT new."knowledgeEnabled")))) EXECUTE FUNCTION public.clear_gmail_knowledge();

CREATE TRIGGER personal_invitation_select_reader BEFORE INSERT ON public.telegram_personal_invitation_cursors FOR EACH ROW EXECUTE FUNCTION public.select_personal_invitation_reader();

CREATE TRIGGER personal_invitation_transfer_reader AFTER DELETE ON public.telegram_context_cursors FOR EACH ROW EXECUTE FUNCTION public.transfer_personal_invitation_reader();

CREATE TRIGGER telegram_context_authorized AFTER INSERT OR UPDATE OF subject ON public.auth_identities FOR EACH ROW EXECUTE FUNCTION public.on_telegram_context_grant();

CREATE TRIGGER telegram_context_linked AFTER INSERT ON public.people_identities FOR EACH ROW EXECUTE FUNCTION public.on_telegram_context_grant();

CREATE TRIGGER telegram_context_selected AFTER INSERT ON public.telegram_selected_chats FOR EACH ROW EXECUTE FUNCTION public.on_telegram_context_grant();

INSERT INTO public.telegram_api_clock (singleton, next_at) VALUES (true, 'epoch');

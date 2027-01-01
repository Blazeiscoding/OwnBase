// Written by test/schema.test.ts from the migrations in db.ts, which it follows:
// after adding one, run `pnpm --filter @ownbase/server test schema -u`.
// A table's columns are in the order they were added.

/** What every migration adds up to, which a new workspace starts from. */
export const SCHEMA = `
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  status_text TEXT NOT NULL DEFAULT '',
  status_emoji TEXT NOT NULL DEFAULT '',
  is_bot INTEGER NOT NULL DEFAULT 0,
  deactivated INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  dnd_until INTEGER,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  can_invite INTEGER NOT NULL DEFAULT 0,
  status_expires_at INTEGER,
  time_zone TEXT,
  away INTEGER NOT NULL DEFAULT 0,
  avatar_version TEXT,
  two_step_secret TEXT,
  two_step_step INTEGER,
  notify_default TEXT NOT NULL DEFAULT 'mentions',
  email TEXT,
  email_verified_at INTEGER,
  reactions_seen_at INTEGER NOT NULL DEFAULT 0,
  notify_schedule TEXT,
  timed_out_until INTEGER,
  timed_out_reason TEXT,
  getting_started_done INTEGER NOT NULL DEFAULT 0,
  welcome_pending INTEGER NOT NULL DEFAULT 0,
  pronouns TEXT,
  title TEXT,
  about TEXT,
  phone TEXT,
  remote_peer TEXT,
  remote_workspace TEXT,
  notify_email INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  id TEXT,
  user_agent TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE channels (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  topic TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  creator_id TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,
  dm_key TEXT UNIQUE,
  last_msg_seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  who_can_post TEXT NOT NULL DEFAULT 'everyone',
  slowmode_seconds INTEGER NOT NULL DEFAULT 0,
  shared_with TEXT,
  shared_ended INTEGER NOT NULL DEFAULT 0,
  post_groups TEXT
);

CREATE TABLE channel_members (
  channel_id TEXT NOT NULL REFERENCES channels(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  joined_at INTEGER NOT NULL,
  notify_level TEXT NOT NULL DEFAULT 'mentions',
  muted INTEGER NOT NULL DEFAULT 0,
  is_manager INTEGER NOT NULL DEFAULT 0,
  replies_read_seq INTEGER NOT NULL DEFAULT 0,
  starred INTEGER NOT NULL DEFAULT 0,
  section_id TEXT,
  hidden_seq INTEGER,
  notify_chosen INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (channel_id, user_id)
);

CREATE INDEX idx_members_user ON channel_members(user_id);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  text TEXT NOT NULL,
  thread_root_id TEXT,
  nonce TEXT,
  seq INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  edited_at INTEGER,
  deleted_at INTEGER,
  actions TEXT NOT NULL DEFAULT '[]',
  broadcast INTEGER NOT NULL DEFAULT 0,
  reply_to_id TEXT,
  reply_ping INTEGER NOT NULL DEFAULT 0,
  forwarded_from_id TEXT,
  call_kind TEXT,
  gif TEXT
);

CREATE INDEX idx_messages_channel ON messages(channel_id, id);

CREATE TABLE reactions (
  message_id TEXT NOT NULL REFERENCES messages(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  emoji TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  author_id TEXT,
  PRIMARY KEY (message_id, user_id, emoji)
);

CREATE TABLE invites (
  code TEXT PRIMARY KEY,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  max_uses INTEGER,
  uses INTEGER NOT NULL DEFAULT 0,
  revoked_at INTEGER,
  revoked_by TEXT,
  email TEXT
);

CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  message_id TEXT
);

CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE files (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  message_id TEXT REFERENCES messages(id),
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  created_at INTEGER NOT NULL,
  voice TEXT,
  preview_of TEXT REFERENCES files(id) ON DELETE CASCADE,
  description TEXT
);

CREATE INDEX idx_files_message ON files(message_id);

CREATE INDEX idx_files_channel ON files(channel_id);

CREATE TABLE pins (
  channel_id TEXT NOT NULL REFERENCES channels(id),
  message_id TEXT NOT NULL REFERENCES messages(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (channel_id, message_id)
);

CREATE TABLE saved_items (
  user_id TEXT NOT NULL REFERENCES users(id),
  message_id TEXT NOT NULL REFERENCES messages(id),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, message_id)
);

CREATE TABLE scheduled_messages (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  text TEXT NOT NULL,
  thread_root_id TEXT,
  send_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  failure_reason TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  message_id TEXT,
  broadcast INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  repeat TEXT,
  repeat_slot INTEGER
);

CREATE INDEX idx_scheduled_user ON scheduled_messages(user_id);

CREATE TABLE apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  bot_user_id TEXT NOT NULL REFERENCES users(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  signing_secret TEXT NOT NULL DEFAULT '',
  interactivity_url TEXT NOT NULL DEFAULT '',
  scopes TEXT NOT NULL DEFAULT '[]',
  receive TEXT NOT NULL DEFAULT 'url',
  app_token_hash TEXT
);

CREATE TABLE app_tokens (
  token_hash TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE webhooks (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  channel_id TEXT NOT NULL REFERENCES channels(id),
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_webhooks_app ON webhooks(app_id);

CREATE TABLE slash_commands (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  command TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  usage_hint TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_commands_app ON slash_commands(app_id);

CREATE TABLE event_subscriptions (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  url TEXT NOT NULL,
  event_types TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  dropped_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_subscriptions_app ON event_subscriptions(app_id);

CREATE TABLE friendships (
  user_low TEXT NOT NULL REFERENCES users(id),
  user_high TEXT NOT NULL REFERENCES users(id),
  requested_by TEXT NOT NULL REFERENCES users(id),
  accepted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_low, user_high),
  CHECK (user_low < user_high),
  CHECK (requested_by = user_low OR requested_by = user_high)
);

CREATE INDEX idx_friends_high ON friendships(user_high);

CREATE TABLE message_requests (
  user_id TEXT NOT NULL REFERENCES users(id),
  nonce TEXT NOT NULL,
  message_id TEXT NOT NULL REFERENCES messages(id),
  request_hash TEXT,
  PRIMARY KEY (user_id, nonce)
);

CREATE INDEX idx_scheduled_due ON scheduled_messages(status, send_at);

CREATE UNIQUE INDEX idx_sessions_id ON sessions(id);

CREATE TABLE pending_file_deletions (
  file_id TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  queued_at INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE scheduled_requests (
  user_id TEXT NOT NULL REFERENCES users(id),
  nonce TEXT NOT NULL,
  scheduled_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  PRIMARY KEY (user_id, nonce)
);

CREATE TABLE thread_follows (
  user_id TEXT NOT NULL REFERENCES users(id),
  root_id TEXT NOT NULL REFERENCES messages(id),
  following INTEGER NOT NULL DEFAULT 1,
  last_read_seq INTEGER NOT NULL DEFAULT 0,
  revision INTEGER NOT NULL,
  unread_hold INTEGER,
  muted INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, root_id)
);

CREATE INDEX idx_thread_follows_user ON thread_follows(user_id, following);

CREATE INDEX idx_thread_follows_root ON thread_follows(root_id);

CREATE TABLE event_deliveries (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES event_subscriptions(id) ON DELETE CASCADE,
  channel_id TEXT REFERENCES channels(id) ON DELETE CASCADE,
  event_seq INTEGER NOT NULL,
  body TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  failed_at INTEGER,
  last_error TEXT,
  message_id TEXT,
  retry_requested INTEGER NOT NULL DEFAULT 0,
  UNIQUE (subscription_id, event_seq)
);

CREATE INDEX idx_event_deliveries_due
  ON event_deliveries(failed_at, next_attempt_at, event_seq);

CREATE INDEX idx_event_deliveries_channel ON event_deliveries(channel_id);

CREATE TRIGGER discard_revoked_event_deliveries AFTER DELETE ON channel_members
BEGIN
  DELETE FROM event_deliveries
  WHERE channel_id = OLD.channel_id AND subscription_id IN (
    SELECT s.id FROM event_subscriptions s
    JOIN apps a ON a.id = s.app_id
    WHERE a.bot_user_id = OLD.user_id
  );
END;

CREATE INDEX idx_event_deliveries_backlog
  ON event_deliveries(subscription_id, failed_at);

CREATE INDEX idx_events_message ON events(message_id);

CREATE INDEX idx_invites_created ON invites(created_at);

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  details TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE scheduled_files (
  file_id TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
  scheduled_id TEXT NOT NULL REFERENCES scheduled_messages(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_scheduled_files_item ON scheduled_files(scheduled_id);

CREATE INDEX idx_scheduled_held ON scheduled_messages(status, next_attempt_at);

CREATE INDEX idx_messages_thread_page ON messages(thread_root_id, id);

CREATE INDEX idx_event_deliveries_message ON event_deliveries(message_id)
  WHERE message_id IS NOT NULL;

CREATE TABLE message_mentions (
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (message_id, user_id)
) WITHOUT ROWID;

CREATE INDEX idx_message_mentions_user ON message_mentions(user_id, channel_id);

CREATE TABLE purged_message_requests (
  user_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, nonce)
) WITHOUT ROWID;

CREATE INDEX idx_purged_message_requests_sent ON purged_message_requests(sent_at);

CREATE INDEX idx_channel_managers ON channel_members(channel_id, user_id) WHERE is_manager = 1;

CREATE INDEX idx_pending_file_deletions_due
  ON pending_file_deletions(next_attempt_at, file_id) WHERE rejected = 0;

CREATE INDEX idx_event_deliveries_retry
  ON event_deliveries(subscription_id, event_seq, id) WHERE retry_requested = 1;

CREATE INDEX idx_messages_reply_to ON messages(reply_to_id) WHERE reply_to_id IS NOT NULL;

CREATE INDEX idx_messages_forwarded_from ON messages(forwarded_from_id)
  WHERE forwarded_from_id IS NOT NULL;

CREATE TABLE link_previews (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  site_name TEXT NOT NULL,
  image_width INTEGER,
  image_height INTEGER,
  removed INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  image_id INTEGER REFERENCES link_preview_images(id),
  UNIQUE (message_id, url)
);

CREATE TABLE reminders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  remind_at INTEGER NOT NULL,
  due_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, message_id)
);

CREATE INDEX idx_reminders_waiting ON reminders(remind_at) WHERE due_at IS NULL;

CREATE INDEX idx_reminders_message ON reminders(message_id);

CREATE TABLE polls (
  message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  options TEXT NOT NULL,
  multiple INTEGER NOT NULL DEFAULT 0,
  anonymous INTEGER NOT NULL DEFAULT 0,
  closed_at INTEGER
);

CREATE TABLE poll_votes (
  message_id TEXT NOT NULL REFERENCES polls(message_id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  option INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, user_id, option)
);

CREATE INDEX idx_poll_votes_user ON poll_votes(user_id);

CREATE TABLE sidebar_sections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  position INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_sidebar_sections_user ON sidebar_sections(user_id, position);

CREATE TABLE user_avatars (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  bytes BLOB NOT NULL
);

CREATE TABLE two_step_codes (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at INTEGER,
  PRIMARY KEY (user_id, code_hash)
);

CREATE TABLE user_blocks (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, blocked_id)
);

CREATE TABLE message_reports (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT,
  resolution TEXT
);

CREATE UNIQUE INDEX idx_message_reports_open
  ON message_reports(message_id, reporter_id) WHERE resolved_at IS NULL;

CREATE INDEX idx_message_reports_reporter ON message_reports(reporter_id);

CREATE TABLE channel_removals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL,
  channel_name TEXT NOT NULL,
  channel_type TEXT NOT NULL,
  removed_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_channel_removals_user ON channel_removals(user_id, created_at);

CREATE TABLE push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL UNIQUE REFERENCES sessions(token_hash) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  preview TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_push_subscriptions_user ON push_subscriptions(user_id);

CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='', contentless_delete=1);

CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, ownbase_search_text(new.text));
END;

CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid = old.rowid;
END;

CREATE TRIGGER messages_au AFTER UPDATE OF text ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid = old.rowid;
  INSERT INTO messages_fts(rowid, text) VALUES (new.rowid, ownbase_search_text(new.text));
END;

CREATE TABLE custom_emoji (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL,
  bytes BLOB NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE user_groups (
  id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  color TEXT
);

CREATE TABLE user_group_members (
  group_id TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id),
  PRIMARY KEY (group_id, user_id)
) WITHOUT ROWID;

CREATE INDEX idx_user_group_members_user ON user_group_members(user_id);

CREATE INDEX idx_apps_app_token ON apps(app_token_hash);

CREATE UNIQUE INDEX idx_users_email ON users(lower(email));

CREATE TABLE email_links (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX idx_email_links_user ON email_links(user_id, purpose);

CREATE INDEX idx_email_links_expiry ON email_links(expires_at);

CREATE INDEX idx_reactions_author ON reactions(author_id, created_at);

CREATE TABLE user_keywords (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  keyword TEXT NOT NULL,
  position INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, keyword)
);

CREATE TABLE shared_links (
  id TEXT PRIMARY KEY,
  channel_id TEXT REFERENCES channels(id),
  state TEXT NOT NULL,
  peer_url TEXT,
  peer_name TEXT NOT NULL DEFAULT '',
  peer_workspace_id TEXT,
  peer_link_id TEXT,
  secret TEXT,
  code_hash TEXT UNIQUE,
  code_expires_at INTEGER,
  sent_upto INTEGER NOT NULL DEFAULT 0,
  received_upto INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  last_error TEXT,
  last_error_at INTEGER,
  last_delivered_at INTEGER,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);

CREATE TABLE shared_outbox (
  link_id TEXT NOT NULL REFERENCES shared_links(id) ON DELETE CASCADE,
  n INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (link_id, n)
);

CREATE TABLE shared_ids (
  peer TEXT NOT NULL,
  kind TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  local_id TEXT NOT NULL,
  PRIMARY KEY (peer, kind, remote_id)
);

CREATE UNIQUE INDEX idx_shared_ids_local ON shared_ids(peer, kind, local_id);

CREATE INDEX idx_shared_links_channel ON shared_links(channel_id);

CREATE TABLE user_group_channels (
  group_id TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, channel_id)
) WITHOUT ROWID;

CREATE INDEX idx_message_requests_message ON message_requests(message_id);

CREATE INDEX idx_saved_items_message ON saved_items(message_id);

CREATE INDEX idx_pins_message ON pins(message_id);

CREATE INDEX idx_message_reports_message ON message_reports(message_id);

CREATE INDEX idx_messages_channel_seq ON messages(channel_id, seq);

CREATE UNIQUE INDEX idx_files_preview_of ON files(preview_of);

CREATE TRIGGER file_preview_removed AFTER DELETE ON files WHEN OLD.preview_of IS NOT NULL
BEGIN
  INSERT OR IGNORE INTO pending_file_deletions (file_id, queued_at)
  VALUES (OLD.id, CAST(unixepoch('subsec') * 1000 AS INTEGER));
END;

CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE INDEX idx_files_user ON files(user_id);

CREATE TABLE link_preview_images (
  id INTEGER PRIMARY KEY,
  hash TEXT NOT NULL UNIQUE,
  image BLOB NOT NULL,
  image_type TEXT NOT NULL
);

CREATE INDEX idx_link_previews_image ON link_previews(image_id);

CREATE TRIGGER link_preview_image_dropped AFTER DELETE ON link_previews
  WHEN OLD.image_id IS NOT NULL
BEGIN
  DELETE FROM link_preview_images WHERE id = OLD.image_id
    AND NOT EXISTS (SELECT 1 FROM link_previews WHERE image_id = OLD.image_id);
END;

CREATE TRIGGER link_preview_image_changed AFTER UPDATE OF image_id ON link_previews
  WHEN OLD.image_id IS NOT NULL AND OLD.image_id IS NOT NEW.image_id
BEGIN
  DELETE FROM link_preview_images WHERE id = OLD.image_id
    AND NOT EXISTS (SELECT 1 FROM link_previews WHERE image_id = OLD.image_id);
END;
`;

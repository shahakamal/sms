CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS admin_settings (
  key VARCHAR(64) PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS gateways (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway_code VARCHAR(32) UNIQUE NOT NULL,
  device_name VARCHAR(128) NOT NULL DEFAULT '',
  model VARCHAR(128) NOT NULL DEFAULT '',
  os_version VARCHAR(64) NOT NULL DEFAULT '',
  token_hash VARCHAR(128) NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING_APPROVAL',
  approved BOOLEAN NOT NULL DEFAULT TRUE,
  battery_level INT,
  is_charging BOOLEAN,
  signal_strength INT,
  network_type VARCHAR(64),
  uptime_seconds BIGINT,
  pending_count INT DEFAULT 0,
  sim_slots_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  daily_limit INT,
  sim_failover BOOLEAN NOT NULL DEFAULT FALSE,
  last_heartbeat_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(128) NOT NULL,
  key_prefix VARCHAR(24) NOT NULL,
  key_hash VARCHAR(128) NOT NULL UNIQUE,
  rate_limit_per_min INT NOT NULL DEFAULT 60,
  default_webhook_url TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sms_messages (
  id VARCHAR(64) PRIMARY KEY,
  gateway_id UUID REFERENCES gateways(id) ON DELETE SET NULL,
  api_key_id UUID REFERENCES api_keys(id) ON DELETE SET NULL,
  recipient VARCHAR(64) NOT NULL,
  message TEXT NOT NULL,
  sim_slot INT,
  priority INT NOT NULL DEFAULT 1,
  status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  parts_count INT NOT NULL DEFAULT 1,
  parts_sent INT NOT NULL DEFAULT 0,
  retry_count INT NOT NULL DEFAULT 0,
  carrier_error_code INT,
  error_message TEXT,
  webhook_url TEXT,
  scheduled_at TIMESTAMPTZ,
  dispatched_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sms_queue_poll
  ON sms_messages (status, priority, created_at);

CREATE TABLE IF NOT EXISTS incoming_sms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  gateway_id UUID NOT NULL REFERENCES gateways(id) ON DELETE CASCADE,
  sender VARCHAR(64) NOT NULL,
  message TEXT NOT NULL,
  sim_slot INT NOT NULL DEFAULT 0,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sms_templates (
  id VARCHAR(32) PRIMARY KEY,
  name VARCHAR(128) NOT NULL,
  category VARCHAR(32) NOT NULL DEFAULT 'general',
  body TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS blocked_numbers (
  id VARCHAR(32) PRIMARY KEY,
  phone_number VARCHAR(64) NOT NULL,
  normalized_phone VARCHAR(64) UNIQUE NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS otp_rate_limits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  normalized_phone VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_otp_rate_phone_time
  ON otp_rate_limits (normalized_phone, created_at);

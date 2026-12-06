import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Pool } from 'pg';
import type {
  AnalyticsReport,
  ApiKeyRecord,
  BlockedNumberRecord,
  DailySmsStat,
  GatewayRecord,
  GatewayStatus,
  GatewayUsageStat,
  IncomingSmsRecord,
  OtpRateLimitResult,
  OverviewStats,
  SimSlotInfo,
  SmsMessageRecord,
  SmsStatus,
  SmsTemplateCategory,
  SmsTemplateRecord,
} from './types.ts';

function parseSimSlots(raw: unknown): SimSlotInfo[] {
  if (Array.isArray(raw)) return raw as SimSlotInfo[];
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as SimSlotInfo[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function toEpochMs(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  if (typeof val === 'number') return val;
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'string') {
    const num = Number(val);
    if (!Number.isNaN(num)) return num;
    const ms = Date.parse(val);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
}

export function generateSmsId(): string {
  const short = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `SMS-${Date.now().toString(36).toUpperCase()}-${short}`;
}

function escapeLikePattern(term: string): string {
  return term.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

export function normalizePhoneKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  let digits = trimmed.replace(/\D/g, '');
  if (digits.length >= 4) {
    if (digits.startsWith('00')) {
      digits = digits.slice(2);
    }
    if (digits.length === 11 && digits.startsWith('01')) {
      digits = `88${digits}`;
    }
    return digits;
  }
  return trimmed.toLowerCase().replace(/\s+/g, '');
}

const OTP_COOLDOWN_MS = 5 * 60 * 1000;
const OTP_WINDOW_MS = 30 * 60 * 1000;
const OTP_MAX_PER_WINDOW = 3;

function formatWaitDuration(seconds: number): string {
  const safe = Math.max(1, Math.ceil(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  if (mins === 0) return `${secs}s`;
  if (secs === 0) return `${mins}m`;
  return `${mins}m ${secs}s`;
}

function evaluateOtpWindow(recentTimestampsAsc: number[], nowMs: number): OtpRateLimitResult {
  const fiveMinCutoff = nowMs - OTP_COOLDOWN_MS;
  const thirtyMinCutoff = nowMs - OTP_WINDOW_MS;
  const active = recentTimestampsAsc.filter((ts) => ts > thirtyMinCutoff).sort((a, b) => a - b);

  if (active.length > 0) {
    const latest = active[active.length - 1];
    if (latest > fiveMinCutoff) {
      const retryAfterSeconds = Math.max(1, Math.ceil((latest + OTP_COOLDOWN_MS - nowMs) / 1000));
      return {
        allowed: false,
        rule: '5_MIN_COOLDOWN',
        retryAfterSeconds,
        remainingIn30Min: Math.max(0, OTP_MAX_PER_WINDOW - active.length),
        message: `OTP cooldown active: wait ${formatWaitDuration(retryAfterSeconds)} before sending another OTP to this number (max 1 OTP per 5 minutes).`,
      };
    }
  }

  if (active.length >= OTP_MAX_PER_WINDOW) {
    const oldest = active[0];
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + OTP_WINDOW_MS - nowMs) / 1000));
    return {
      allowed: false,
      rule: '30_MIN_LIMIT',
      retryAfterSeconds,
      remainingIn30Min: 0,
      message: `OTP limit reached: max 3 OTPs allowed in 30 minutes for this number. Try again in ${formatWaitDuration(retryAfterSeconds)}.`,
    };
  }

  return {
    allowed: true,
    retryAfterSeconds: 0,
    remainingIn30Min: OTP_MAX_PER_WINDOW - (active.length + 1),
  };
}

function getStartOfDayMs(nowMs = Date.now()): number {
  const d = new Date(nowMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function toLocalDateKey(epochMs: number): string {
  const d = new Date(epochMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function buildEmptyDailySeries(days: number, nowMs = Date.now()): DailySmsStat[] {
  const result: DailySmsStat[] = [];
  const startDay = new Date(getStartOfDayMs(nowMs));
  startDay.setDate(startDay.getDate() - (days - 1));
  for (let i = 0; i < days; i++) {
    const d = new Date(startDay);
    d.setDate(startDay.getDate() + i);
    result.push({
      date: toLocalDateKey(d.getTime()),
      total: 0,
      delivered: 0,
      sent: 0,
      failed: 0,
      pending: 0,
    });
  }
  return result;
}

export interface GatewayDb {
  mode: 'postgres' | 'sqlite';
  init(): Promise<void>;
  getAdminPasswordHash(): Promise<string | null>;
  claimAdminPasswordHash(hash: string): Promise<boolean>;
  createGateway(input: {
    gatewayCode: string;
    deviceName: string;
    tokenHash: string;
    approved: boolean;
  }): Promise<GatewayRecord>;
  getGatewayByCode(gatewayCode: string): Promise<GatewayRecord | null>;
  getGatewayById(id: string): Promise<GatewayRecord | null>;
  listGateways(): Promise<GatewayRecord[]>;
  registerGateway(
    id: string,
    data: {
      deviceName: string;
      model: string;
      osVersion: string;
      simSlots: SimSlotInfo[];
      status: GatewayStatus;
    }
  ): Promise<GatewayRecord>;
  updateHeartbeat(
    id: string,
    data: {
      batteryLevel: number | null;
      isCharging: boolean | null;
      signalStrength: number | null;
      networkType: string | null;
      simSlots: SimSlotInfo[];
      pendingCount: number;
      uptimeSeconds: number | null;
    }
  ): Promise<void>;
  updateGatewayAdmin(
    id: string,
    patch: {
      approved?: boolean;
      deviceName?: string;
      status?: GatewayStatus;
      tokenHash?: string;
      dailyLimit?: number | null;
      simFailover?: boolean;
    }
  ): Promise<GatewayRecord | null>;
  deleteGateway(id: string): Promise<boolean>;
  markStaleGatewaysOffline(thresholdMs: number): Promise<number>;
  enqueueSms(input: {
    gatewayId: string | null;
    apiKeyId: string | null;
    recipient: string;
    message: string;
    simSlot: number | null;
    priority: number;
    webhookUrl: string | null;
    scheduledAt?: number | null;
  }): Promise<SmsMessageRecord>;
  dequeuePendingSms(gatewayId: string, limit: number): Promise<SmsMessageRecord[]>;
  updateSmsStatus(
    id: string,
    gatewayId: string,
    data: {
      status: SmsStatus;
      partsCount?: number;
      partsSent?: number;
      carrierErrorCode?: number | null;
      errorMessage?: string | null;
      deliveredAt?: number | null;
    }
  ): Promise<SmsMessageRecord | null>;
  retrySmsMessage(id: string): Promise<SmsMessageRecord | null>;
  cancelPendingSms(id: string): Promise<boolean>;
  getSmsById(id: string): Promise<SmsMessageRecord | null>;
  listSmsMessages(filters: {
    status?: string;
    search?: string;
    gatewayId?: string;
    limit?: number;
  }): Promise<SmsMessageRecord[]>;
  logIncomingSms(input: {
    gatewayId: string;
    sender: string;
    message: string;
    simSlot: number;
    receivedAt: number;
  }): Promise<IncomingSmsRecord>;
  listIncomingSms(filters: {
    gatewayId?: string;
    search?: string;
    limit?: number;
  }): Promise<IncomingSmsRecord[]>;
  createApiKey(input: {
    name: string;
    keyPrefix: string;
    keyHash: string;
    rateLimitPerMin: number;
    defaultWebhookUrl: string | null;
  }): Promise<ApiKeyRecord>;
  getApiKeyByHash(keyHash: string): Promise<ApiKeyRecord | null>;
  listApiKeys(): Promise<ApiKeyRecord[]>;
  updateApiKey(
    id: string,
    patch: {
      isActive?: boolean;
      rateLimitPerMin?: number;
      defaultWebhookUrl?: string | null;
    }
  ): Promise<ApiKeyRecord | null>;
  deleteApiKey(id: string): Promise<boolean>;
  listSmsTemplates(): Promise<SmsTemplateRecord[]>;
  createSmsTemplate(input: {
    name: string;
    category: SmsTemplateCategory;
    body: string;
  }): Promise<SmsTemplateRecord>;
  updateSmsTemplate(
    id: string,
    patch: {
      name?: string;
      category?: SmsTemplateCategory;
      body?: string;
    }
  ): Promise<SmsTemplateRecord | null>;
  deleteSmsTemplate(id: string): Promise<boolean>;
  listBlockedNumbers(): Promise<BlockedNumberRecord[]>;
  isPhoneBlocked(phoneNumber: string): Promise<BlockedNumberRecord | null>;
  filterBlockedPhones(phoneNumbers: string[]): Promise<Map<string, BlockedNumberRecord>>;
  addBlockedNumber(input: { phoneNumber: string; reason?: string }): Promise<{
    record: BlockedNumberRecord;
    created: boolean;
  }>;
  removeBlockedNumber(id: string): Promise<boolean>;
  consumeOtpRateLimit(phoneNumber: string, nowMs?: number): Promise<OtpRateLimitResult>;
  getOverviewStats(): Promise<OverviewStats>;
  getAnalyticsReport(days: number): Promise<AnalyticsReport>;
}

function mapSqliteGateway(row: Record<string, unknown>): GatewayRecord {
  return {
    id: String(row.id),
    gatewayCode: String(row.gateway_code),
    deviceName: String(row.device_name ?? ''),
    model: String(row.model ?? ''),
    osVersion: String(row.os_version ?? ''),
    tokenHash: String(row.token_hash),
    status: String(row.status) as GatewayStatus,
    approved: Boolean(row.approved),
    batteryLevel: row.battery_level === null || row.battery_level === undefined ? null : Number(row.battery_level),
    isCharging: row.is_charging === null || row.is_charging === undefined ? null : Boolean(row.is_charging),
    signalStrength:
      row.signal_strength === null || row.signal_strength === undefined ? null : Number(row.signal_strength),
    networkType: row.network_type ? String(row.network_type) : null,
    uptimeSeconds:
      row.uptime_seconds === null || row.uptime_seconds === undefined ? null : Number(row.uptime_seconds),
    pendingCount: Number(row.pending_count ?? 0),
    simSlots: parseSimSlots(row.sim_slots_json),
    dailyLimit:
      row.daily_limit === null || row.daily_limit === undefined ? null : Number(row.daily_limit),
    simFailover: Boolean(row.sim_failover),
    sentToday:
      row.sent_today === null || row.sent_today === undefined ? undefined : Number(row.sent_today),
    lastHeartbeatAt: toEpochMs(row.last_heartbeat_at),
    createdAt: toEpochMs(row.created_at) ?? Date.now(),
  };
}

function mapSqliteSms(row: Record<string, unknown>): SmsMessageRecord {
  return {
    id: String(row.id),
    gatewayId: row.gateway_id ? String(row.gateway_id) : null,
    gatewayCode: row.gateway_code ? String(row.gateway_code) : null,
    apiKeyId: row.api_key_id ? String(row.api_key_id) : null,
    recipient: String(row.recipient),
    message: String(row.message),
    simSlot: row.sim_slot === null || row.sim_slot === undefined ? null : Number(row.sim_slot),
    priority: Number(row.priority ?? 1),
    status: String(row.status) as SmsStatus,
    partsCount: Number(row.parts_count ?? 1),
    partsSent: Number(row.parts_sent ?? 0),
    retryCount: Number(row.retry_count ?? 0),
    carrierErrorCode:
      row.carrier_error_code === null || row.carrier_error_code === undefined
        ? null
        : Number(row.carrier_error_code),
    errorMessage: row.error_message ? String(row.error_message) : null,
    webhookUrl: row.webhook_url ? String(row.webhook_url) : null,
    scheduledAt: toEpochMs(row.scheduled_at),
    dispatchedAt: toEpochMs(row.dispatched_at),
    deliveredAt: toEpochMs(row.delivered_at),
    createdAt: toEpochMs(row.created_at) ?? Date.now(),
    updatedAt: toEpochMs(row.updated_at) ?? Date.now(),
  };
}

function mapSqliteIncoming(row: Record<string, unknown>): IncomingSmsRecord {
  return {
    id: String(row.id),
    gatewayId: String(row.gateway_id),
    gatewayCode: row.gateway_code ? String(row.gateway_code) : undefined,
    deviceName: row.device_name ? String(row.device_name) : undefined,
    sender: String(row.sender),
    message: String(row.message),
    simSlot: Number(row.sim_slot ?? 0),
    receivedAt: toEpochMs(row.received_at) ?? Date.now(),
  };
}

function mapSqliteApiKey(row: Record<string, unknown>): ApiKeyRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    keyPrefix: String(row.key_prefix),
    keyHash: String(row.key_hash),
    rateLimitPerMin: Number(row.rate_limit_per_min ?? 60),
    defaultWebhookUrl: row.default_webhook_url ? String(row.default_webhook_url) : null,
    isActive: Boolean(row.is_active),
    createdAt: toEpochMs(row.created_at) ?? Date.now(),
  };
}

function mapSmsTemplate(row: Record<string, unknown>): SmsTemplateRecord {
  const cat = String(row.category ?? 'general');
  const validCat: SmsTemplateCategory =
    cat === 'otp' || cat === 'order' || cat === 'promo' || cat === 'alert' || cat === 'general'
      ? cat
      : 'general';
  return {
    id: String(row.id),
    name: String(row.name),
    category: validCat,
    body: String(row.body),
    createdAt: toEpochMs(row.created_at) ?? Date.now(),
    updatedAt: toEpochMs(row.updated_at) ?? Date.now(),
  };
}

function mapBlockedNumber(row: Record<string, unknown>): BlockedNumberRecord {
  return {
    id: String(row.id),
    phoneNumber: String(row.phone_number),
    normalizedPhone: String(row.normalized_phone),
    reason: String(row.reason ?? ''),
    createdAt: toEpochMs(row.created_at) ?? Date.now(),
  };
}

function createSqliteDb(dbFilePath: string): GatewayDb {
  const dir = path.dirname(dbFilePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const sqlite = new DatabaseSync(dbFilePath);

  return {
    mode: 'sqlite',

    async init() {
      sqlite.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS admin_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS gateways (
          id TEXT PRIMARY KEY,
          gateway_code TEXT UNIQUE NOT NULL,
          device_name TEXT NOT NULL DEFAULT '',
          model TEXT NOT NULL DEFAULT '',
          os_version TEXT NOT NULL DEFAULT '',
          token_hash TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'PENDING_APPROVAL',
          approved INTEGER NOT NULL DEFAULT 1,
          battery_level INTEGER,
          is_charging INTEGER,
          signal_strength INTEGER,
          network_type TEXT,
          uptime_seconds INTEGER,
          pending_count INTEGER NOT NULL DEFAULT 0,
          sim_slots_json TEXT NOT NULL DEFAULT '[]',
          last_heartbeat_at INTEGER,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS api_keys (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          key_prefix TEXT NOT NULL,
          key_hash TEXT NOT NULL UNIQUE,
          rate_limit_per_min INTEGER NOT NULL DEFAULT 60,
          default_webhook_url TEXT,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sms_messages (
          id TEXT PRIMARY KEY,
          gateway_id TEXT REFERENCES gateways(id) ON DELETE SET NULL,
          api_key_id TEXT REFERENCES api_keys(id) ON DELETE SET NULL,
          recipient TEXT NOT NULL,
          message TEXT NOT NULL,
          sim_slot INTEGER,
          priority INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'PENDING',
          parts_count INTEGER NOT NULL DEFAULT 1,
          parts_sent INTEGER NOT NULL DEFAULT 0,
          retry_count INTEGER NOT NULL DEFAULT 0,
          carrier_error_code INTEGER,
          error_message TEXT,
          webhook_url TEXT,
          dispatched_at INTEGER,
          delivered_at INTEGER,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_sms_queue_poll
          ON sms_messages (status, priority, created_at);

        CREATE TABLE IF NOT EXISTS incoming_sms (
          id TEXT PRIMARY KEY,
          gateway_id TEXT NOT NULL REFERENCES gateways(id) ON DELETE CASCADE,
          sender TEXT NOT NULL,
          message TEXT NOT NULL,
          sim_slot INTEGER NOT NULL DEFAULT 0,
          received_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS sms_templates (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'general',
          body TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS blocked_numbers (
          id TEXT PRIMARY KEY,
          phone_number TEXT NOT NULL,
          normalized_phone TEXT UNIQUE NOT NULL,
          reason TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS otp_rate_limits (
          id TEXT PRIMARY KEY,
          normalized_phone TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_otp_rate_phone_time
          ON otp_rate_limits (normalized_phone, created_at);
      `);

      // Safe idempotent column migrations for existing SQLite DBs
      const gwCols = sqlite.prepare('PRAGMA table_info(gateways)').all() as { name: string }[];
      const gwColSet = new Set(gwCols.map((c) => c.name));
      if (!gwColSet.has('daily_limit')) {
        sqlite.exec('ALTER TABLE gateways ADD COLUMN daily_limit INTEGER');
      }
      if (!gwColSet.has('sim_failover')) {
        sqlite.exec('ALTER TABLE gateways ADD COLUMN sim_failover INTEGER NOT NULL DEFAULT 0');
      }

      const smsCols = sqlite.prepare('PRAGMA table_info(sms_messages)').all() as { name: string }[];
      const smsColSet = new Set(smsCols.map((c) => c.name));
      if (!smsColSet.has('scheduled_at')) {
        sqlite.exec('ALTER TABLE sms_messages ADD COLUMN scheduled_at INTEGER');
      }
    },

    async getAdminPasswordHash() {
      const row = sqlite
        .prepare('SELECT value FROM admin_settings WHERE key = ?')
        .get('admin_password_hash') as { value?: string } | undefined;
      return row?.value ?? null;
    },

    async claimAdminPasswordHash(hash) {
      const result = sqlite
        .prepare('INSERT OR IGNORE INTO admin_settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run('admin_password_hash', hash, Date.now());
      return Number(result.changes) > 0;
    },

    async createGateway(input) {
      const id = crypto.randomUUID();
      const now = Date.now();
      const initialStatus: GatewayStatus = input.approved ? 'OFFLINE' : 'PENDING_APPROVAL';
      sqlite
        .prepare(
          `INSERT INTO gateways (
            id, gateway_code, device_name, token_hash, status, approved, sim_slots_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, '[]', ?)`
        )
        .run(
          id,
          input.gatewayCode,
          input.deviceName,
          input.tokenHash,
          initialStatus,
          input.approved ? 1 : 0,
          now
        );
      const created = await this.getGatewayById(id);
      if (!created) throw new Error('Failed to create gateway');
      return created;
    },

    async getGatewayByCode(gatewayCode) {
      const startToday = getStartOfDayMs();
      const row = sqlite
        .prepare(
          `SELECT g.*, (
             SELECT COUNT(*) FROM sms_messages s
             WHERE s.gateway_id = g.id
               AND s.status IN ('DISPATCHED_TO_PHONE', 'SENDING', 'SENT', 'DELIVERED')
               AND COALESCE(s.dispatched_at, s.created_at) >= ?
           ) AS sent_today
           FROM gateways g WHERE g.gateway_code = ?`
        )
        .get(startToday, gatewayCode) as Record<string, unknown> | undefined;
      return row ? mapSqliteGateway(row) : null;
    },

    async getGatewayById(id) {
      const startToday = getStartOfDayMs();
      const row = sqlite
        .prepare(
          `SELECT g.*, (
             SELECT COUNT(*) FROM sms_messages s
             WHERE s.gateway_id = g.id
               AND s.status IN ('DISPATCHED_TO_PHONE', 'SENDING', 'SENT', 'DELIVERED')
               AND COALESCE(s.dispatched_at, s.created_at) >= ?
           ) AS sent_today
           FROM gateways g WHERE g.id = ?`
        )
        .get(startToday, id) as Record<string, unknown> | undefined;
      return row ? mapSqliteGateway(row) : null;
    },

    async listGateways() {
      const startToday = getStartOfDayMs();
      const rows = sqlite
        .prepare(
          `SELECT g.*, (
             SELECT COUNT(*) FROM sms_messages s
             WHERE s.gateway_id = g.id
               AND s.status IN ('DISPATCHED_TO_PHONE', 'SENDING', 'SENT', 'DELIVERED')
               AND COALESCE(s.dispatched_at, s.created_at) >= ?
           ) AS sent_today
           FROM gateways g ORDER BY g.created_at DESC`
        )
        .all(startToday) as Record<string, unknown>[];
      return rows.map(mapSqliteGateway);
    },

    async registerGateway(id, data) {
      const now = Date.now();
      sqlite
        .prepare(
          `UPDATE gateways
           SET device_name = ?, model = ?, os_version = ?, sim_slots_json = ?, status = ?, last_heartbeat_at = ?
           WHERE id = ?`
        )
        .run(
          data.deviceName,
          data.model,
          data.osVersion,
          JSON.stringify(data.simSlots),
          data.status,
          now,
          id
        );
      const updated = await this.getGatewayById(id);
      if (!updated) throw new Error('Gateway not found');
      return updated;
    },

    async updateHeartbeat(id, data) {
      const now = Date.now();
      sqlite
        .prepare(
          `UPDATE gateways
           SET status = 'ONLINE',
               battery_level = ?,
               is_charging = ?,
               signal_strength = ?,
               network_type = ?,
               sim_slots_json = ?,
               pending_count = ?,
               uptime_seconds = ?,
               last_heartbeat_at = ?
           WHERE id = ?`
        )
        .run(
          data.batteryLevel,
          data.isCharging === null ? null : data.isCharging ? 1 : 0,
          data.signalStrength,
          data.networkType,
          JSON.stringify(data.simSlots),
          data.pendingCount,
          data.uptimeSeconds,
          now,
          id
        );
    },

    async updateGatewayAdmin(id, patch) {
      const current = await this.getGatewayById(id);
      if (!current) return null;

      const nextApproved = patch.approved ?? current.approved;
      const nextName = patch.deviceName ?? current.deviceName;
      const nextTokenHash = patch.tokenHash ?? current.tokenHash;
      const nextDailyLimit = patch.dailyLimit !== undefined ? patch.dailyLimit : current.dailyLimit;
      const nextSimFailover = patch.simFailover !== undefined ? patch.simFailover : current.simFailover;
      let nextStatus = patch.status ?? current.status;
      if (patch.approved === false) {
        nextStatus = 'PENDING_APPROVAL';
      } else if (patch.approved === true && current.status === 'PENDING_APPROVAL') {
        nextStatus = 'OFFLINE';
      }

      sqlite
        .prepare(
          `UPDATE gateways
           SET approved = ?, device_name = ?, status = ?, token_hash = ?, daily_limit = ?, sim_failover = ?
           WHERE id = ?`
        )
        .run(
          nextApproved ? 1 : 0,
          nextName,
          nextStatus,
          nextTokenHash,
          nextDailyLimit,
          nextSimFailover ? 1 : 0,
          id
        );
      return this.getGatewayById(id);
    },

    async deleteGateway(id) {
      const res = sqlite.prepare('DELETE FROM gateways WHERE id = ?').run(id);
      return Number(res.changes) > 0;
    },

    async markStaleGatewaysOffline(thresholdMs) {
      const cutoff = Date.now() - thresholdMs;
      const res = sqlite
        .prepare(
          `UPDATE gateways
           SET status = 'OFFLINE'
           WHERE status = 'ONLINE' AND (last_heartbeat_at IS NULL OR last_heartbeat_at < ?)`
        )
        .run(cutoff);
      return Number(res.changes);
    },

    async enqueueSms(input) {
      const id = generateSmsId();
      const now = Date.now();
      const scheduledAt =
        input.scheduledAt && input.scheduledAt > now ? Math.round(input.scheduledAt) : null;
      sqlite
        .prepare(
          `INSERT INTO sms_messages (
            id, gateway_id, api_key_id, recipient, message, sim_slot, priority, status, webhook_url, scheduled_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`
        )
        .run(
          id,
          input.gatewayId,
          input.apiKeyId,
          input.recipient,
          input.message,
          input.simSlot,
          input.priority,
          input.webhookUrl,
          scheduledAt,
          now,
          now
        );
      const created = await this.getSmsById(id);
      if (!created) throw new Error('Failed to enqueue SMS');
      return created;
    },

    async dequeuePendingSms(gatewayId, limit) {
      const now = Date.now();
      const startToday = getStartOfDayMs(now);
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const gwRow = sqlite
          .prepare('SELECT daily_limit, sim_failover, sim_slots_json FROM gateways WHERE id = ?')
          .get(gatewayId) as
          | { daily_limit: number | null; sim_failover: number; sim_slots_json: string }
          | undefined;

        const usedRow = sqlite
          .prepare(
            `SELECT COUNT(*) AS cnt FROM sms_messages
             WHERE gateway_id = ?
               AND status IN ('DISPATCHED_TO_PHONE', 'SENDING', 'SENT', 'DELIVERED')
               AND COALESCE(dispatched_at, created_at) >= ?`
          )
          .get(gatewayId, startToday) as { cnt: number };
        const usedToday = Number(usedRow?.cnt ?? 0);

        const dailyLimit =
          gwRow?.daily_limit !== null && gwRow?.daily_limit !== undefined
            ? Number(gwRow.daily_limit)
            : null;
        let effectiveLimit = limit;
        if (dailyLimit !== null && dailyLimit > 0) {
          const remaining = Math.max(0, dailyLimit - usedToday);
          if (remaining === 0) {
            sqlite.exec('COMMIT');
            return [];
          }
          effectiveLimit = Math.min(limit, remaining);
        }

        const rows = sqlite
          .prepare(
            `SELECT * FROM sms_messages
             WHERE status = 'PENDING'
               AND (gateway_id = ? OR gateway_id IS NULL)
               AND (scheduled_at IS NULL OR scheduled_at <= ?)
             ORDER BY priority ASC, created_at ASC
             LIMIT ?`
          )
          .all(gatewayId, now, effectiveLimit) as Record<string, unknown>[];

        if (rows.length === 0) {
          sqlite.exec('COMMIT');
          return [];
        }

        const simFailover = Boolean(gwRow?.sim_failover);
        const simSlots = parseSimSlots(gwRow?.sim_slots_json);
        const canRotateSims = simFailover && simSlots.length >= 2;

        const updateStmt = sqlite.prepare(
          `UPDATE sms_messages
           SET status = 'DISPATCHED_TO_PHONE', gateway_id = ?, sim_slot = ?, dispatched_at = ?, updated_at = ?
           WHERE id = ? AND status = 'PENDING'`
        );

        const updated: SmsMessageRecord[] = [];
        for (let i = 0; i < rows.length; i++) {
          const row = rows[i];
          const msgId = String(row.id);
          const originalSlot =
            row.sim_slot === null || row.sim_slot === undefined ? null : Number(row.sim_slot);
          const assignedSlot =
            originalSlot !== null
              ? originalSlot
              : canRotateSims
                ? simSlots[(usedToday + i) % simSlots.length].slotIndex
                : null;

          const res = updateStmt.run(gatewayId, assignedSlot, now, now, msgId);
          if (Number(res.changes) > 0) {
            updated.push(
              mapSqliteSms({
                ...row,
                gateway_id: gatewayId,
                sim_slot: assignedSlot,
                status: 'DISPATCHED_TO_PHONE',
                dispatched_at: now,
                updated_at: now,
              })
            );
          }
        }
        sqlite.exec('COMMIT');
        return updated;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    },

    async updateSmsStatus(id, gatewayId, data) {
      const existing = await this.getSmsById(id);
      if (!existing) return null;
      if (existing.gatewayId && existing.gatewayId !== gatewayId) {
        return null;
      }

      // Guard against out-of-order / delivery-timeout callbacks overwriting successful SMS states
      let nextStatus = data.status;
      if (existing.status === 'DELIVERED' && data.status !== 'DELIVERED') {
        nextStatus = 'DELIVERED';
      } else if (existing.status === 'SENT' && data.status === 'SENDING') {
        nextStatus = 'SENT';
      } else if (
        existing.status === 'SENT' &&
        data.status === 'FAILED' &&
        (data.carrierErrorCode === null || data.carrierErrorCode === undefined)
      ) {
        nextStatus = 'SENT';
      }

      const now = Date.now();
      const deliveredAt =
        nextStatus === 'DELIVERED'
          ? (data.deliveredAt ?? existing.deliveredAt ?? now)
          : existing.deliveredAt;
      const carrierErrorCode = nextStatus === 'FAILED' ? (data.carrierErrorCode ?? null) : null;
      const errorMessage = nextStatus === 'FAILED' ? (data.errorMessage ?? null) : null;

      sqlite
        .prepare(
          `UPDATE sms_messages
           SET gateway_id = COALESCE(gateway_id, ?),
               status = ?,
               parts_count = COALESCE(?, parts_count),
               parts_sent = COALESCE(?, parts_sent),
               carrier_error_code = ?,
               error_message = ?,
               delivered_at = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(
          gatewayId,
          nextStatus,
          data.partsCount ?? null,
          data.partsSent ?? null,
          carrierErrorCode,
          errorMessage,
          deliveredAt,
          now,
          id
        );
      return this.getSmsById(id);
    },

    async retrySmsMessage(id) {
      const now = Date.now();
      const res = sqlite
        .prepare(
          `UPDATE sms_messages
           SET status = 'PENDING',
               gateway_id = NULL,
               parts_sent = 0,
               retry_count = retry_count + 1,
               carrier_error_code = NULL,
               error_message = NULL,
               scheduled_at = NULL,
               dispatched_at = NULL,
               delivered_at = NULL,
               updated_at = ?
           WHERE id = ?`
        )
        .run(now, id);
      if (Number(res.changes) === 0) return null;
      return this.getSmsById(id);
    },

    async cancelPendingSms(id) {
      const res = sqlite
        .prepare("DELETE FROM sms_messages WHERE id = ? AND status = 'PENDING'")
        .run(id);
      return Number(res.changes) > 0;
    },

    async getSmsById(id) {
      const row = sqlite
        .prepare(
          `SELECT s.*, g.gateway_code
           FROM sms_messages s
           LEFT JOIN gateways g ON s.gateway_id = g.id
           WHERE s.id = ?`
        )
        .get(id) as Record<string, unknown> | undefined;
      return row ? mapSqliteSms(row) : null;
    },

    async listSmsMessages(filters) {
      const clauses: string[] = [];
      const params: (string | number)[] = [];

      if (filters.status && filters.status !== 'ALL') {
        clauses.push('s.status = ?');
        params.push(filters.status);
      }
      if (filters.gatewayId) {
        clauses.push('s.gateway_id = ?');
        params.push(filters.gatewayId);
      }
      if (filters.search && filters.search.trim()) {
        clauses.push("(s.recipient LIKE ? ESCAPE '\\' OR s.message LIKE ? ESCAPE '\\' OR s.id LIKE ? ESCAPE '\\')");
        const q = `%${escapeLikePattern(filters.search.trim().slice(0, 128))}%`;
        params.push(q, q, q);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const limit = Math.min(Math.max(filters.limit ?? 100, 1), 5000);
      params.push(limit);

      const rows = sqlite
        .prepare(
          `SELECT s.*, g.gateway_code
           FROM sms_messages s
           LEFT JOIN gateways g ON s.gateway_id = g.id
           ${whereSql}
           ORDER BY s.created_at DESC
           LIMIT ?`
        )
        .all(...params) as Record<string, unknown>[];
      return rows.map(mapSqliteSms);
    },

    async logIncomingSms(input) {
      const id = crypto.randomUUID();
      sqlite
        .prepare(
          `INSERT INTO incoming_sms (id, gateway_id, sender, message, sim_slot, received_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(id, input.gatewayId, input.sender, input.message, input.simSlot, input.receivedAt);

      const row = sqlite
        .prepare(
          `SELECT i.*, g.gateway_code, g.device_name
           FROM incoming_sms i
           LEFT JOIN gateways g ON i.gateway_id = g.id
           WHERE i.id = ?`
        )
        .get(id) as Record<string, unknown>;
      return mapSqliteIncoming(row);
    },

    async listIncomingSms(filters) {
      const clauses: string[] = [];
      const params: (string | number)[] = [];

      if (filters.gatewayId) {
        clauses.push('i.gateway_id = ?');
        params.push(filters.gatewayId);
      }
      if (filters.search && filters.search.trim()) {
        clauses.push("(i.sender LIKE ? ESCAPE '\\' OR i.message LIKE ? ESCAPE '\\')");
        const q = `%${escapeLikePattern(filters.search.trim().slice(0, 128))}%`;
        params.push(q, q);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
      params.push(limit);

      const rows = sqlite
        .prepare(
          `SELECT i.*, g.gateway_code, g.device_name
           FROM incoming_sms i
           LEFT JOIN gateways g ON i.gateway_id = g.id
           ${whereSql}
           ORDER BY i.received_at DESC
           LIMIT ?`
        )
        .all(...params) as Record<string, unknown>[];
      return rows.map(mapSqliteIncoming);
    },

    async createApiKey(input) {
      const id = crypto.randomUUID();
      const now = Date.now();
      sqlite
        .prepare(
          `INSERT INTO api_keys (id, name, key_prefix, key_hash, rate_limit_per_min, default_webhook_url, is_active, created_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?)`
        )
        .run(
          id,
          input.name,
          input.keyPrefix,
          input.keyHash,
          input.rateLimitPerMin,
          input.defaultWebhookUrl,
          now
        );
      const row = sqlite.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as Record<string, unknown>;
      return mapSqliteApiKey(row);
    },

    async getApiKeyByHash(keyHash) {
      const row = sqlite
        .prepare('SELECT * FROM api_keys WHERE key_hash = ?')
        .get(keyHash) as Record<string, unknown> | undefined;
      return row ? mapSqliteApiKey(row) : null;
    },

    async listApiKeys() {
      const rows = sqlite
        .prepare('SELECT * FROM api_keys ORDER BY created_at DESC')
        .all() as Record<string, unknown>[];
      return rows.map(mapSqliteApiKey);
    },

    async updateApiKey(id, patch) {
      const row = sqlite.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      if (!row) return null;
      const current = mapSqliteApiKey(row);
      const nextActive = patch.isActive ?? current.isActive;
      const nextRate = patch.rateLimitPerMin ?? current.rateLimitPerMin;
      const nextWebhook =
        patch.defaultWebhookUrl !== undefined ? patch.defaultWebhookUrl : current.defaultWebhookUrl;

      sqlite
        .prepare(
          `UPDATE api_keys SET is_active = ?, rate_limit_per_min = ?, default_webhook_url = ? WHERE id = ?`
        )
        .run(nextActive ? 1 : 0, nextRate, nextWebhook, id);
      const updated = sqlite.prepare('SELECT * FROM api_keys WHERE id = ?').get(id) as Record<string, unknown>;
      return mapSqliteApiKey(updated);
    },

    async deleteApiKey(id) {
      const res = sqlite.prepare('DELETE FROM api_keys WHERE id = ?').run(id);
      return Number(res.changes) > 0;
    },

    async listSmsTemplates() {
      const rows = sqlite
        .prepare('SELECT * FROM sms_templates ORDER BY updated_at DESC, created_at DESC')
        .all() as Record<string, unknown>[];
      return rows.map(mapSmsTemplate);
    },

    async createSmsTemplate(input) {
      const id = `TPL-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const now = Date.now();
      sqlite
        .prepare(
          `INSERT INTO sms_templates (id, name, category, body, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(id, input.name, input.category, input.body, now, now);
      const row = sqlite.prepare('SELECT * FROM sms_templates WHERE id = ?').get(id) as Record<
        string,
        unknown
      >;
      return mapSmsTemplate(row);
    },

    async updateSmsTemplate(id, patch) {
      const row = sqlite.prepare('SELECT * FROM sms_templates WHERE id = ?').get(id) as
        | Record<string, unknown>
        | undefined;
      if (!row) return null;
      const current = mapSmsTemplate(row);
      const nextName = patch.name !== undefined ? patch.name : current.name;
      const nextCategory = patch.category !== undefined ? patch.category : current.category;
      const nextBody = patch.body !== undefined ? patch.body : current.body;
      const now = Date.now();

      sqlite
        .prepare(
          `UPDATE sms_templates SET name = ?, category = ?, body = ?, updated_at = ? WHERE id = ?`
        )
        .run(nextName, nextCategory, nextBody, now, id);
      const updated = sqlite.prepare('SELECT * FROM sms_templates WHERE id = ?').get(id) as Record<
        string,
        unknown
      >;
      return mapSmsTemplate(updated);
    },

    async deleteSmsTemplate(id) {
      const res = sqlite.prepare('DELETE FROM sms_templates WHERE id = ?').run(id);
      return Number(res.changes) > 0;
    },

    async listBlockedNumbers() {
      const rows = sqlite
        .prepare('SELECT * FROM blocked_numbers ORDER BY created_at DESC')
        .all() as Record<string, unknown>[];
      return rows.map(mapBlockedNumber);
    },

    async isPhoneBlocked(phoneNumber) {
      const key = normalizePhoneKey(phoneNumber);
      if (!key) return null;
      const row = sqlite
        .prepare('SELECT * FROM blocked_numbers WHERE normalized_phone = ?')
        .get(key) as Record<string, unknown> | undefined;
      return row ? mapBlockedNumber(row) : null;
    },

    async filterBlockedPhones(phoneNumbers) {
      const result = new Map<string, BlockedNumberRecord>();
      const keys = Array.from(new Set(phoneNumbers.map(normalizePhoneKey).filter(Boolean)));
      if (keys.length === 0) return result;
      const placeholders = keys.map(() => '?').join(', ');
      const rows = sqlite
        .prepare(`SELECT * FROM blocked_numbers WHERE normalized_phone IN (${placeholders})`)
        .all(...keys) as Record<string, unknown>[];
      for (const row of rows) {
        const mapped = mapBlockedNumber(row);
        result.set(mapped.normalizedPhone, mapped);
      }
      return result;
    },

    async addBlockedNumber(input) {
      const phoneNumber = input.phoneNumber.trim();
      const normalized = normalizePhoneKey(phoneNumber);
      const reason = (input.reason ?? '').trim();
      const existing = sqlite
        .prepare('SELECT * FROM blocked_numbers WHERE normalized_phone = ?')
        .get(normalized) as Record<string, unknown> | undefined;
      if (existing) {
        if (reason) {
          sqlite
            .prepare('UPDATE blocked_numbers SET reason = ?, phone_number = ? WHERE normalized_phone = ?')
            .run(reason, phoneNumber, normalized);
          const refreshed = sqlite
            .prepare('SELECT * FROM blocked_numbers WHERE normalized_phone = ?')
            .get(normalized) as Record<string, unknown>;
          return { record: mapBlockedNumber(refreshed), created: false };
        }
        return { record: mapBlockedNumber(existing), created: false };
      }

      const id = `BLK-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const now = Date.now();
      sqlite
        .prepare(
          `INSERT INTO blocked_numbers (id, phone_number, normalized_phone, reason, created_at)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(id, phoneNumber, normalized, reason, now);
      const row = sqlite
        .prepare('SELECT * FROM blocked_numbers WHERE id = ?')
        .get(id) as Record<string, unknown>;
      return { record: mapBlockedNumber(row), created: true };
    },

    async removeBlockedNumber(id) {
      const res = sqlite.prepare('DELETE FROM blocked_numbers WHERE id = ?').run(id);
      return Number(res.changes) > 0;
    },

    async consumeOtpRateLimit(phoneNumber, nowMs = Date.now()) {
      const key = normalizePhoneKey(phoneNumber);
      if (!key) {
        return { allowed: true, retryAfterSeconds: 0, remainingIn30Min: OTP_MAX_PER_WINDOW };
      }
      const cutoff = nowMs - OTP_WINDOW_MS;
      sqlite.prepare('DELETE FROM otp_rate_limits WHERE created_at <= ?').run(cutoff);

      const rows = sqlite
        .prepare(
          'SELECT created_at FROM otp_rate_limits WHERE normalized_phone = ? AND created_at > ? ORDER BY created_at ASC'
        )
        .all(key, cutoff) as { created_at: number }[];

      const check = evaluateOtpWindow(
        rows.map((r) => Number(r.created_at)),
        nowMs
      );
      if (!check.allowed) {
        return check;
      }

      sqlite
        .prepare('INSERT INTO otp_rate_limits (id, normalized_phone, created_at) VALUES (?, ?, ?)')
        .run(crypto.randomUUID(), key, nowMs);
      return check;
    },

    async getOverviewStats() {
      const gwCounts = sqlite
        .prepare(
          `SELECT
            COUNT(*) as total,
            SUM(CASE WHEN status = 'ONLINE' THEN 1 ELSE 0 END) as online,
            SUM(CASE WHEN status = 'OFFLINE' THEN 1 ELSE 0 END) as offline,
            SUM(CASE WHEN status = 'PENDING_APPROVAL' THEN 1 ELSE 0 END) as pending_approval
          FROM gateways`
        )
        .get() as Record<string, number>;

      const smsCounts = sqlite
        .prepare(
          `SELECT
            SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) as pending,
            SUM(CASE WHEN status IN ('DISPATCHED_TO_PHONE', 'SENDING') THEN 1 ELSE 0 END) as dispatched,
            SUM(CASE WHEN status = 'SENT' THEN 1 ELSE 0 END) as sent,
            SUM(CASE WHEN status = 'DELIVERED' THEN 1 ELSE 0 END) as delivered,
            SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) as failed
          FROM sms_messages`
        )
        .get() as Record<string, number>;

      const incCount = sqlite.prepare('SELECT COUNT(*) as total FROM incoming_sms').get() as {
        total: number;
      };
      const keyCount = sqlite
        .prepare('SELECT COUNT(*) as total FROM api_keys WHERE is_active = 1')
        .get() as { total: number };

      return {
        totalGateways: Number(gwCounts.total ?? 0),
        onlineGateways: Number(gwCounts.online ?? 0),
        offlineGateways: Number(gwCounts.offline ?? 0),
        pendingApprovalGateways: Number(gwCounts.pending_approval ?? 0),
        pendingSms: Number(smsCounts.pending ?? 0),
        dispatchedSms: Number(smsCounts.dispatched ?? 0),
        sentSms: Number(smsCounts.sent ?? 0),
        deliveredSms: Number(smsCounts.delivered ?? 0),
        failedSms: Number(smsCounts.failed ?? 0),
        incomingSmsCount: Number(incCount.total ?? 0),
        activeApiKeys: Number(keyCount.total ?? 0),
      };
    },

    async getAnalyticsReport(days) {
      const safeDays = Math.min(Math.max(Math.round(days), 1), 90);
      const now = Date.now();
      const series = buildEmptyDailySeries(safeDays, now);
      const byDate = new Map(series.map((d) => [d.date, d]));

      const startDay = new Date(getStartOfDayMs(now));
      startDay.setDate(startDay.getDate() - (safeDays - 1));
      const cutoff = startDay.getTime();

      const rows = sqlite
        .prepare('SELECT status, created_at FROM sms_messages WHERE created_at >= ?')
        .all(cutoff) as { status: string; created_at: number }[];

      const totals = { total: 0, delivered: 0, sent: 0, failed: 0, pending: 0 };
      for (const r of rows) {
        const key = toLocalDateKey(Number(r.created_at));
        const bucket = byDate.get(key);
        const st = r.status;
        totals.total += 1;
        if (bucket) bucket.total += 1;

        if (st === 'DELIVERED') {
          totals.delivered += 1;
          if (bucket) bucket.delivered += 1;
        } else if (st === 'SENT') {
          totals.sent += 1;
          if (bucket) bucket.sent += 1;
        } else if (st === 'FAILED') {
          totals.failed += 1;
          if (bucket) bucket.failed += 1;
        } else {
          totals.pending += 1;
          if (bucket) bucket.pending += 1;
        }
      }

      const startToday = getStartOfDayMs(now);
      const gwRows = sqlite
        .prepare(
          `SELECT g.id, g.gateway_code, g.device_name, g.status, g.daily_limit, g.sim_failover,
             (SELECT COUNT(*) FROM sms_messages s
              WHERE s.gateway_id = g.id
                AND s.status IN ('DISPATCHED_TO_PHONE', 'SENDING', 'SENT', 'DELIVERED')
                AND COALESCE(s.dispatched_at, s.created_at) >= ?) AS sent_today,
             (SELECT COUNT(*) FROM sms_messages s
              WHERE s.gateway_id = g.id AND s.created_at >= ?) AS total_messages,
             (SELECT COUNT(*) FROM sms_messages s
              WHERE s.gateway_id = g.id AND s.created_at >= ? AND s.status IN ('DELIVERED', 'SENT')) AS delivered_count,
             (SELECT COUNT(*) FROM sms_messages s
              WHERE s.gateway_id = g.id AND s.created_at >= ? AND s.status = 'FAILED') AS failed_count
           FROM gateways g
           ORDER BY g.created_at DESC`
        )
        .all(startToday, cutoff, cutoff, cutoff) as Record<string, unknown>[];

      const gateways: GatewayUsageStat[] = gwRows.map((row) => ({
        id: String(row.id),
        gatewayCode: String(row.gateway_code),
        deviceName: String(row.device_name ?? ''),
        status: String(row.status) as GatewayStatus,
        dailyLimit:
          row.daily_limit === null || row.daily_limit === undefined ? null : Number(row.daily_limit),
        simFailover: Boolean(row.sim_failover),
        sentToday: Number(row.sent_today ?? 0),
        totalMessages: Number(row.total_messages ?? 0),
        deliveredCount: Number(row.delivered_count ?? 0),
        failedCount: Number(row.failed_count ?? 0),
      }));

      return {
        days: safeDays,
        totals,
        daily: series,
        gateways,
      };
    },
  };
}

function createPostgresDb(connectionString: string): GatewayDb {
  const pool = new Pool({ connectionString, max: 10 });

  return {
    mode: 'postgres',

    async init() {
      await pool.query(`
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
          pending_count INT NOT NULL DEFAULT 0,
          sim_slots_json JSONB NOT NULL DEFAULT '[]'::jsonb,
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

        ALTER TABLE gateways ADD COLUMN IF NOT EXISTS daily_limit INT;
        ALTER TABLE gateways ADD COLUMN IF NOT EXISTS sim_failover BOOLEAN NOT NULL DEFAULT FALSE;
        ALTER TABLE sms_messages ADD COLUMN IF NOT EXISTS scheduled_at TIMESTAMPTZ;
      `);
    },

    async getAdminPasswordHash() {
      const res = await pool.query('SELECT value FROM admin_settings WHERE key = $1', [
        'admin_password_hash',
      ]);
      return res.rows[0]?.value ?? null;
    },

    async claimAdminPasswordHash(hash) {
      const res = await pool.query(
        `INSERT INTO admin_settings (key, value, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO NOTHING`,
        ['admin_password_hash', hash]
      );
      return (res.rowCount ?? 0) > 0;
    },

    async createGateway(input) {
      const initialStatus: GatewayStatus = input.approved ? 'OFFLINE' : 'PENDING_APPROVAL';
      const res = await pool.query(
        `INSERT INTO gateways (gateway_code, device_name, token_hash, status, approved)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [input.gatewayCode, input.deviceName, input.tokenHash, initialStatus, input.approved]
      );
      return mapSqliteGateway(res.rows[0]);
    },

    async getGatewayByCode(gatewayCode) {
      const res = await pool.query(
        `SELECT g.*, (
           SELECT COUNT(*)::int FROM sms_messages s
           WHERE s.gateway_id = g.id
             AND s.status IN ('DISPATCHED_TO_PHONE', 'SENDING', 'SENT', 'DELIVERED')
             AND COALESCE(s.dispatched_at, s.created_at) >= DATE_TRUNC('day', NOW())
         ) AS sent_today
         FROM gateways g WHERE g.gateway_code = $1`,
        [gatewayCode]
      );
      return res.rows[0] ? mapSqliteGateway(res.rows[0]) : null;
    },

    async getGatewayById(id) {
      const res = await pool.query(
        `SELECT g.*, (
           SELECT COUNT(*)::int FROM sms_messages s
           WHERE s.gateway_id = g.id
             AND s.status IN ('DISPATCHED_TO_PHONE', 'SENDING', 'SENT', 'DELIVERED')
             AND COALESCE(s.dispatched_at, s.created_at) >= DATE_TRUNC('day', NOW())
         ) AS sent_today
         FROM gateways g WHERE g.id = $1`,
        [id]
      );
      return res.rows[0] ? mapSqliteGateway(res.rows[0]) : null;
    },

    async listGateways() {
      const res = await pool.query(
        `SELECT g.*, (
           SELECT COUNT(*)::int FROM sms_messages s
           WHERE s.gateway_id = g.id
             AND s.status IN ('DISPATCHED_TO_PHONE', 'SENDING', 'SENT', 'DELIVERED')
             AND COALESCE(s.dispatched_at, s.created_at) >= DATE_TRUNC('day', NOW())
         ) AS sent_today
         FROM gateways g ORDER BY g.created_at DESC`
      );
      return res.rows.map(mapSqliteGateway);
    },

    async registerGateway(id, data) {
      const res = await pool.query(
        `UPDATE gateways
         SET device_name = $1, model = $2, os_version = $3, sim_slots_json = $4::jsonb, status = $5, last_heartbeat_at = NOW()
         WHERE id = $6
         RETURNING *`,
        [
          data.deviceName,
          data.model,
          data.osVersion,
          JSON.stringify(data.simSlots),
          data.status,
          id,
        ]
      );
      return mapSqliteGateway(res.rows[0]);
    },

    async updateHeartbeat(id, data) {
      await pool.query(
        `UPDATE gateways
         SET status = 'ONLINE',
             battery_level = $1,
             is_charging = $2,
             signal_strength = $3,
             network_type = $4,
             sim_slots_json = $5::jsonb,
             pending_count = $6,
             uptime_seconds = $7,
             last_heartbeat_at = NOW()
         WHERE id = $8`,
        [
          data.batteryLevel,
          data.isCharging,
          data.signalStrength,
          data.networkType,
          JSON.stringify(data.simSlots),
          data.pendingCount,
          data.uptimeSeconds,
          id,
        ]
      );
    },

    async updateGatewayAdmin(id, patch) {
      const current = await this.getGatewayById(id);
      if (!current) return null;
      const nextApproved = patch.approved ?? current.approved;
      const nextName = patch.deviceName ?? current.deviceName;
      const nextTokenHash = patch.tokenHash ?? current.tokenHash;
      const nextDailyLimit = patch.dailyLimit !== undefined ? patch.dailyLimit : current.dailyLimit;
      const nextSimFailover = patch.simFailover !== undefined ? patch.simFailover : current.simFailover;
      let nextStatus = patch.status ?? current.status;
      if (patch.approved === false) {
        nextStatus = 'PENDING_APPROVAL';
      } else if (patch.approved === true && current.status === 'PENDING_APPROVAL') {
        nextStatus = 'OFFLINE';
      }

      const res = await pool.query(
        `UPDATE gateways
         SET approved = $1, device_name = $2, status = $3, token_hash = $4, daily_limit = $5, sim_failover = $6
         WHERE id = $7
         RETURNING *`,
        [nextApproved, nextName, nextStatus, nextTokenHash, nextDailyLimit, nextSimFailover, id]
      );
      return res.rows[0] ? this.getGatewayById(id) : null;
    },

    async deleteGateway(id) {
      const res = await pool.query('DELETE FROM gateways WHERE id = $1', [id]);
      return (res.rowCount ?? 0) > 0;
    },

    async markStaleGatewaysOffline(thresholdMs) {
      const secs = Math.floor(thresholdMs / 1000);
      const res = await pool.query(
        `UPDATE gateways
         SET status = 'OFFLINE'
         WHERE status = 'ONLINE'
           AND (last_heartbeat_at IS NULL OR last_heartbeat_at < NOW() - ($1::text || ' seconds')::interval)`,
        [secs]
      );
      return res.rowCount ?? 0;
    },

    async enqueueSms(input) {
      const id = generateSmsId();
      const scheduledDate =
        input.scheduledAt && input.scheduledAt > Date.now() ? new Date(input.scheduledAt) : null;
      await pool.query(
        `INSERT INTO sms_messages (
          id, gateway_id, api_key_id, recipient, message, sim_slot, priority, status, webhook_url, scheduled_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING', $8, $9)`,
        [
          id,
          input.gatewayId,
          input.apiKeyId,
          input.recipient,
          input.message,
          input.simSlot,
          input.priority,
          input.webhookUrl,
          scheduledDate,
        ]
      );
      const created = await this.getSmsById(id);
      if (!created) throw new Error('Failed to enqueue SMS');
      return created;
    },

    async dequeuePendingSms(gatewayId, limit) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const gwRes = await client.query(
          'SELECT daily_limit, sim_failover, sim_slots_json FROM gateways WHERE id = $1',
          [gatewayId]
        );
        const gwRow = gwRes.rows[0];
        const usedRes = await client.query(
          `SELECT COUNT(*)::int AS cnt FROM sms_messages
           WHERE gateway_id = $1
             AND status IN ('DISPATCHED_TO_PHONE', 'SENDING', 'SENT', 'DELIVERED')
             AND COALESCE(dispatched_at, created_at) >= DATE_TRUNC('day', NOW())`,
          [gatewayId]
        );
        const usedToday = Number(usedRes.rows[0]?.cnt ?? 0);
        const dailyLimit =
          gwRow?.daily_limit !== null && gwRow?.daily_limit !== undefined
            ? Number(gwRow.daily_limit)
            : null;

        let effectiveLimit = limit;
        if (dailyLimit !== null && dailyLimit > 0) {
          const remaining = Math.max(0, dailyLimit - usedToday);
          if (remaining === 0) {
            await client.query('COMMIT');
            return [];
          }
          effectiveLimit = Math.min(limit, remaining);
        }

        const selected = await client.query(
          `SELECT * FROM sms_messages
           WHERE status = 'PENDING'
             AND (gateway_id = $1 OR gateway_id IS NULL)
             AND (scheduled_at IS NULL OR scheduled_at <= NOW())
           ORDER BY priority ASC, created_at ASC
           LIMIT $2
           FOR UPDATE SKIP LOCKED`,
          [gatewayId, effectiveLimit]
        );
        if (selected.rows.length === 0) {
          await client.query('COMMIT');
          return [];
        }

        const simFailover = Boolean(gwRow?.sim_failover);
        const simSlots = parseSimSlots(gwRow?.sim_slots_json);
        const canRotateSims = simFailover && simSlots.length >= 2;

        const updatedRows: Record<string, unknown>[] = [];
        for (let i = 0; i < selected.rows.length; i++) {
          const r = selected.rows[i];
          const originalSlot =
            r.sim_slot === null || r.sim_slot === undefined ? null : Number(r.sim_slot);
          const assignedSlot =
            originalSlot !== null
              ? originalSlot
              : canRotateSims
                ? simSlots[(usedToday + i) % simSlots.length].slotIndex
                : null;

          const upd = await client.query(
            `UPDATE sms_messages
             SET status = 'DISPATCHED_TO_PHONE', gateway_id = $1, sim_slot = $2, dispatched_at = NOW(), updated_at = NOW()
             WHERE id = $3
             RETURNING *`,
            [gatewayId, assignedSlot, String(r.id)]
          );
          if (upd.rows[0]) updatedRows.push(upd.rows[0]);
        }

        await client.query('COMMIT');
        return updatedRows.map(mapSqliteSms);
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },

    async updateSmsStatus(id, gatewayId, data) {
      const existing = await this.getSmsById(id);
      if (!existing) return null;
      if (existing.gatewayId && existing.gatewayId !== gatewayId) {
        return null;
      }

      let nextStatus = data.status;
      if (existing.status === 'DELIVERED' && data.status !== 'DELIVERED') {
        nextStatus = 'DELIVERED';
      } else if (existing.status === 'SENT' && data.status === 'SENDING') {
        nextStatus = 'SENT';
      } else if (
        existing.status === 'SENT' &&
        data.status === 'FAILED' &&
        (data.carrierErrorCode === null || data.carrierErrorCode === undefined)
      ) {
        nextStatus = 'SENT';
      }

      const deliveredDate =
        nextStatus === 'DELIVERED'
          ? new Date(data.deliveredAt ?? existing.deliveredAt ?? Date.now())
          : null;
      const carrierErrorCode = nextStatus === 'FAILED' ? (data.carrierErrorCode ?? null) : null;
      const errorMessage = nextStatus === 'FAILED' ? (data.errorMessage ?? null) : null;

      await pool.query(
        `UPDATE sms_messages
         SET gateway_id = COALESCE(gateway_id, $1),
             status = $2,
             parts_count = COALESCE($3, parts_count),
             parts_sent = COALESCE($4, parts_sent),
             carrier_error_code = $5,
             error_message = $6,
             delivered_at = COALESCE($7, delivered_at),
             updated_at = NOW()
         WHERE id = $8`,
        [
          gatewayId,
          nextStatus,
          data.partsCount ?? null,
          data.partsSent ?? null,
          carrierErrorCode,
          errorMessage,
          deliveredDate,
          id,
        ]
      );
      return this.getSmsById(id);
    },

    async retrySmsMessage(id) {
      const res = await pool.query(
        `UPDATE sms_messages
         SET status = 'PENDING',
             gateway_id = NULL,
             parts_sent = 0,
             retry_count = retry_count + 1,
             carrier_error_code = NULL,
             error_message = NULL,
             scheduled_at = NULL,
             dispatched_at = NULL,
             delivered_at = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [id]
      );
      if ((res.rowCount ?? 0) === 0) return null;
      return this.getSmsById(id);
    },

    async cancelPendingSms(id) {
      const res = await pool.query(
        "DELETE FROM sms_messages WHERE id = $1 AND status = 'PENDING'",
        [id]
      );
      return (res.rowCount ?? 0) > 0;
    },

    async getSmsById(id) {
      const res = await pool.query(
        `SELECT s.*, g.gateway_code
         FROM sms_messages s
         LEFT JOIN gateways g ON s.gateway_id = g.id
         WHERE s.id = $1`,
        [id]
      );
      return res.rows[0] ? mapSqliteSms(res.rows[0]) : null;
    },

    async listSmsMessages(filters) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      let idx = 1;

      if (filters.status && filters.status !== 'ALL') {
        clauses.push(`s.status = $${idx++}`);
        params.push(filters.status);
      }
      if (filters.gatewayId) {
        clauses.push(`s.gateway_id = $${idx++}`);
        params.push(filters.gatewayId);
      }
      if (filters.search && filters.search.trim()) {
        const q = `%${escapeLikePattern(filters.search.trim().slice(0, 128))}%`;
        clauses.push(`(s.recipient ILIKE $${idx} ESCAPE '\\' OR s.message ILIKE $${idx} ESCAPE '\\' OR s.id ILIKE $${idx} ESCAPE '\\')`);
        idx++;
        params.push(q);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const limit = Math.min(Math.max(filters.limit ?? 100, 1), 5000);
      params.push(limit);

      const res = await pool.query(
        `SELECT s.*, g.gateway_code
         FROM sms_messages s
         LEFT JOIN gateways g ON s.gateway_id = g.id
         ${whereSql}
         ORDER BY s.created_at DESC
         LIMIT $${idx}`,
        params
      );
      return res.rows.map(mapSqliteSms);
    },

    async logIncomingSms(input) {
      const res = await pool.query(
        `INSERT INTO incoming_sms (gateway_id, sender, message, sim_slot, received_at)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [input.gatewayId, input.sender, input.message, input.simSlot, new Date(input.receivedAt)]
      );
      const id = res.rows[0].id;
      const full = await pool.query(
        `SELECT i.*, g.gateway_code, g.device_name
         FROM incoming_sms i
         LEFT JOIN gateways g ON i.gateway_id = g.id
         WHERE i.id = $1`,
        [id]
      );
      return mapSqliteIncoming(full.rows[0]);
    },

    async listIncomingSms(filters) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      let idx = 1;

      if (filters.gatewayId) {
        clauses.push(`i.gateway_id = $${idx++}`);
        params.push(filters.gatewayId);
      }
      if (filters.search && filters.search.trim()) {
        clauses.push(`(i.sender ILIKE $${idx} ESCAPE '\\' OR i.message ILIKE $${idx} ESCAPE '\\')`);
        idx++;
        params.push(`%${escapeLikePattern(filters.search.trim().slice(0, 128))}%`);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const limit = Math.min(Math.max(filters.limit ?? 100, 1), 500);
      params.push(limit);

      const res = await pool.query(
        `SELECT i.*, g.gateway_code, g.device_name
         FROM incoming_sms i
         LEFT JOIN gateways g ON i.gateway_id = g.id
         ${whereSql}
         ORDER BY i.received_at DESC
         LIMIT $${idx}`,
        params
      );
      return res.rows.map(mapSqliteIncoming);
    },

    async createApiKey(input) {
      const res = await pool.query(
        `INSERT INTO api_keys (name, key_prefix, key_hash, rate_limit_per_min, default_webhook_url)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [input.name, input.keyPrefix, input.keyHash, input.rateLimitPerMin, input.defaultWebhookUrl]
      );
      return mapSqliteApiKey(res.rows[0]);
    },

    async getApiKeyByHash(keyHash) {
      const res = await pool.query('SELECT * FROM api_keys WHERE key_hash = $1', [keyHash]);
      return res.rows[0] ? mapSqliteApiKey(res.rows[0]) : null;
    },

    async listApiKeys() {
      const res = await pool.query('SELECT * FROM api_keys ORDER BY created_at DESC');
      return res.rows.map(mapSqliteApiKey);
    },

    async updateApiKey(id, patch) {
      const res = await pool.query('SELECT * FROM api_keys WHERE id = $1', [id]);
      if (!res.rows[0]) return null;
      const current = mapSqliteApiKey(res.rows[0]);
      const nextActive = patch.isActive ?? current.isActive;
      const nextRate = patch.rateLimitPerMin ?? current.rateLimitPerMin;
      const nextWebhook =
        patch.defaultWebhookUrl !== undefined ? patch.defaultWebhookUrl : current.defaultWebhookUrl;

      const updated = await pool.query(
        `UPDATE api_keys
         SET is_active = $1, rate_limit_per_min = $2, default_webhook_url = $3
         WHERE id = $4
         RETURNING *`,
        [nextActive, nextRate, nextWebhook, id]
      );
      return mapSqliteApiKey(updated.rows[0]);
    },

    async deleteApiKey(id) {
      const res = await pool.query('DELETE FROM api_keys WHERE id = $1', [id]);
      return (res.rowCount ?? 0) > 0;
    },

    async listSmsTemplates() {
      const res = await pool.query('SELECT * FROM sms_templates ORDER BY updated_at DESC, created_at DESC');
      return res.rows.map(mapSmsTemplate);
    },

    async createSmsTemplate(input) {
      const id = `TPL-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const res = await pool.query(
        `INSERT INTO sms_templates (id, name, category, body)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [id, input.name, input.category, input.body]
      );
      return mapSmsTemplate(res.rows[0]);
    },

    async updateSmsTemplate(id, patch) {
      const res = await pool.query('SELECT * FROM sms_templates WHERE id = $1', [id]);
      if (!res.rows[0]) return null;
      const current = mapSmsTemplate(res.rows[0]);
      const nextName = patch.name !== undefined ? patch.name : current.name;
      const nextCategory = patch.category !== undefined ? patch.category : current.category;
      const nextBody = patch.body !== undefined ? patch.body : current.body;

      const updated = await pool.query(
        `UPDATE sms_templates
         SET name = $1, category = $2, body = $3, updated_at = NOW()
         WHERE id = $4
         RETURNING *`,
        [nextName, nextCategory, nextBody, id]
      );
      return mapSmsTemplate(updated.rows[0]);
    },

    async deleteSmsTemplate(id) {
      const res = await pool.query('DELETE FROM sms_templates WHERE id = $1', [id]);
      return (res.rowCount ?? 0) > 0;
    },

    async listBlockedNumbers() {
      const res = await pool.query('SELECT * FROM blocked_numbers ORDER BY created_at DESC');
      return res.rows.map(mapBlockedNumber);
    },

    async isPhoneBlocked(phoneNumber) {
      const key = normalizePhoneKey(phoneNumber);
      if (!key) return null;
      const res = await pool.query('SELECT * FROM blocked_numbers WHERE normalized_phone = $1', [key]);
      return res.rows[0] ? mapBlockedNumber(res.rows[0]) : null;
    },

    async filterBlockedPhones(phoneNumbers) {
      const result = new Map<string, BlockedNumberRecord>();
      const keys = Array.from(new Set(phoneNumbers.map(normalizePhoneKey).filter(Boolean)));
      if (keys.length === 0) return result;
      const res = await pool.query(
        'SELECT * FROM blocked_numbers WHERE normalized_phone = ANY($1::text[])',
        [keys]
      );
      for (const row of res.rows) {
        const mapped = mapBlockedNumber(row);
        result.set(mapped.normalizedPhone, mapped);
      }
      return result;
    },

    async addBlockedNumber(input) {
      const phoneNumber = input.phoneNumber.trim();
      const normalized = normalizePhoneKey(phoneNumber);
      const reason = (input.reason ?? '').trim();
      const existing = await pool.query(
        'SELECT * FROM blocked_numbers WHERE normalized_phone = $1',
        [normalized]
      );
      if (existing.rows[0]) {
        if (reason) {
          const updated = await pool.query(
            `UPDATE blocked_numbers SET reason = $1, phone_number = $2 WHERE normalized_phone = $3 RETURNING *`,
            [reason, phoneNumber, normalized]
          );
          return { record: mapBlockedNumber(updated.rows[0]), created: false };
        }
        return { record: mapBlockedNumber(existing.rows[0]), created: false };
      }

      const id = `BLK-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const inserted = await pool.query(
        `INSERT INTO blocked_numbers (id, phone_number, normalized_phone, reason)
         VALUES ($1, $2, $3, $4)
         RETURNING *`,
        [id, phoneNumber, normalized, reason]
      );
      return { record: mapBlockedNumber(inserted.rows[0]), created: true };
    },

    async removeBlockedNumber(id) {
      const res = await pool.query('DELETE FROM blocked_numbers WHERE id = $1', [id]);
      return (res.rowCount ?? 0) > 0;
    },

    async consumeOtpRateLimit(phoneNumber, nowMs = Date.now()) {
      const key = normalizePhoneKey(phoneNumber);
      if (!key) {
        return { allowed: true, retryAfterSeconds: 0, remainingIn30Min: OTP_MAX_PER_WINDOW };
      }

      const cutoffDate = new Date(nowMs - OTP_WINDOW_MS);
      const nowDate = new Date(nowMs);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
        await client.query('DELETE FROM otp_rate_limits WHERE created_at <= $1', [cutoffDate]);

        const res = await client.query(
          'SELECT created_at FROM otp_rate_limits WHERE normalized_phone = $1 AND created_at > $2 ORDER BY created_at ASC',
          [key, cutoffDate]
        );
        const timestamps = res.rows
          .map((r) => toEpochMs(r.created_at))
          .filter((v): v is number => v !== null);

        const check = evaluateOtpWindow(timestamps, nowMs);
        if (!check.allowed) {
          await client.query('COMMIT');
          return check;
        }

        await client.query(
          'INSERT INTO otp_rate_limits (normalized_phone, created_at) VALUES ($1, $2)',
          [key, nowDate]
        );
        await client.query('COMMIT');
        return check;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async getOverviewStats() {
      const gwCounts = await pool.query(`
        SELECT
          COUNT(*)::int as total,
          COUNT(*) FILTER (WHERE status = 'ONLINE')::int as online,
          COUNT(*) FILTER (WHERE status = 'OFFLINE')::int as offline,
          COUNT(*) FILTER (WHERE status = 'PENDING_APPROVAL')::int as pending_approval
        FROM gateways
      `);
      const smsCounts = await pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE status = 'PENDING')::int as pending,
          COUNT(*) FILTER (WHERE status IN ('DISPATCHED_TO_PHONE', 'SENDING'))::int as dispatched,
          COUNT(*) FILTER (WHERE status = 'SENT')::int as sent,
          COUNT(*) FILTER (WHERE status = 'DELIVERED')::int as delivered,
          COUNT(*) FILTER (WHERE status = 'FAILED')::int as failed
        FROM sms_messages
      `);
      const incCount = await pool.query('SELECT COUNT(*)::int as total FROM incoming_sms');
      const keyCount = await pool.query(
        'SELECT COUNT(*)::int as total FROM api_keys WHERE is_active = TRUE'
      );

      const gw = gwCounts.rows[0];
      const sms = smsCounts.rows[0];
      return {
        totalGateways: gw.total ?? 0,
        onlineGateways: gw.online ?? 0,
        offlineGateways: gw.offline ?? 0,
        pendingApprovalGateways: gw.pending_approval ?? 0,
        pendingSms: sms.pending ?? 0,
        dispatchedSms: sms.dispatched ?? 0,
        sentSms: sms.sent ?? 0,
        deliveredSms: sms.delivered ?? 0,
        failedSms: sms.failed ?? 0,
        incomingSmsCount: incCount.rows[0]?.total ?? 0,
        activeApiKeys: keyCount.rows[0]?.total ?? 0,
      };
    },

    async getAnalyticsReport(days) {
      const safeDays = Math.min(Math.max(Math.round(days), 1), 90);
      const now = Date.now();
      const series = buildEmptyDailySeries(safeDays, now);
      const byDate = new Map(series.map((d) => [d.date, d]));

      const startDay = new Date(getStartOfDayMs(now));
      startDay.setDate(startDay.getDate() - (safeDays - 1));
      const cutoffDate = new Date(startDay.getTime());

      const res = await pool.query(
        'SELECT status, created_at FROM sms_messages WHERE created_at >= $1',
        [cutoffDate]
      );

      const totals = { total: 0, delivered: 0, sent: 0, failed: 0, pending: 0 };
      for (const row of res.rows) {
        const ms = toEpochMs(row.created_at) ?? now;
        const key = toLocalDateKey(ms);
        const bucket = byDate.get(key);
        const st = String(row.status);
        totals.total += 1;
        if (bucket) bucket.total += 1;

        if (st === 'DELIVERED') {
          totals.delivered += 1;
          if (bucket) bucket.delivered += 1;
        } else if (st === 'SENT') {
          totals.sent += 1;
          if (bucket) bucket.sent += 1;
        } else if (st === 'FAILED') {
          totals.failed += 1;
          if (bucket) bucket.failed += 1;
        } else {
          totals.pending += 1;
          if (bucket) bucket.pending += 1;
        }
      }

      const gwRes = await pool.query(
        `SELECT g.id, g.gateway_code, g.device_name, g.status, g.daily_limit, g.sim_failover,
           (SELECT COUNT(*)::int FROM sms_messages s
            WHERE s.gateway_id = g.id
              AND s.status IN ('DISPATCHED_TO_PHONE', 'SENDING', 'SENT', 'DELIVERED')
              AND COALESCE(s.dispatched_at, s.created_at) >= DATE_TRUNC('day', NOW())) AS sent_today,
           (SELECT COUNT(*)::int FROM sms_messages s
            WHERE s.gateway_id = g.id AND s.created_at >= $1) AS total_messages,
           (SELECT COUNT(*)::int FROM sms_messages s
            WHERE s.gateway_id = g.id AND s.created_at >= $1 AND s.status IN ('DELIVERED', 'SENT')) AS delivered_count,
           (SELECT COUNT(*)::int FROM sms_messages s
            WHERE s.gateway_id = g.id AND s.created_at >= $1 AND s.status = 'FAILED') AS failed_count
         FROM gateways g
         ORDER BY g.created_at DESC`,
        [cutoffDate]
      );

      const gateways: GatewayUsageStat[] = gwRes.rows.map((row) => ({
        id: String(row.id),
        gatewayCode: String(row.gateway_code),
        deviceName: String(row.device_name ?? ''),
        status: String(row.status) as GatewayStatus,
        dailyLimit:
          row.daily_limit === null || row.daily_limit === undefined ? null : Number(row.daily_limit),
        simFailover: Boolean(row.sim_failover),
        sentToday: Number(row.sent_today ?? 0),
        totalMessages: Number(row.total_messages ?? 0),
        deliveredCount: Number(row.delivered_count ?? 0),
        failedCount: Number(row.failed_count ?? 0),
      }));

      return {
        days: safeDays,
        totals,
        daily: series,
        gateways,
      };
    },
  };
}

export function createDatabase(): GatewayDb {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl && (databaseUrl.startsWith('postgres://') || databaseUrl.startsWith('postgresql://'))) {
    return createPostgresDb(databaseUrl);
  }
  const sqlitePath = path.resolve(process.cwd(), 'data', 'smsgateway.db');
  return createSqliteDb(sqlitePath);
}

import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createDatabase, normalizePhoneKey } from './src/server/db.ts';
import {
  checkRateLimit,
  dispatchWebhook,
  generateClientApiKey,
  generateDeviceToken,
  generateGatewayCode,
  hashPassword,
  hashSecret,
  signAdminToken,
  validateWebhookUrl,
  verifyAdminToken,
  verifyConfiguredAdminPassword,
  verifyPassword,
  verifyResolvedWebhookHost,
  verifySecretHash,
} from './src/server/security.ts';
import type {
  ApiKeyRecord,
  GatewayRecord,
  SimSlotInfo,
  SmsStatus,
  SmsTemplateCategory,
} from './src/server/types.ts';

interface GatewayRequest extends Request {
  gateway?: GatewayRecord;
}

interface ClientApiRequest extends Request {
  apiKey?: ApiKeyRecord;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

function sanitizeSimSlots(input: unknown): SimSlotInfo[] {
  if (!Array.isArray(input)) return [];
  return input
    .slice(0, 4)
    .map((slot, idx) => {
      const obj = (slot && typeof slot === 'object' ? slot : {}) as Record<string, unknown>;
      return {
        slotIndex: typeof obj.slotIndex === 'number' ? obj.slotIndex : idx,
        carrierName: typeof obj.carrierName === 'string' ? obj.carrierName.slice(0, 64) : 'Unknown Carrier',
        phoneNumber: typeof obj.phoneNumber === 'string' ? obj.phoneNumber.slice(0, 32) : '',
        signalBars: typeof obj.signalBars === 'number' ? Math.max(0, Math.min(5, obj.signalBars)) : 0,
      };
    });
}

function formatSafeGateway(g: GatewayRecord) {
  const chargingStatus =
    g.isCharging === true ? 'CHARGING' : g.isCharging === false ? 'DISCHARGING' : 'UNKNOWN';
  return {
    id: g.id,
    gatewayCode: g.gatewayCode,
    deviceName: g.deviceName,
    model: g.model,
    osVersion: g.osVersion,
    status: g.status,
    approved: g.approved,
    batteryLevel: g.batteryLevel,
    isCharging: g.isCharging,
    chargingStatus,
    signalStrength: g.signalStrength,
    networkType: g.networkType,
    uptimeSeconds: g.uptimeSeconds,
    pendingCount: g.pendingCount,
    simSlots: g.simSlots,
    dailyLimit: g.dailyLimit,
    simFailover: g.simFailover,
    sentToday: g.sentToday ?? 0,
    lastHeartbeatAt: g.lastHeartbeatAt,
    createdAt: g.createdAt,
  };
}

function parseScheduledAt(
  raw: unknown
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: null };
  }
  if (typeof raw === 'number') {
    if (Number.isFinite(raw) && raw > 0 && raw < 8.64e15) {
      return { ok: true, value: Math.round(raw) };
    }
    return { ok: false, error: 'Invalid scheduledAt timestamp.' };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return { ok: true, value: null };
    const asNum = Number(trimmed);
    if (Number.isFinite(asNum) && /^\d+$/.test(trimmed) && asNum > 0 && asNum < 8.64e15) {
      return { ok: true, value: Math.round(asNum) };
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0 && parsed < 8.64e15) {
      return { ok: true, value: Math.round(parsed) };
    }
    return {
      ok: false,
      error: 'Invalid scheduledAt value. Provide an ISO 8601 date string or epoch milliseconds.',
    };
  }
  return { ok: false, error: 'Invalid scheduledAt value.' };
}

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=@\t\r]/.test(str) || (/^[+-]/.test(str) && !/^\+\d{4,16}$/.test(str))) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatSafeApiKey(k: ApiKeyRecord) {
  return {
    id: k.id,
    name: k.name,
    keyPrefix: k.keyPrefix,
    rateLimitPerMin: k.rateLimitPerMin,
    defaultWebhookUrl: k.defaultWebhookUrl,
    isActive: k.isActive,
    createdAt: k.createdAt,
  };
}

async function startServer() {
  const db = createDatabase();
  await db.init();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use(express.json({ limit: '1mb' }));

  // Background heartbeat watchdog: mark gateways OFFLINE if no heartbeat in 90 seconds
  const watchdog = setInterval(() => {
    db.markStaleGatewaysOffline(90_000).catch((err) => {
      console.error('Heartbeat watchdog error:', err);
    });
  }, 30_000);
  watchdog.unref();

  // Healthcheck endpoint for Docker / Caddy / Uptime Kuma
  app.get('/health', (_req, res) => {
    res.status(200).json({ status: 'ok', timestamp: Date.now() });
  });

  // =========================================================================
  // 1. ANDROID GATEWAY REST API (/api/v1/gateway/*)
  // =========================================================================
  const requireGatewayAuth = async (req: GatewayRequest, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    const gatewayCodeHeader = req.headers['x-gateway-code'];
    const gatewayCode = typeof gatewayCodeHeader === 'string' ? gatewayCodeHeader.trim() : '';

    if (!token || !gatewayCode) {
      res.status(401).json({
        success: false,
        message: 'Missing Authorization Bearer token or X-Gateway-Code header.',
      });
      return;
    }

    try {
      const gateway = await db.getGatewayByCode(gatewayCode);
      if (!gateway || !verifySecretHash(token, gateway.tokenHash)) {
        res.status(401).json({
          success: false,
          message: 'Invalid gateway credentials.',
        });
        return;
      }

      if (req.path !== '/register' && !gateway.approved) {
        res.status(403).json({
          success: false,
          message: 'Gateway is pending admin approval or blocked.',
        });
        return;
      }

      const gwRate = checkRateLimit(`gw:${gateway.id}`, 120);
      if (!gwRate.allowed) {
        res.status(429).json({
          success: false,
          message: 'Gateway rate limit exceeded.',
        });
        return;
      }

      req.gateway = gateway;
      next();
    } catch (err) {
      console.error('Gateway auth error:', err);
      res.status(500).json({ success: false, message: 'Internal server error.' });
    }
  };

  // ENDPOINT 3.1: Device Registration & Pairing
  app.post('/api/v1/gateway/register', requireGatewayAuth, async (req: GatewayRequest, res: Response) => {
    const gateway = req.gateway!;
    const body = (req.body ?? {}) as Record<string, unknown>;

    if (typeof body.gatewayCode === 'string' && body.gatewayCode.trim() !== gateway.gatewayCode) {
      res.status(400).json({
        success: false,
        message: 'Body gatewayCode does not match X-Gateway-Code header.',
      });
      return;
    }

    const deviceName =
      typeof body.deviceName === 'string' && body.deviceName.trim()
        ? body.deviceName.trim().slice(0, 128)
        : gateway.deviceName || gateway.gatewayCode;
    const model = typeof body.model === 'string' ? body.model.trim().slice(0, 128) : '';
    const osVersion = typeof body.osVersion === 'string' ? body.osVersion.trim().slice(0, 64) : '';
    const simSlots = sanitizeSimSlots(body.simSlots);

    try {
      const updated = await db.registerGateway(gateway.id, {
        deviceName,
        model,
        osVersion,
        simSlots,
        status: gateway.approved ? 'ONLINE' : 'PENDING_APPROVAL',
      });

      res.status(200).json({
        success: true,
        message: updated.approved
          ? 'Device registered and paired successfully.'
          : 'Device registered and awaiting admin approval.',
        approved: updated.approved,
        token: null,
      });
    } catch (err) {
      console.error('Gateway register error:', err);
      res.status(500).json({ success: false, message: 'Failed to register gateway.' });
    }
  });

  // ENDPOINT 3.2: Device Heartbeat & Hardware Telemetry
  app.post('/api/v1/gateway/heartbeat', requireGatewayAuth, async (req: GatewayRequest, res: Response) => {
    const gateway = req.gateway!;
    const body = (req.body ?? {}) as Record<string, unknown>;

    const batteryLevel =
      typeof body.batteryLevel === 'number' && Number.isFinite(body.batteryLevel)
        ? Math.max(0, Math.min(100, Math.round(body.batteryLevel)))
        : null;
    const isCharging = typeof body.isCharging === 'boolean' ? body.isCharging : null;
    const signalStrength =
      typeof body.signalStrength === 'number' && Number.isFinite(body.signalStrength)
        ? Math.max(0, Math.min(5, Math.round(body.signalStrength)))
        : null;
    const networkType = typeof body.networkType === 'string' ? body.networkType.trim().slice(0, 64) : null;
    const simSlots = Array.isArray(body.simSlots) ? sanitizeSimSlots(body.simSlots) : gateway.simSlots;
    const pendingCount =
      typeof body.pendingCount === 'number' && Number.isFinite(body.pendingCount)
        ? Math.max(0, Math.round(body.pendingCount))
        : 0;
    const uptimeSeconds =
      typeof body.uptimeSeconds === 'number' && Number.isFinite(body.uptimeSeconds)
        ? Math.max(0, Math.round(body.uptimeSeconds))
        : null;

    try {
      await db.updateHeartbeat(gateway.id, {
        batteryLevel,
        isCharging,
        signalStrength,
        networkType,
        simSlots,
        pendingCount,
        uptimeSeconds,
      });

      res.status(200).json({
        success: true,
        status: 'ONLINE',
        serverTime: Date.now(),
        commands: [],
      });
    } catch (err) {
      console.error('Gateway heartbeat error:', err);
      res.status(500).json({ success: false, message: 'Failed to record heartbeat.' });
    }
  });

  // ENDPOINT 3.3: Poll Pending Outgoing SMS Queue
  app.get('/api/v1/gateway/queue/pending', requireGatewayAuth, async (req: GatewayRequest, res: Response) => {
    const gateway = req.gateway!;
    const rawLimit = Number(req.query.limit ?? 10);
    const batchLimit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(10, Math.floor(rawLimit))) : 10;

    try {
      const dequeued = await db.dequeuePendingSms(gateway.id, batchLimit);
      const items = dequeued.map((msg) => ({
        id: msg.id,
        recipient: msg.recipient,
        message: msg.message,
        simSlot: msg.simSlot,
        priority: msg.priority,
      }));

      res.status(200).json({
        success: true,
        count: items.length,
        items,
      });
    } catch (err) {
      console.error('Queue poll error:', err);
      res.status(500).json({ success: false, message: 'Failed to poll SMS queue.' });
    }
  });

  // ENDPOINT 3.4: Report SMS Transmission / Delivery Status
  app.post(
    '/api/v1/gateway/sms/:id/status',
    requireGatewayAuth,
    async (req: GatewayRequest, res: Response) => {
      const gateway = req.gateway!;
      const smsId = String(req.params.id ?? '').trim();
      const body = (req.body ?? {}) as Record<string, unknown>;
      const status = typeof body.status === 'string' ? body.status.trim().toUpperCase() : '';

      const validStatuses: SmsStatus[] = ['SENDING', 'SENT', 'DELIVERED', 'FAILED'];
      if (!validStatuses.includes(status as SmsStatus)) {
        res.status(400).json({
          success: false,
          message: 'Invalid status. Must be SENDING, SENT, DELIVERED, or FAILED.',
        });
        return;
      }

      try {
        const updated = await db.updateSmsStatus(smsId, gateway.id, {
          status: status as SmsStatus,
          partsCount:
            typeof body.partsCount === 'number' && Number.isFinite(body.partsCount)
              ? Math.max(1, Math.round(body.partsCount))
              : undefined,
          partsSent:
            typeof body.partsSent === 'number' && Number.isFinite(body.partsSent)
              ? Math.max(0, Math.round(body.partsSent))
              : undefined,
          carrierErrorCode:
            typeof body.carrierErrorCode === 'number' && Number.isFinite(body.carrierErrorCode)
              ? Math.round(body.carrierErrorCode)
              : null,
          errorMessage:
            typeof body.errorMessage === 'string' ? body.errorMessage.trim().slice(0, 500) : null,
          deliveredAt:
            typeof body.deliveredAt === 'number' &&
            Number.isFinite(body.deliveredAt) &&
            body.deliveredAt > 0
              ? Math.round(body.deliveredAt)
              : null,
        });

        if (!updated) {
          res.status(404).json({ success: false, message: 'SMS record not found for this gateway.' });
          return;
        }

        const targetWebhook = updated.webhookUrl || process.env.DEFAULT_WEBHOOK_URL?.trim() || '';
        if (targetWebhook) {
          void dispatchWebhook(targetWebhook, {
            event: 'sms.status',
            messageId: updated.id,
            recipient: updated.recipient,
            status: updated.status,
            partsCount: updated.partsCount,
            partsSent: updated.partsSent,
            carrierErrorCode: updated.carrierErrorCode,
            errorMessage: updated.errorMessage,
            deliveredAt: updated.deliveredAt,
            gatewayCode: gateway.gatewayCode,
            timestamp: Date.now(),
          });
        }

        res.status(200).json({
          success: true,
          message: 'Status updated',
        });
      } catch (err) {
        console.error('SMS status update error:', err);
        res.status(500).json({ success: false, message: 'Failed to update SMS status.' });
      }
    }
  );

  // ENDPOINT 3.5: Forward Incoming SMS to Server
  app.post(
    '/api/v1/gateway/sms/incoming',
    requireGatewayAuth,
    async (req: GatewayRequest, res: Response) => {
      const gateway = req.gateway!;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const sender = typeof body.sender === 'string' ? body.sender.trim().slice(0, 64) : '';
      const message = typeof body.message === 'string' ? body.message.slice(0, 4000) : '';
      const simSlot =
        typeof body.simSlot === 'number' && Number.isFinite(body.simSlot)
          ? Math.max(0, Math.min(3, Math.round(body.simSlot)))
          : 0;
      const receivedAt =
        typeof body.timestamp === 'number' &&
        Number.isFinite(body.timestamp) &&
        body.timestamp > 0 &&
        body.timestamp < 8.64e15
          ? Math.round(body.timestamp)
          : Date.now();

      if (!sender || !message) {
        res.status(400).json({ success: false, message: 'sender and message are required.' });
        return;
      }

      try {
        const logged = await db.logIncomingSms({
          gatewayId: gateway.id,
          sender,
          message,
          simSlot,
          receivedAt,
        });

        const defaultWebhook = process.env.DEFAULT_WEBHOOK_URL?.trim() || '';
        if (defaultWebhook) {
          void dispatchWebhook(defaultWebhook, {
            event: 'sms.incoming',
            id: logged.id,
            gatewayCode: gateway.gatewayCode,
            sender: logged.sender,
            message: logged.message,
            simSlot: logged.simSlot,
            timestamp: logged.receivedAt,
          });
        }

        res.status(200).json({
          success: true,
          message: 'Incoming SMS logged and forwarded.',
        });
      } catch (err) {
        console.error('Incoming SMS error:', err);
        res.status(500).json({ success: false, message: 'Failed to log incoming SMS.' });
      }
    }
  );

  // =========================================================================
  // 2. EXTERNAL CLIENT WEBSITE API (/api/v1/messages/*)
  // =========================================================================
  const requireApiKeyAuth = async (req: ClientApiRequest, res: Response, next: NextFunction) => {
    const rawKeyHeader = req.headers['x-api-key'];
    const rawKey = typeof rawKeyHeader === 'string' ? rawKeyHeader.trim() : '';

    if (!rawKey) {
      res.status(401).json({ success: false, message: 'Missing X-API-Key header.' });
      return;
    }

    try {
      const apiKey = await db.getApiKeyByHash(hashSecret(rawKey));
      if (!apiKey || !apiKey.isActive) {
        res.status(401).json({ success: false, message: 'Invalid or revoked API key.' });
        return;
      }

      const rate = checkRateLimit(`apikey:${apiKey.id}`, apiKey.rateLimitPerMin);
      if (!rate.allowed) {
        res.status(429).json({
          success: false,
          message: 'Rate limit exceeded for this API key.',
        });
        return;
      }

      req.apiKey = apiKey;
      next();
    } catch (err) {
      console.error('API key auth error:', err);
      res.status(500).json({ success: false, message: 'Internal server error.' });
    }
  };

  // 4.1 Send Single SMS
  app.post('/api/v1/messages/send', requireApiKeyAuth, async (req: ClientApiRequest, res: Response) => {
    const apiKey = req.apiKey!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const recipient = typeof body.recipient === 'string' ? body.recipient.trim() : '';
    const message = typeof body.message === 'string' ? body.message : '';
    const gatewayCode = typeof body.gatewayCode === 'string' ? body.gatewayCode.trim() : '';
    const simSlot =
      body.simSlot === 0 || body.simSlot === 1 ? body.simSlot : null;
    const priority = body.priority === 2 ? 2 : 1;

    if (!recipient || recipient.length > 32) {
      res.status(400).json({ success: false, message: 'Valid recipient phone number is required.' });
      return;
    }
    if (!message.trim() || message.length > 2000) {
      res.status(400).json({ success: false, message: 'Message body (1-2000 chars) is required.' });
      return;
    }

    const scheduledParsed = parseScheduledAt(body.scheduledAt);
    if (!scheduledParsed.ok) {
      res.status(400).json({ success: false, message: scheduledParsed.error });
      return;
    }

    let webhookUrl: string | null = apiKey.defaultWebhookUrl;
    if (typeof body.webhookUrl === 'string' && body.webhookUrl.trim()) {
      const check = validateWebhookUrl(body.webhookUrl);
      if (!check.valid || !check.url || !(await verifyResolvedWebhookHost(check.url))) {
        res.status(400).json({ success: false, message: check.error ?? 'Webhook URL host is not allowed.' });
        return;
      }
      webhookUrl = check.url;
    }

    try {
      const blocked = await db.isPhoneBlocked(recipient);
      if (blocked) {
        res.status(403).json({
          success: false,
          blocked: true,
          message: 'Recipient phone number is blocked and cannot receive SMS.',
        });
        return;
      }

      let gatewayId: string | null = null;
      if (gatewayCode) {
        const gw = await db.getGatewayByCode(gatewayCode);
        if (!gw) {
          res.status(404).json({ success: false, message: `Gateway ${gatewayCode} not found.` });
          return;
        }
        gatewayId = gw.id;
      }

      if (priority === 1) {
        const otpLimit = await db.consumeOtpRateLimit(recipient);
        if (!otpLimit.allowed) {
          res.setHeader('Retry-After', String(otpLimit.retryAfterSeconds));
          res.status(429).json({
            success: false,
            rateLimited: true,
            rule: otpLimit.rule,
            retryAfterSeconds: otpLimit.retryAfterSeconds,
            message: otpLimit.message,
          });
          return;
        }
      }

      const created = await db.enqueueSms({
        gatewayId,
        apiKeyId: apiKey.id,
        recipient,
        message,
        simSlot,
        priority,
        webhookUrl,
        scheduledAt: scheduledParsed.value,
      });

      res.status(202).json({
        success: true,
        messageId: created.id,
        status: created.status,
        scheduledAt: created.scheduledAt,
      });
    } catch (err) {
      console.error('Send SMS error:', err);
      res.status(500).json({ success: false, message: 'Failed to enqueue SMS.' });
    }
  });

  // 4.2 Send Bulk SMS
  app.post('/api/v1/messages/send-bulk', requireApiKeyAuth, async (req: ClientApiRequest, res: Response) => {
    const apiKey = req.apiKey!;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const recipientsRaw = Array.isArray(body.recipients) ? body.recipients : [];
    const recipients = recipientsRaw
      .filter((r): r is string => typeof r === 'string' && r.trim().length > 0 && r.trim().length <= 32)
      .map((r) => r.trim());
    const message = typeof body.message === 'string' ? body.message : '';
    const gatewayCode = typeof body.gatewayCode === 'string' ? body.gatewayCode.trim() : '';
    const simSlot =
      body.simSlot === 0 || body.simSlot === 1 ? body.simSlot : null;
    const priority = body.priority === 2 ? 2 : 1;

    if (recipients.length === 0 || recipients.length > 500) {
      res.status(400).json({
        success: false,
        message: 'Provide 1 to 500 valid recipient phone numbers.',
      });
      return;
    }
    if (!message.trim() || message.length > 2000) {
      res.status(400).json({ success: false, message: 'Message body (1-2000 chars) is required.' });
      return;
    }

    const scheduledParsed = parseScheduledAt(body.scheduledAt);
    if (!scheduledParsed.ok) {
      res.status(400).json({ success: false, message: scheduledParsed.error });
      return;
    }

    let webhookUrl: string | null = apiKey.defaultWebhookUrl;
    if (typeof body.webhookUrl === 'string' && body.webhookUrl.trim()) {
      const check = validateWebhookUrl(body.webhookUrl);
      if (!check.valid || !check.url || !(await verifyResolvedWebhookHost(check.url))) {
        res.status(400).json({ success: false, message: check.error ?? 'Webhook URL host is not allowed.' });
        return;
      }
      webhookUrl = check.url;
    }

    try {
      const blockedMap = await db.filterBlockedPhones(recipients);
      const allowedRecipients: string[] = [];
      const skippedBlockedNumbers: string[] = [];
      for (const r of recipients) {
        if (blockedMap.has(normalizePhoneKey(r))) {
          skippedBlockedNumbers.push(r);
        } else {
          allowedRecipients.push(r);
        }
      }

      if (allowedRecipients.length === 0) {
        res.status(403).json({
          success: false,
          blocked: true,
          message: 'All recipient phone numbers are blocked.',
        });
        return;
      }

      let gatewayId: string | null = null;
      if (gatewayCode) {
        const gw = await db.getGatewayByCode(gatewayCode);
        if (!gw) {
          res.status(404).json({ success: false, message: `Gateway ${gatewayCode} not found.` });
          return;
        }
        gatewayId = gw.id;
      }

      const finalRecipients: string[] = [];
      const skippedRateLimitedNumbers: string[] = [];
      let lastLimitError: { retryAfterSeconds: number; message?: string; rule?: string } | null = null;

      for (const recipient of allowedRecipients) {
        if (priority === 1) {
          const otpLimit = await db.consumeOtpRateLimit(recipient);
          if (!otpLimit.allowed) {
            skippedRateLimitedNumbers.push(recipient);
            lastLimitError = otpLimit;
            continue;
          }
        }
        finalRecipients.push(recipient);
      }

      if (finalRecipients.length === 0 && lastLimitError) {
        res.setHeader('Retry-After', String(lastLimitError.retryAfterSeconds));
        res.status(429).json({
          success: false,
          rateLimited: true,
          rule: lastLimitError.rule,
          retryAfterSeconds: lastLimitError.retryAfterSeconds,
          message: lastLimitError.message ?? 'OTP rate limit exceeded for all recipients.',
        });
        return;
      }

      const messageIds: string[] = [];
      for (const recipient of finalRecipients) {
        const created = await db.enqueueSms({
          gatewayId,
          apiKeyId: apiKey.id,
          recipient,
          message,
          simSlot,
          priority,
          webhookUrl,
          scheduledAt: scheduledParsed.value,
        });
        messageIds.push(created.id);
      }

      res.status(202).json({
        success: true,
        count: messageIds.length,
        skippedBlockedCount: skippedBlockedNumbers.length,
        skippedBlockedNumbers,
        skippedRateLimitedCount: skippedRateLimitedNumbers.length,
        skippedRateLimitedNumbers,
        messageIds,
        scheduledAt: scheduledParsed.value,
        status: 'PENDING',
      });
    } catch (err) {
      console.error('Send bulk SMS error:', err);
      res.status(500).json({ success: false, message: 'Failed to enqueue bulk SMS.' });
    }
  });

  // 4.3 Check SMS Status
  app.get('/api/v1/messages/:id', requireApiKeyAuth, async (req: ClientApiRequest, res: Response) => {
    const apiKey = req.apiKey!;
    const smsId = String(req.params.id ?? '').trim();

    try {
      const sms = await db.getSmsById(smsId);
      if (!sms || sms.apiKeyId !== apiKey.id) {
        res.status(404).json({ success: false, message: 'Message not found.' });
        return;
      }

      res.status(200).json({
        success: true,
        message: {
          id: sms.id,
          recipient: sms.recipient,
          status: sms.status,
          simSlot: sms.simSlot,
          priority: sms.priority,
          partsCount: sms.partsCount,
          partsSent: sms.partsSent,
          carrierErrorCode: sms.carrierErrorCode,
          errorMessage: sms.errorMessage,
          gatewayCode: sms.gatewayCode ?? null,
          scheduledAt: sms.scheduledAt,
          createdAt: sms.createdAt,
          dispatchedAt: sms.dispatchedAt,
          deliveredAt: sms.deliveredAt,
        },
      });
    } catch (err) {
      console.error('Check SMS status error:', err);
      res.status(500).json({ success: false, message: 'Failed to retrieve message status.' });
    }
  });

  // =========================================================================
  // 3. ADMIN AUTHENTICATION & DASHBOARD API (/api/admin/*)
  // =========================================================================
  app.get('/api/admin/auth/status', async (req: Request, res: Response) => {
    const configuredPass = process.env.ADMIN_PASSWORD?.trim() ?? '';
    const storedHash = await db.getAdminPasswordHash();
    const needsSetup = !configuredPass && !storedHash;
    const token = extractBearerToken(req);
    const authenticated = Boolean(token && verifyAdminToken(token));

    res.json({
      needsSetup,
      authenticated,
      dbMode: db.mode,
    });
  });

  app.post('/api/admin/auth/setup', async (req: Request, res: Response) => {
    const setupRate = checkRateLimit(`admin-setup:${req.ip ?? 'unknown'}`, 5);
    if (!setupRate.allowed) {
      res.status(429).json({ success: false, message: 'Too many setup attempts. Try again shortly.' });
      return;
    }

    const configuredPass = process.env.ADMIN_PASSWORD?.trim() ?? '';
    if (configuredPass) {
      res.status(403).json({
        success: false,
        message: 'Admin password is already configured via environment secrets.',
      });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const password = typeof body.password === 'string' ? body.password : '';
    if (password.length < 8) {
      res.status(400).json({
        success: false,
        message: 'Password must be at least 8 characters long.',
      });
      return;
    }

    try {
      const hash = hashPassword(password);
      const claimed = await db.claimAdminPasswordHash(hash);
      if (!claimed) {
        res.status(409).json({
          success: false,
          message: 'Admin password has already been claimed.',
        });
        return;
      }

      res.status(201).json({
        success: true,
        token: signAdminToken(),
      });
    } catch (err) {
      console.error('Admin setup error:', err);
      res.status(500).json({ success: false, message: 'Failed to configure admin password.' });
    }
  });

  app.post('/api/admin/auth/login', async (req: Request, res: Response) => {
    const loginRate = checkRateLimit(`admin-login:${req.ip ?? 'unknown'}`, 10);
    if (!loginRate.allowed) {
      res.status(429).json({ success: false, message: 'Too many login attempts. Please wait a minute.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password) {
      res.status(400).json({ success: false, message: 'Password is required.' });
      return;
    }

    try {
      const configuredPass = process.env.ADMIN_PASSWORD?.trim() ?? '';
      if (configuredPass) {
        if (!verifyConfiguredAdminPassword(password, configuredPass)) {
          res.status(401).json({ success: false, message: 'Invalid admin password.' });
          return;
        }
        res.json({ success: true, token: signAdminToken() });
        return;
      }

      const storedHash = await db.getAdminPasswordHash();
      if (!storedHash) {
        res.status(400).json({
          success: false,
          message: 'No admin password configured yet. Complete first-run setup.',
        });
        return;
      }

      if (!verifyPassword(password, storedHash)) {
        res.status(401).json({ success: false, message: 'Invalid admin password.' });
        return;
      }

      res.json({ success: true, token: signAdminToken() });
    } catch (err) {
      console.error('Admin login error:', err);
      res.status(500).json({ success: false, message: 'Failed to sign in.' });
    }
  });

  const requireAdminAuth = (req: Request, res: Response, next: NextFunction) => {
    const token = extractBearerToken(req);
    if (!token || !verifyAdminToken(token)) {
      res.status(401).json({ success: false, message: 'Admin authentication required.' });
      return;
    }
    next();
  };

  app.get('/api/admin/overview', requireAdminAuth, async (_req: Request, res: Response) => {
    try {
      const [stats, gateways, recentMessages] = await Promise.all([
        db.getOverviewStats(),
        db.listGateways(),
        db.listSmsMessages({ limit: 8 }),
      ]);
      res.json({
        stats,
        gateways: gateways.map(formatSafeGateway),
        recentMessages,
      });
    } catch (err) {
      console.error('Overview error:', err);
      res.status(500).json({ success: false, message: 'Failed to load overview.' });
    }
  });

  app.get('/api/admin/gateways', requireAdminAuth, async (_req: Request, res: Response) => {
    try {
      const gateways = await db.listGateways();
      res.json({ gateways: gateways.map(formatSafeGateway) });
    } catch (err) {
      console.error('List gateways error:', err);
      res.status(500).json({ success: false, message: 'Failed to list gateways.' });
    }
  });

  app.post('/api/admin/gateways', requireAdminAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const deviceName =
      typeof body.deviceName === 'string' && body.deviceName.trim()
        ? body.deviceName.trim().slice(0, 128)
        : 'Android Gateway';
    const approved = typeof body.approved === 'boolean' ? body.approved : true;

    try {
      let gatewayCode = generateGatewayCode();
      for (let i = 0; i < 5; i++) {
        const exists = await db.getGatewayByCode(gatewayCode);
        if (!exists) break;
        gatewayCode = generateGatewayCode();
      }
      const rawToken = generateDeviceToken();
      const created = await db.createGateway({
        gatewayCode,
        deviceName,
        tokenHash: hashSecret(rawToken),
        approved,
      });

      res.status(201).json({
        gateway: formatSafeGateway(created),
        token: rawToken,
      });
    } catch (err) {
      console.error('Create gateway error:', err);
      res.status(500).json({ success: false, message: 'Failed to create gateway.' });
    }
  });

  app.patch('/api/admin/gateways/:id', requireAdminAuth, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '').trim();
    const body = (req.body ?? {}) as Record<string, unknown>;

    let dailyLimit: number | null | undefined = undefined;
    if (body.dailyLimit !== undefined) {
      if (body.dailyLimit === null || body.dailyLimit === '') {
        dailyLimit = null;
      } else {
        const parsedLimit = Number(body.dailyLimit);
        if (!Number.isFinite(parsedLimit) || parsedLimit < 1 || parsedLimit > 100000) {
          res.status(400).json({
            success: false,
            message: 'Daily SMS limit must be between 1 and 100,000 (or leave empty for unlimited).',
          });
          return;
        }
        dailyLimit = Math.round(parsedLimit);
      }
    }

    try {
      const updated = await db.updateGatewayAdmin(id, {
        approved: typeof body.approved === 'boolean' ? body.approved : undefined,
        deviceName: typeof body.deviceName === 'string' ? body.deviceName.trim().slice(0, 128) : undefined,
        dailyLimit,
        simFailover: typeof body.simFailover === 'boolean' ? body.simFailover : undefined,
      });
      if (!updated) {
        res.status(404).json({ success: false, message: 'Gateway not found.' });
        return;
      }
      res.json({ gateway: formatSafeGateway(updated) });
    } catch (err) {
      console.error('Update gateway error:', err);
      res.status(500).json({ success: false, message: 'Failed to update gateway.' });
    }
  });

  app.post('/api/admin/gateways/:id/rotate-token', requireAdminAuth, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '').trim();
    const rawToken = generateDeviceToken();

    try {
      const updated = await db.updateGatewayAdmin(id, {
        tokenHash: hashSecret(rawToken),
      });
      if (!updated) {
        res.status(404).json({ success: false, message: 'Gateway not found.' });
        return;
      }
      res.json({
        gateway: formatSafeGateway(updated),
        token: rawToken,
      });
    } catch (err) {
      console.error('Rotate gateway token error:', err);
      res.status(500).json({ success: false, message: 'Failed to rotate token.' });
    }
  });

  app.delete('/api/admin/gateways/:id', requireAdminAuth, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '').trim();
    try {
      const deleted = await db.deleteGateway(id);
      if (!deleted) {
        res.status(404).json({ success: false, message: 'Gateway not found.' });
        return;
      }
      res.json({ success: true });
    } catch (err) {
      console.error('Delete gateway error:', err);
      res.status(500).json({ success: false, message: 'Failed to delete gateway.' });
    }
  });

  app.get('/api/admin/messages', requireAdminAuth, async (req: Request, res: Response) => {
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : 'ALL';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const gatewayId = typeof req.query.gatewayId === 'string' ? req.query.gatewayId.trim() : '';
    const limit = Number(req.query.limit ?? 150);

    try {
      const messages = await db.listSmsMessages({
        status,
        search,
        gatewayId: gatewayId || undefined,
        limit: Number.isFinite(limit) ? limit : 150,
      });
      res.json({ messages });
    } catch (err) {
      console.error('List messages error:', err);
      res.status(500).json({ success: false, message: 'Failed to list SMS messages.' });
    }
  });

  app.get('/api/admin/messages/export', requireAdminAuth, async (req: Request, res: Response) => {
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : 'ALL';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const gatewayId = typeof req.query.gatewayId === 'string' ? req.query.gatewayId.trim() : '';

    try {
      const messages = await db.listSmsMessages({
        status,
        search,
        gatewayId: gatewayId || undefined,
        limit: 5000,
      });

      const header = [
        'ID',
        'Recipient',
        'Message',
        'Status',
        'GatewayCode',
        'SIMSlot',
        'Priority',
        'PartsSent',
        'PartsCount',
        'ScheduledAt',
        'DispatchedAt',
        'DeliveredAt',
        'CreatedAt',
        'ErrorMessage',
      ].join(',');

      const fmtIso = (ms: number | null) => (ms ? new Date(ms).toISOString() : '');
      const lines = messages.map((m) =>
        [
          escapeCsvCell(m.id),
          escapeCsvCell(m.recipient),
          escapeCsvCell(m.message),
          escapeCsvCell(m.status),
          escapeCsvCell(m.gatewayCode ?? 'Auto'),
          escapeCsvCell(m.simSlot === null ? 'Auto' : `SIM ${m.simSlot + 1}`),
          escapeCsvCell(m.priority === 1 ? 'OTP' : 'Normal'),
          escapeCsvCell(m.partsSent),
          escapeCsvCell(m.partsCount),
          escapeCsvCell(fmtIso(m.scheduledAt)),
          escapeCsvCell(fmtIso(m.dispatchedAt)),
          escapeCsvCell(fmtIso(m.deliveredAt)),
          escapeCsvCell(fmtIso(m.createdAt)),
          escapeCsvCell(m.errorMessage ?? ''),
        ].join(',')
      );

      const csv = `\uFEFF${header}\r\n${lines.join('\r\n')}\r\n`;
      const dateStr = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="sms-logs-${dateStr}.csv"`);
      res.status(200).send(csv);
    } catch (err) {
      console.error('Export messages CSV error:', err);
      res.status(500).json({ success: false, message: 'Failed to export SMS logs.' });
    }
  });

  app.get('/api/admin/analytics', requireAdminAuth, async (req: Request, res: Response) => {
    const rawDays = Number(req.query.days ?? 7);
    const days = Number.isFinite(rawDays) ? Math.max(1, Math.min(90, Math.round(rawDays))) : 7;
    try {
      const report = await db.getAnalyticsReport(days);
      res.json({ report });
    } catch (err) {
      console.error('Analytics report error:', err);
      res.status(500).json({ success: false, message: 'Failed to load analytics report.' });
    }
  });

  app.post('/api/admin/messages/test', requireAdminAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const recipient = typeof body.recipient === 'string' ? body.recipient.trim() : '';
    const message = typeof body.message === 'string' ? body.message : '';
    const gatewayId = typeof body.gatewayId === 'string' && body.gatewayId.trim() ? body.gatewayId.trim() : null;
    const simSlot = body.simSlot === 0 || body.simSlot === 1 ? body.simSlot : null;
    const priority = body.priority === 2 ? 2 : 1;

    if (!recipient || recipient.length > 32) {
      res.status(400).json({ success: false, message: 'Valid recipient phone number is required.' });
      return;
    }
    if (!message.trim() || message.length > 2000) {
      res.status(400).json({ success: false, message: 'Message text is required.' });
      return;
    }

    const scheduledParsed = parseScheduledAt(body.scheduledAt);
    if (!scheduledParsed.ok) {
      res.status(400).json({ success: false, message: scheduledParsed.error });
      return;
    }

    try {
      const blocked = await db.isPhoneBlocked(recipient);
      if (blocked) {
        res.status(403).json({
          success: false,
          message: `Number ${recipient} is blocked. Unblock it in Blocklist before sending.`,
        });
        return;
      }

      if (gatewayId) {
        const gw = await db.getGatewayById(gatewayId);
        if (!gw) {
          res.status(404).json({ success: false, message: 'Selected gateway not found.' });
          return;
        }
      }

      if (priority === 1) {
        const otpLimit = await db.consumeOtpRateLimit(recipient);
        if (!otpLimit.allowed) {
          res.setHeader('Retry-After', String(otpLimit.retryAfterSeconds));
          res.status(429).json({
            success: false,
            rateLimited: true,
            rule: otpLimit.rule,
            retryAfterSeconds: otpLimit.retryAfterSeconds,
            message: otpLimit.message,
          });
          return;
        }
      }

      const created = await db.enqueueSms({
        gatewayId,
        apiKeyId: null,
        recipient,
        message,
        simSlot,
        priority,
        webhookUrl: null,
        scheduledAt: scheduledParsed.value,
      });

      res.status(201).json({ success: true, message: created });
    } catch (err) {
      console.error('Test SMS error:', err);
      res.status(500).json({ success: false, message: 'Failed to queue test SMS.' });
    }
  });

  app.post('/api/admin/messages/bulk', requireAdminAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const deduplicate = body.deduplicate !== false;
    const gatewayId =
      typeof body.gatewayId === 'string' && body.gatewayId.trim() ? body.gatewayId.trim() : null;
    const simSlot = body.simSlot === 0 || body.simSlot === 1 ? body.simSlot : null;
    const priority = body.priority === 1 ? 1 : 2;

    const scheduledParsed = parseScheduledAt(body.scheduledAt);
    if (!scheduledParsed.ok) {
      res.status(400).json({ success: false, message: scheduledParsed.error });
      return;
    }

    const entries: { recipient: string; message: string }[] = [];
    const seen = new Set<string>();

    if (Array.isArray(body.items)) {
      for (const rawItem of body.items) {
        if (!rawItem || typeof rawItem !== 'object') {
          res.status(400).json({ success: false, message: 'Each bulk item must contain recipient and message.' });
          return;
        }
        const obj = rawItem as Record<string, unknown>;
        const rec = typeof obj.recipient === 'string' ? obj.recipient.trim() : '';
        const msg = typeof obj.message === 'string' ? obj.message : '';
        if (!rec || rec.length > 32) {
          res.status(400).json({
            success: false,
            message: `Invalid recipient phone number "${rec.slice(0, 20)}".`,
          });
          return;
        }
        if (!msg.trim() || msg.length > 2000) {
          res.status(400).json({
            success: false,
            message: `Message text (1-2000 chars) is required for recipient ${rec}.`,
          });
          return;
        }
        if (deduplicate) {
          if (seen.has(rec)) continue;
          seen.add(rec);
        }
        entries.push({ recipient: rec, message: msg });
      }
      if (entries.length === 0 || entries.length > 500) {
        res.status(400).json({
          success: false,
          message: 'Provide 1 to 500 valid personalized SMS items.',
        });
        return;
      }
    } else {
      const rawList = Array.isArray(body.recipients)
        ? body.recipients.filter((r): r is string => typeof r === 'string')
        : typeof body.recipients === 'string'
          ? body.recipients.split(/[\r\n,;]+/)
          : [];
      const message = typeof body.message === 'string' ? body.message : '';

      if (!message.trim() || message.length > 2000) {
        res.status(400).json({
          success: false,
          message: 'Message text (1-2000 chars) is required.',
        });
        return;
      }

      for (const item of rawList) {
        const trimmed = item.trim();
        if (!trimmed) continue;
        if (trimmed.length > 32) {
          res.status(400).json({
            success: false,
            message: `Phone number "${trimmed.slice(0, 20)}..." exceeds 32 characters.`,
          });
          return;
        }
        if (deduplicate) {
          if (seen.has(trimmed)) continue;
          seen.add(trimmed);
        }
        entries.push({ recipient: trimmed, message });
      }

      if (entries.length === 0 || entries.length > 500) {
        res.status(400).json({
          success: false,
          message: 'Provide 1 to 500 valid recipient phone numbers.',
        });
        return;
      }
    }

    try {
      const blockedMap = await db.filterBlockedPhones(entries.map((e) => e.recipient));
      const allowedEntries: { recipient: string; message: string }[] = [];
      const skippedBlockedNumbers: string[] = [];
      for (const entry of entries) {
        if (blockedMap.has(normalizePhoneKey(entry.recipient))) {
          skippedBlockedNumbers.push(entry.recipient);
        } else {
          allowedEntries.push(entry);
        }
      }

      if (allowedEntries.length === 0) {
        res.status(403).json({
          success: false,
          message: 'All selected recipient numbers are blocked. Unblock them before sending.',
        });
        return;
      }

      if (gatewayId) {
        const gw = await db.getGatewayById(gatewayId);
        if (!gw) {
          res.status(404).json({ success: false, message: 'Selected gateway not found.' });
          return;
        }
      }

      const finalEntries: { recipient: string; message: string }[] = [];
      const skippedRateLimitedNumbers: string[] = [];
      let lastLimitError: { retryAfterSeconds: number; message?: string; rule?: string } | null = null;

      for (const entry of allowedEntries) {
        if (priority === 1) {
          const otpLimit = await db.consumeOtpRateLimit(entry.recipient);
          if (!otpLimit.allowed) {
            skippedRateLimitedNumbers.push(entry.recipient);
            lastLimitError = otpLimit;
            continue;
          }
        }
        finalEntries.push(entry);
      }

      if (finalEntries.length === 0 && lastLimitError) {
        res.setHeader('Retry-After', String(lastLimitError.retryAfterSeconds));
        res.status(429).json({
          success: false,
          rateLimited: true,
          rule: lastLimitError.rule,
          retryAfterSeconds: lastLimitError.retryAfterSeconds,
          message: lastLimitError.message ?? 'OTP rate limit exceeded for all recipients.',
        });
        return;
      }

      const messageIds: string[] = [];
      for (const entry of finalEntries) {
        const created = await db.enqueueSms({
          gatewayId,
          apiKeyId: null,
          recipient: entry.recipient,
          message: entry.message,
          simSlot,
          priority,
          webhookUrl: null,
          scheduledAt: scheduledParsed.value,
        });
        messageIds.push(created.id);
      }

      res.status(201).json({
        success: true,
        count: messageIds.length,
        skippedBlockedCount: skippedBlockedNumbers.length,
        skippedBlockedNumbers,
        skippedRateLimitedCount: skippedRateLimitedNumbers.length,
        skippedRateLimitedNumbers,
        messageIds,
        scheduledAt: scheduledParsed.value,
        status: 'PENDING',
      });
    } catch (err) {
      console.error('Admin bulk SMS error:', err);
      res.status(500).json({ success: false, message: 'Failed to queue bulk SMS.' });
    }
  });

  app.delete('/api/admin/messages/:id', requireAdminAuth, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '').trim();
    try {
      const existing = await db.getSmsById(id);
      if (!existing) {
        res.status(404).json({ success: false, message: 'SMS record not found.' });
        return;
      }
      if (existing.status !== 'PENDING') {
        res.status(409).json({
          success: false,
          message: 'Only PENDING messages can be cancelled.',
        });
        return;
      }
      const cancelled = await db.cancelPendingSms(id);
      if (!cancelled) {
        res.status(409).json({
          success: false,
          message: 'Message was already dispatched and cannot be cancelled.',
        });
        return;
      }
      res.json({ success: true });
    } catch (err) {
      console.error('Cancel pending SMS error:', err);
      res.status(500).json({ success: false, message: 'Failed to cancel SMS.' });
    }
  });

  app.post('/api/admin/messages/:id/retry', requireAdminAuth, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '').trim();
    try {
      const existing = await db.getSmsById(id);
      if (!existing) {
        res.status(404).json({ success: false, message: 'SMS record not found.' });
        return;
      }
      const blocked = await db.isPhoneBlocked(existing.recipient);
      if (blocked) {
        res.status(403).json({
          success: false,
          message: `Cannot retry: ${existing.recipient} is on the Blocked Numbers list.`,
        });
        return;
      }

      if (existing.priority === 1) {
        const otpLimit = await db.consumeOtpRateLimit(existing.recipient);
        if (!otpLimit.allowed) {
          res.setHeader('Retry-After', String(otpLimit.retryAfterSeconds));
          res.status(429).json({
            success: false,
            rateLimited: true,
            rule: otpLimit.rule,
            retryAfterSeconds: otpLimit.retryAfterSeconds,
            message: otpLimit.message,
          });
          return;
        }
      }

      const updated = await db.retrySmsMessage(id);
      if (!updated) {
        res.status(404).json({ success: false, message: 'SMS record not found.' });
        return;
      }
      res.json({ success: true, message: updated });
    } catch (err) {
      console.error('Retry SMS error:', err);
      res.status(500).json({ success: false, message: 'Failed to retry SMS.' });
    }
  });

  app.get('/api/admin/incoming', requireAdminAuth, async (req: Request, res: Response) => {
    const gatewayId = typeof req.query.gatewayId === 'string' ? req.query.gatewayId.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    try {
      const items = await db.listIncomingSms({
        gatewayId: gatewayId || undefined,
        search,
        limit: 150,
      });
      res.json({ items });
    } catch (err) {
      console.error('List incoming SMS error:', err);
      res.status(500).json({ success: false, message: 'Failed to load incoming SMS.' });
    }
  });

  app.get('/api/admin/api-keys', requireAdminAuth, async (_req: Request, res: Response) => {
    try {
      const keys = await db.listApiKeys();
      res.json({ apiKeys: keys.map(formatSafeApiKey) });
    } catch (err) {
      console.error('List API keys error:', err);
      res.status(500).json({ success: false, message: 'Failed to list API keys.' });
    }
  });

  app.post('/api/admin/api-keys', requireAdminAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 128) : '';
    const rateLimitPerMin =
      typeof body.rateLimitPerMin === 'number' && Number.isFinite(body.rateLimitPerMin)
        ? Math.max(1, Math.min(1000, Math.round(body.rateLimitPerMin)))
        : 60;

    if (!name) {
      res.status(400).json({ success: false, message: 'API key name is required.' });
      return;
    }

    let defaultWebhookUrl: string | null = null;
    if (typeof body.defaultWebhookUrl === 'string' && body.defaultWebhookUrl.trim()) {
      const check = validateWebhookUrl(body.defaultWebhookUrl);
      if (!check.valid || !check.url || !(await verifyResolvedWebhookHost(check.url))) {
        res.status(400).json({ success: false, message: check.error ?? 'Webhook URL host is not allowed.' });
        return;
      }
      defaultWebhookUrl = check.url;
    }

    try {
      const generated = generateClientApiKey();
      const created = await db.createApiKey({
        name,
        keyPrefix: generated.prefix,
        keyHash: generated.hash,
        rateLimitPerMin,
        defaultWebhookUrl,
      });

      res.status(201).json({
        apiKey: formatSafeApiKey(created),
        rawKey: generated.rawKey,
      });
    } catch (err) {
      console.error('Create API key error:', err);
      res.status(500).json({ success: false, message: 'Failed to generate API key.' });
    }
  });

  app.patch('/api/admin/api-keys/:id', requireAdminAuth, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '').trim();
    const body = (req.body ?? {}) as Record<string, unknown>;

    let defaultWebhookUrl: string | null | undefined = undefined;
    if (body.defaultWebhookUrl === null || (typeof body.defaultWebhookUrl === 'string' && !body.defaultWebhookUrl.trim())) {
      defaultWebhookUrl = null;
    } else if (typeof body.defaultWebhookUrl === 'string') {
      const check = validateWebhookUrl(body.defaultWebhookUrl);
      if (!check.valid || !check.url || !(await verifyResolvedWebhookHost(check.url))) {
        res.status(400).json({ success: false, message: check.error ?? 'Webhook URL host is not allowed.' });
        return;
      }
      defaultWebhookUrl = check.url;
    }

    try {
      const updated = await db.updateApiKey(id, {
        isActive: typeof body.isActive === 'boolean' ? body.isActive : undefined,
        rateLimitPerMin:
          typeof body.rateLimitPerMin === 'number' && Number.isFinite(body.rateLimitPerMin)
            ? Math.max(1, Math.min(1000, Math.round(body.rateLimitPerMin)))
            : undefined,
        defaultWebhookUrl,
      });
      if (!updated) {
        res.status(404).json({ success: false, message: 'API key not found.' });
        return;
      }
      res.json({ apiKey: formatSafeApiKey(updated) });
    } catch (err) {
      console.error('Update API key error:', err);
      res.status(500).json({ success: false, message: 'Failed to update API key.' });
    }
  });

  app.delete('/api/admin/api-keys/:id', requireAdminAuth, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '').trim();
    try {
      const deleted = await db.deleteApiKey(id);
      if (!deleted) {
        res.status(404).json({ success: false, message: 'API key not found.' });
        return;
      }
      res.json({ success: true });
    } catch (err) {
      console.error('Delete API key error:', err);
      res.status(500).json({ success: false, message: 'Failed to delete API key.' });
    }
  });

  // SMS Templates Admin CRUD
  const parseTemplateCategory = (raw: unknown): SmsTemplateCategory => {
    if (raw === 'otp' || raw === 'order' || raw === 'promo' || raw === 'alert' || raw === 'general') {
      return raw;
    }
    return 'general';
  };

  app.get('/api/admin/templates', requireAdminAuth, async (_req: Request, res: Response) => {
    try {
      const templates = await db.listSmsTemplates();
      res.json({ templates });
    } catch (err) {
      console.error('List SMS templates error:', err);
      res.status(500).json({ success: false, message: 'Failed to load SMS templates.' });
    }
  });

  app.post('/api/admin/templates', requireAdminAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
    const category = parseTemplateCategory(body.category);
    const text = typeof body.body === 'string' ? body.body : '';

    if (!name) {
      res.status(400).json({ success: false, message: 'Template name is required.' });
      return;
    }
    if (!text.trim() || text.length > 2000) {
      res.status(400).json({ success: false, message: 'Template message (1-2000 chars) is required.' });
      return;
    }

    try {
      const template = await db.createSmsTemplate({ name, category, body: text });
      res.status(201).json({ success: true, template });
    } catch (err) {
      console.error('Create SMS template error:', err);
      res.status(500).json({ success: false, message: 'Failed to create SMS template.' });
    }
  });

  app.patch('/api/admin/templates/:id', requireAdminAuth, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '').trim();
    const body = (req.body ?? {}) as Record<string, unknown>;
    const name =
      typeof body.name === 'string' ? body.name.trim().slice(0, 80) : undefined;
    const category =
      body.category !== undefined ? parseTemplateCategory(body.category) : undefined;
    const text = typeof body.body === 'string' ? body.body : undefined;

    if (name !== undefined && !name) {
      res.status(400).json({ success: false, message: 'Template name cannot be empty.' });
      return;
    }
    if (text !== undefined && (!text.trim() || text.length > 2000)) {
      res.status(400).json({ success: false, message: 'Template message (1-2000 chars) is required.' });
      return;
    }

    try {
      const template = await db.updateSmsTemplate(id, { name, category, body: text });
      if (!template) {
        res.status(404).json({ success: false, message: 'Template not found.' });
        return;
      }
      res.json({ success: true, template });
    } catch (err) {
      console.error('Update SMS template error:', err);
      res.status(500).json({ success: false, message: 'Failed to update SMS template.' });
    }
  });

  app.delete('/api/admin/templates/:id', requireAdminAuth, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '').trim();
    try {
      const deleted = await db.deleteSmsTemplate(id);
      if (!deleted) {
        res.status(404).json({ success: false, message: 'Template not found.' });
        return;
      }
      res.json({ success: true });
    } catch (err) {
      console.error('Delete SMS template error:', err);
      res.status(500).json({ success: false, message: 'Failed to delete SMS template.' });
    }
  });

  // Blocked Numbers (Blacklist) Admin CRUD
  app.get('/api/admin/blocked-numbers', requireAdminAuth, async (_req: Request, res: Response) => {
    try {
      const blockedNumbers = await db.listBlockedNumbers();
      res.json({ blockedNumbers });
    } catch (err) {
      console.error('List blocked numbers error:', err);
      res.status(500).json({ success: false, message: 'Failed to load blocked numbers.' });
    }
  });

  app.post('/api/admin/blocked-numbers', requireAdminAuth, async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
    const rawInputs = Array.isArray(body.phoneNumbers)
      ? body.phoneNumbers.filter((x): x is string => typeof x === 'string')
      : typeof body.phoneNumber === 'string'
        ? body.phoneNumber.split(/[\r\n,;]+/)
        : [];

    const cleaned: string[] = [];
    for (const item of rawInputs) {
      const t = item.trim();
      if (!t) continue;
      if (t.length > 32) {
        res.status(400).json({ success: false, message: `Phone number "${t.slice(0, 20)}..." is too long.` });
        return;
      }
      if (!normalizePhoneKey(t)) {
        res.status(400).json({ success: false, message: `Invalid phone number "${t}".` });
        return;
      }
      cleaned.push(t);
    }

    if (cleaned.length === 0 || cleaned.length > 500) {
      res.status(400).json({ success: false, message: 'Provide 1 to 500 valid phone numbers to block.' });
      return;
    }

    try {
      let addedCount = 0;
      let existingCount = 0;
      const records = [];
      for (const phoneNumber of cleaned) {
        const resAdd = await db.addBlockedNumber({ phoneNumber, reason });
        records.push(resAdd.record);
        if (resAdd.created) addedCount += 1;
        else existingCount += 1;
      }
      res.status(201).json({
        success: true,
        addedCount,
        existingCount,
        blockedNumbers: records,
      });
    } catch (err) {
      console.error('Add blocked number error:', err);
      res.status(500).json({ success: false, message: 'Failed to block phone number(s).' });
    }
  });

  app.delete('/api/admin/blocked-numbers/:id', requireAdminAuth, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '').trim();
    try {
      const deleted = await db.removeBlockedNumber(id);
      if (!deleted) {
        res.status(404).json({ success: false, message: 'Blocked number entry not found.' });
        return;
      }
      res.json({ success: true });
    } catch (err) {
      console.error('Remove blocked number error:', err);
      res.status(500).json({ success: false, message: 'Failed to unblock phone number.' });
    }
  });

  app.get('/api/admin/deploy-files', requireAdminAuth, (_req: Request, res: Response) => {
    const deployDir = path.resolve(process.cwd(), 'deploy');
    const files = ['docker-compose.yml', 'Caddyfile', 'Dockerfile', '.env.example', 'schema.sql'];
    const result: Record<string, string> = {};

    for (const fileName of files) {
      const resolved = path.resolve(deployDir, fileName);
      if (resolved.startsWith(deployDir + path.sep) && fs.existsSync(resolved)) {
        result[fileName] = fs.readFileSync(resolved, 'utf8');
      }
    }
    res.json({ files: result });
  });

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ success: false, message: 'API endpoint not found.' });
  });

  // =========================================================================
  // 4. FRONTEND VITE / STATIC SERVING
  // =========================================================================
  if (process.env.NODE_ENV !== 'production') {
    const allowedHosts = ['.run.app', 'smsgateway.dhroon.xyz', '.dhroon.xyz', 'localhost', '127.0.0.1'];
    if (process.env.APP_URL) {
      try {
        allowedHosts.push(new URL(process.env.APP_URL).hostname);
      } catch {
        // ignore invalid APP_URL
      }
    }
    const vite = await createViteServer({
      server: { middlewareMode: true, allowedHosts },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`SIM SMS Gateway server listening on http://0.0.0.0:${port} (db: ${db.mode})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

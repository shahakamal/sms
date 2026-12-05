export type GatewayStatus = 'PENDING_APPROVAL' | 'ONLINE' | 'OFFLINE';

export type SmsStatus =
  | 'PENDING'
  | 'DISPATCHED_TO_PHONE'
  | 'SENDING'
  | 'SENT'
  | 'DELIVERED'
  | 'FAILED';

export interface SimSlotInfo {
  slotIndex: number;
  carrierName: string;
  phoneNumber: string;
  signalBars: number;
}

export interface GatewayRecord {
  id: string;
  gatewayCode: string;
  deviceName: string;
  model: string;
  osVersion: string;
  tokenHash: string;
  status: GatewayStatus;
  approved: boolean;
  batteryLevel: number | null;
  isCharging: boolean | null;
  signalStrength: number | null;
  networkType: string | null;
  uptimeSeconds: number | null;
  pendingCount: number;
  simSlots: SimSlotInfo[];
  dailyLimit: number | null;
  simFailover: boolean;
  sentToday?: number;
  lastHeartbeatAt: number | null;
  createdAt: number;
}

export interface SmsMessageRecord {
  id: string;
  gatewayId: string | null;
  gatewayCode?: string | null;
  apiKeyId: string | null;
  recipient: string;
  message: string;
  simSlot: number | null;
  priority: number;
  status: SmsStatus;
  partsCount: number;
  partsSent: number;
  retryCount: number;
  carrierErrorCode: number | null;
  errorMessage: string | null;
  webhookUrl: string | null;
  scheduledAt: number | null;
  dispatchedAt: number | null;
  deliveredAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface IncomingSmsRecord {
  id: string;
  gatewayId: string;
  gatewayCode?: string;
  deviceName?: string;
  sender: string;
  message: string;
  simSlot: number;
  receivedAt: number;
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  rateLimitPerMin: number;
  defaultWebhookUrl: string | null;
  isActive: boolean;
  createdAt: number;
}

export interface OverviewStats {
  totalGateways: number;
  onlineGateways: number;
  offlineGateways: number;
  pendingApprovalGateways: number;
  pendingSms: number;
  dispatchedSms: number;
  sentSms: number;
  deliveredSms: number;
  failedSms: number;
  incomingSmsCount: number;
  activeApiKeys: number;
}

export type SmsTemplateCategory = 'otp' | 'order' | 'promo' | 'alert' | 'general';

export interface SmsTemplateRecord {
  id: string;
  name: string;
  category: SmsTemplateCategory;
  body: string;
  createdAt: number;
  updatedAt: number;
}

export interface BlockedNumberRecord {
  id: string;
  phoneNumber: string;
  normalizedPhone: string;
  reason: string;
  createdAt: number;
}

export interface OtpRateLimitResult {
  allowed: boolean;
  rule?: '5_MIN_COOLDOWN' | '30_MIN_LIMIT';
  retryAfterSeconds: number;
  remainingIn30Min: number;
  message?: string;
}

export interface DailySmsStat {
  date: string;
  total: number;
  delivered: number;
  sent: number;
  failed: number;
  pending: number;
}

export interface GatewayUsageStat {
  id: string;
  gatewayCode: string;
  deviceName: string;
  status: GatewayStatus;
  dailyLimit: number | null;
  simFailover: boolean;
  sentToday: number;
  totalMessages: number;
  deliveredCount: number;
  failedCount: number;
}

export interface AnalyticsReport {
  days: number;
  totals: {
    total: number;
    delivered: number;
    sent: number;
    failed: number;
    pending: number;
  };
  daily: DailySmsStat[];
  gateways: GatewayUsageStat[];
}

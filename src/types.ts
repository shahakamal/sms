export type GatewayStatus = 'PENDING_APPROVAL' | 'ONLINE' | 'OFFLINE';

export type ChargingStatus = 'CHARGING' | 'DISCHARGING' | 'UNKNOWN';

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

export interface GatewayItem {
  id: string;
  gatewayCode: string;
  deviceName: string;
  model: string;
  osVersion: string;
  status: GatewayStatus;
  approved: boolean;
  batteryLevel: number | null;
  isCharging: boolean | null;
  chargingStatus?: ChargingStatus;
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

export interface SmsMessageItem {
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

export interface IncomingSmsItem {
  id: string;
  gatewayId: string;
  gatewayCode?: string;
  deviceName?: string;
  sender: string;
  message: string;
  simSlot: number;
  receivedAt: number;
}

export interface ApiKeyItem {
  id: string;
  name: string;
  keyPrefix: string;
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

export interface SmsTemplateItem {
  id: string;
  name: string;
  category: SmsTemplateCategory;
  body: string;
  createdAt: number;
  updatedAt: number;
}

export interface BlockedNumberItem {
  id: string;
  phoneNumber: string;
  normalizedPhone: string;
  reason: string;
  createdAt: number;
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

export type ActiveTab =
  | 'overview'
  | 'gateways'
  | 'messages'
  | 'templates'
  | 'blocklist'
  | 'reports'
  | 'incoming'
  | 'api-keys'
  | 'demo'
  | 'deploy';

import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Headphones,
  KeyRound,
  Keyboard,
  RefreshCw,
  Send,
  ShieldCheck,
  ShoppingBag,
  Smartphone,
  Terminal,
  Zap,
} from 'lucide-react';
import { apiRequest, formatDateTime, GATEWAY_BASE_URL } from '../api.ts';
import type { GatewayItem, SmsStatus } from '../types.ts';
import { SmsStatusLabel } from './StatusText.tsx';

interface DemoWebsiteViewProps {
  adminToken?: string | null;
  gateways?: GatewayItem[];
  standalone?: boolean;
  onOpenStandalone?: () => void;
  onExitStandalone?: () => void;
  onUnauthorized?: () => void;
}

type StoreFlow = 'checkout' | 'otp' | 'bulk';

interface DemoProduct {
  id: string;
  category: string;
  name: string;
  spec: string;
  priceBdt: number;
  icon: 'keyboard' | 'charger' | 'audio';
}

interface TrackedMessage {
  id: string;
  recipient: string;
  status: SmsStatus;
  gatewayCode: string | null;
  partsSent: number;
  partsCount: number;
  errorMessage: string | null;
  createdAt: number;
  dispatchedAt: number | null;
  deliveredAt: number | null;
}

const DEMO_PRODUCTS: DemoProduct[] = [
  {
    id: 'kb-pbt',
    category: 'Desk Hardware',
    name: 'Keychron K2 Keycap Set',
    spec: 'PBT Cherry Profile',
    priceBdt: 1450,
    icon: 'keyboard',
  },
  {
    id: 'gan-65',
    category: 'Power Delivery',
    name: 'Baseus 65W GaN Charger',
    spec: 'USB-C PD 3.0 Dual Port',
    priceBdt: 2200,
    icon: 'charger',
  },
  {
    id: 'dac-iem',
    category: 'Studio Audio',
    name: 'Moondrop Chu II Monitor',
    spec: '10mm Dynamic Driver',
    priceBdt: 2650,
    icon: 'audio',
  },
];

function ProductIcon({ type }: { type: DemoProduct['icon'] }) {
  if (type === 'keyboard') return <Keyboard className="w-5 h-5 text-slate-700" />;
  if (type === 'charger') return <Zap className="w-5 h-5 text-slate-700" />;
  return <Headphones className="w-5 h-5 text-slate-700" />;
}

function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return 'YOUR_CLIENT_API_KEY';
  if (trimmed.length <= 16) return `${trimmed.slice(0, 6)}...`;
  return `${trimmed.slice(0, 14)}...${trimmed.slice(-4)}`;
}

export function DemoWebsiteView({
  adminToken = null,
  gateways = [],
  standalone = false,
  onOpenStandalone,
  onExitStandalone,
  onUnauthorized,
}: DemoWebsiteViewProps) {
  const [apiKey, setApiKey] = useState('');
  const [generatingKey, setGeneratingKey] = useState(false);
  const [flow, setFlow] = useState<StoreFlow>('checkout');
  const [gatewayCode, setGatewayCode] = useState('');

  // Checkout SMS state
  const [selectedProductId, setSelectedProductId] = useState<string>(DEMO_PRODUCTS[0].id);
  const [qty, setQty] = useState(1);
  const [customerName, setCustomerName] = useState('Mahmudul Hasan');
  const [checkoutPhone, setCheckoutPhone] = useState('+8801712345678');
  const [placedOrderId, setPlacedOrderId] = useState<string | null>(null);

  // OTP Login state
  const [otpPhone, setOtpPhone] = useState('+8801712345678');
  const [generatedOtp, setGeneratedOtp] = useState<string | null>(null);
  const [otpInput, setOtpInput] = useState('');
  const [otpVerified, setOtpVerified] = useState(false);
  const [otpVerifyError, setOtpVerifyError] = useState<string | null>(null);

  // Bulk SMS state
  const [bulkRecipientsText, setBulkRecipientsText] = useState('+8801712345678\n+8801812345678');
  const [bulkMessage, setBulkMessage] = useState(
    'Dhroon Store Flash Sale: 15% off GaN chargers today with code DHROON15.'
  );

  // Live gateway exchange & status tracking
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showRawPayload, setShowRawPayload] = useState(false);
  const [lastHttpLog, setLastHttpLog] = useState<{
    endpoint: string;
    requestBody: Record<string, unknown>;
    statusCode: number | null;
    responseBody: unknown;
    timestamp: number;
  } | null>(null);
  const [trackedMessages, setTrackedMessages] = useState<TrackedMessage[]>([]);
  const [pollingStatus, setPollingStatus] = useState(false);

  const selectedProduct = useMemo(
    () => DEMO_PRODUCTS.find((p) => p.id === selectedProductId) ?? DEMO_PRODUCTS[0],
    [selectedProductId]
  );
  const orderTotalBdt = selectedProduct.priceBdt * qty;

  const handleGenerateDemoKey = async () => {
    if (!adminToken) return;
    setGeneratingKey(true);
    setError(null);
    try {
      const res = await apiRequest<{ rawKey: string }>('/api/admin/api-keys', {
        method: 'POST',
        token: adminToken,
        body: {
          name: `Dhroon Demo Store (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`,
          rateLimitPerMin: 60,
        },
        onUnauthorized,
      });
      setApiKey(res.rawKey);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create demo API key.');
    } finally {
      setGeneratingKey(false);
    }
  };

  const refreshTrackedStatuses = async (idsToCheck?: string[]) => {
    const cleanKey = apiKey.trim();
    if (!cleanKey) return;
    const targets = idsToCheck ?? trackedMessages.map((m) => m.id);
    if (targets.length === 0) return;

    setPollingStatus(true);
    try {
      const results = await Promise.all(
        targets.map(async (id) => {
          const res = await fetch(`/api/v1/messages/${encodeURIComponent(id)}`, {
            headers: {
              Accept: 'application/json',
              'X-API-Key': cleanKey,
            },
          });
          if (!res.ok) return null;
          const json = (await res.json()) as {
            success: boolean;
            message?: TrackedMessage;
          };
          return json.success && json.message ? json.message : null;
        })
      );

      const validMap = new Map<string, TrackedMessage>();
      for (const item of results) {
        if (item) validMap.set(item.id, item);
      }

      if (validMap.size > 0) {
        setTrackedMessages((prev) => prev.map((m) => validMap.get(m.id) ?? m));
      }
    } catch {
      // Ignore transient network errors while polling status
    } finally {
      setPollingStatus(false);
    }
  };

  useEffect(() => {
    const activeIds = trackedMessages
      .filter((m) => m.status !== 'DELIVERED' && m.status !== 'FAILED')
      .map((m) => m.id);
    if (activeIds.length === 0 || !apiKey.trim()) return;

    const timer = setInterval(() => {
      void refreshTrackedStatuses(activeIds);
    }, 3000);
    return () => clearInterval(timer);
  }, [trackedMessages, apiKey]);

  const sendSingleViaApi = async (payload: {
    recipient: string;
    message: string;
    priority: 1 | 2;
  }) => {
    const cleanKey = apiKey.trim();
    if (!cleanKey) {
      setError('Enter or auto-create an X-API-Key to send real SMS requests.');
      return null;
    }

    const requestBody: Record<string, unknown> = {
      recipient: payload.recipient.trim(),
      message: payload.message,
      priority: payload.priority,
    };
    if (gatewayCode.trim()) requestBody.gatewayCode = gatewayCode.trim();

    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/messages/send', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-API-Key': cleanKey,
        },
        body: JSON.stringify(requestBody),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        messageId?: string;
        status?: SmsStatus;
        message?: string;
      };

      setLastHttpLog({
        endpoint: `${GATEWAY_BASE_URL}/api/v1/messages/send`,
        requestBody,
        statusCode: res.status,
        responseBody: data,
        timestamp: Date.now(),
      });

      if (!res.ok || !data.messageId) {
        throw new Error(data.message || `Gateway returned HTTP ${res.status}`);
      }

      const newEntry: TrackedMessage = {
        id: data.messageId,
        recipient: payload.recipient.trim(),
        status: data.status ?? 'PENDING',
        gatewayCode: gatewayCode.trim() || null,
        partsSent: 0,
        partsCount: 1,
        errorMessage: null,
        createdAt: Date.now(),
        dispatchedAt: null,
        deliveredAt: null,
      };
      setTrackedMessages((prev) => [newEntry, ...prev].slice(0, 10));
      return data.messageId;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send request to gateway.');
      return null;
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const orderNum = `ORD-${Math.floor(1000 + Math.random() * 9000)}`;
    const smsBody = `Dhroon Store: Hi ${customerName.trim() || 'Customer'}, order #${orderNum} (${selectedProduct.name} x${qty}, BDT ${orderTotalBdt.toLocaleString()}) confirmed.`;
    const messageId = await sendSingleViaApi({
      recipient: checkoutPhone,
      message: smsBody,
      priority: 2,
    });
    if (messageId) {
      setPlacedOrderId(orderNum);
    }
  };

  const handleSendOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = String(Math.floor(100000 + Math.random() * 900000));
    const smsBody = `Your Dhroon Store verification code is ${code}. Valid for 5 minutes.`;
    const messageId = await sendSingleViaApi({
      recipient: otpPhone,
      message: smsBody,
      priority: 1,
    });
    if (messageId) {
      setGeneratedOtp(code);
      setOtpInput('');
      setOtpVerified(false);
      setOtpVerifyError(null);
    }
  };

  const handleVerifyOtp = (e: React.FormEvent) => {
    e.preventDefault();
    if (!generatedOtp) return;
    if (otpInput.trim() === generatedOtp) {
      setOtpVerified(true);
      setOtpVerifyError(null);
    } else {
      setOtpVerified(false);
      setOtpVerifyError('Code does not match the SMS OTP dispatched for this session.');
    }
  };

  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanKey = apiKey.trim();
    if (!cleanKey) {
      setError('Enter or auto-create an X-API-Key to send bulk SMS.');
      return;
    }

    const recipients = bulkRecipientsText
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (recipients.length === 0) {
      setError('Enter at least one recipient phone number.');
      return;
    }

    const requestBody: Record<string, unknown> = {
      recipients,
      message: bulkMessage,
      priority: 2,
    };
    if (gatewayCode.trim()) requestBody.gatewayCode = gatewayCode.trim();

    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/v1/messages/send-bulk', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'X-API-Key': cleanKey,
        },
        body: JSON.stringify(requestBody),
      });
      const data = (await res.json().catch(() => ({}))) as {
        success?: boolean;
        messageIds?: string[];
        status?: SmsStatus;
        message?: string;
      };

      setLastHttpLog({
        endpoint: `${GATEWAY_BASE_URL}/api/v1/messages/send-bulk`,
        requestBody,
        statusCode: res.status,
        responseBody: data,
        timestamp: Date.now(),
      });

      if (!res.ok || !Array.isArray(data.messageIds)) {
        throw new Error(data.message || `Gateway returned HTTP ${res.status}`);
      }

      const now = Date.now();
      const entries: TrackedMessage[] = data.messageIds.map((id, idx) => ({
        id,
        recipient: recipients[idx] ?? 'Unknown',
        status: data.status ?? 'PENDING',
        gatewayCode: gatewayCode.trim() || null,
        partsSent: 0,
        partsCount: 1,
        errorMessage: null,
        createdAt: now,
        dispatchedAt: null,
        deliveredAt: null,
      }));
      setTrackedMessages((prev) => [...entries, ...prev].slice(0, 10));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk SMS request failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className={standalone ? 'min-h-screen bg-slate-50 text-slate-900' : 'space-y-6'}>
      {standalone && (
        <header className="bg-white border-b border-slate-200 px-6 lg:px-10 h-16 flex items-center justify-between gap-8">
          <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            Dhroon Commerce
          </span>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <button
              type="button"
              onClick={() => setFlow('checkout')}
              className={`hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 ${
                flow === 'checkout' ? 'text-slate-900 underline underline-offset-4' : ''
              }`}
            >
              Checkout
            </button>
            <button
              type="button"
              onClick={() => setFlow('otp')}
              className={`hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 ${
                flow === 'otp' ? 'text-slate-900 underline underline-offset-4' : ''
              }`}
            >
              OTP Login
            </button>
            <button
              type="button"
              onClick={() => setFlow('bulk')}
              className={`hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 ${
                flow === 'bulk' ? 'text-slate-900 underline underline-offset-4' : ''
              }`}
            >
              Bulk Campaign
            </button>
          </nav>
          <a
            href="/"
            onClick={(e) => {
              if (onExitStandalone) {
                e.preventDefault();
                onExitStandalone();
              }
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Console</span>
          </a>
        </header>
      )}

      <div className={standalone ? 'max-w-[1440px] mx-auto p-6 lg:p-10 space-y-6' : 'space-y-6'}>
        {!standalone && (
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Dhroon Commerce — Demo Store</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live client website wired to <span className="font-mono text-slate-700">{GATEWAY_BASE_URL}</span>.
              </p>
            </div>
            <a
              href="/demo"
              onClick={(e) => {
                if (onOpenStandalone) {
                  e.preventDefault();
                  onOpenStandalone();
                }
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <ExternalLink className="w-3.5 h-3.5 text-slate-500" />
              <span>Open Standalone /demo</span>
            </a>
          </div>
        )}

        {/* Compact API Connection Bar */}
        <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-end">
            <div className="lg:col-span-8">
              <label htmlFor="demo-api-key" className="block text-xs font-medium text-slate-700 mb-1.5">
                Client X-API-Key
              </label>
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <KeyRound className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="demo-api-key"
                    type="password"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder="Paste sms_live_... key"
                    className="w-full pl-8 pr-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                {adminToken && (
                  <button
                    type="button"
                    disabled={generatingKey}
                    onClick={() => void handleGenerateDemoKey()}
                    className="px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    {generatingKey ? 'Creating...' : 'Auto-Create Key'}
                  </button>
                )}
              </div>
            </div>

            <div className="lg:col-span-4">
              <label htmlFor="demo-gateway-code" className="block text-xs font-medium text-slate-700 mb-1.5">
                Target Gateway
              </label>
              {gateways.length > 0 ? (
                <select
                  id="demo-gateway-code"
                  value={gatewayCode}
                  onChange={(e) => setGatewayCode(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                >
                  <option value="">Auto Load-Balance</option>
                  {gateways.map((gw) => (
                    <option key={gw.id} value={gw.gatewayCode}>
                      {gw.deviceName || gw.gatewayCode} ({gw.gatewayCode} · {gw.status})
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id="demo-gateway-code"
                  type="text"
                  value={gatewayCode}
                  onChange={(e) => setGatewayCode(e.target.value)}
                  placeholder="Auto-balance or GW-XXXXXX"
                  className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              )}
            </div>
          </div>
        </section>

        {error && (
          <div role="alert" className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left: Client Storefront */}
          <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <ShoppingBag className="w-4 h-4 text-blue-700" />
                <h3 className="text-sm font-semibold text-slate-900">Dhroon Commerce</h3>
              </div>

              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setFlow('checkout')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    flow === 'checkout'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Order SMS
                </button>
                <button
                  type="button"
                  onClick={() => setFlow('otp')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    flow === 'otp'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  OTP Login
                </button>
                <button
                  type="button"
                  onClick={() => setFlow('bulk')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    flow === 'bulk'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Bulk SMS
                </button>
              </div>
            </div>

            {flow === 'checkout' && (
              <form onSubmit={handleCheckoutSubmit} className="p-6 space-y-5">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {DEMO_PRODUCTS.map((product) => {
                    const active = product.id === selectedProductId;
                    return (
                      <button
                        key={product.id}
                        type="button"
                        onClick={() => setSelectedProductId(product.id)}
                        className={`text-left p-4 rounded-xl border transition-colors ${
                          active
                            ? 'border-blue-600 bg-blue-50/40'
                            : 'border-slate-200 bg-white hover:bg-slate-50'
                        }`}
                      >
                        <div className="w-8 h-8 rounded-lg bg-slate-100 flex items-center justify-center mb-2.5">
                          <ProductIcon type={product.icon} />
                        </div>
                        <div className="text-[11px] text-slate-500">{product.category}</div>
                        <div className="text-sm font-semibold text-slate-900 mt-0.5 leading-snug">
                          {product.name}
                        </div>
                        <div className="mt-2.5 text-sm font-mono font-semibold text-slate-900 tabular-nums">
                          BDT {product.priceBdt.toLocaleString()}
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="border-t border-slate-100 pt-5 grid grid-cols-1 sm:grid-cols-12 gap-4">
                  <div className="sm:col-span-5">
                    <label htmlFor="demo-customer-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Customer Name
                    </label>
                    <input
                      id="demo-customer-name"
                      type="text"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      required
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <label htmlFor="demo-checkout-phone" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Mobile Number
                    </label>
                    <input
                      id="demo-checkout-phone"
                      type="text"
                      value={checkoutPhone}
                      onChange={(e) => setCheckoutPhone(e.target.value)}
                      placeholder="+8801712345678"
                      className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      required
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label htmlFor="demo-qty" className="block text-xs font-medium text-slate-700 mb-1.5">
                      Qty
                    </label>
                    <input
                      id="demo-qty"
                      type="number"
                      min={1}
                      max={20}
                      value={qty}
                      onChange={(e) => setQty(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
                      className="w-full px-3 py-2 text-sm font-mono tabular-nums border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    />
                  </div>
                </div>

                {placedOrderId && (
                  <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center gap-2.5 text-xs text-emerald-900">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>
                      Order <span className="font-mono font-semibold">#{placedOrderId}</span> confirmed — SMS queued to{' '}
                      <span className="font-mono">{checkoutPhone}</span>.
                    </span>
                  </div>
                )}

                <div className="border-t border-slate-100 pt-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                  <div>
                    <div className="text-xs text-slate-500">Order Total</div>
                    <div className="text-lg font-semibold font-mono text-slate-900 tabular-nums">
                      BDT {orderTotalBdt.toLocaleString()}
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{submitting ? 'Sending Order SMS...' : 'Place Order & Send SMS'}</span>
                  </button>
                </div>
              </form>
            )}

            {flow === 'otp' && (
              <div className="p-6 space-y-5">
                <form onSubmit={handleSendOtp} className="space-y-4">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-lg bg-blue-50 flex items-center justify-center text-blue-700 shrink-0">
                      <ShieldCheck className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="text-sm font-semibold text-slate-900">Two-Factor OTP Verification</h4>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Sends a high-priority 6-digit OTP via your connected Android SIM.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-3">
                    <input
                      type="text"
                      value={otpPhone}
                      onChange={(e) => setOtpPhone(e.target.value)}
                      placeholder="+8801712345678"
                      aria-label="Phone number for OTP"
                      className="flex-1 px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                      required
                    />
                    <button
                      type="submit"
                      disabled={submitting}
                      className="inline-flex items-center justify-center gap-2 px-5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                      <Smartphone className="w-3.5 h-3.5" />
                      <span>{submitting ? 'Sending OTP...' : 'Send 6-Digit OTP'}</span>
                    </button>
                  </div>
                </form>

                {generatedOtp && (
                  <form onSubmit={handleVerifyOtp} className="border-t border-slate-100 pt-5 space-y-3">
                    <div className="flex flex-col sm:flex-row gap-3">
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        value={otpInput}
                        onChange={(e) => setOtpInput(e.target.value)}
                        placeholder="Enter 6-digit OTP"
                        aria-label="Enter 6-digit OTP"
                        className="sm:w-56 px-3.5 py-2 text-sm font-mono tracking-widest border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                        required
                      />
                      <button
                        type="submit"
                        className="px-4 py-2 text-xs font-medium text-slate-900 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
                      >
                        Verify Code
                      </button>
                    </div>

                    {otpVerified && (
                      <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-medium">
                        Phone number {otpPhone} verified successfully.
                      </div>
                    )}
                    {otpVerifyError && (
                      <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                        {otpVerifyError}
                      </div>
                    )}
                  </form>
                )}
              </div>
            )}

            {flow === 'bulk' && (
              <form onSubmit={handleBulkSubmit} className="p-6 space-y-4">
                <div>
                  <label htmlFor="demo-bulk-recipients" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Recipient Numbers (comma or newline separated)
                  </label>
                  <textarea
                    id="demo-bulk-recipients"
                    rows={3}
                    value={bulkRecipientsText}
                    onChange={(e) => setBulkRecipientsText(e.target.value)}
                    placeholder="+8801711111111&#10;+8801822222222"
                    className="w-full px-3.5 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    required
                  />
                </div>

                <div>
                  <label htmlFor="demo-bulk-msg" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Message
                  </label>
                  <textarea
                    id="demo-bulk-msg"
                    rows={3}
                    value={bulkMessage}
                    onChange={(e) => setBulkMessage(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    required
                  />
                </div>

                <div className="pt-2 flex justify-end">
                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
                  >
                    <Send className="w-3.5 h-3.5" />
                    <span>{submitting ? 'Queueing...' : 'Send Bulk SMS'}</span>
                  </button>
                </div>
              </form>
            )}
          </section>

          {/* Right: Live Delivery Status Tracker */}
          <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <Terminal className="w-4 h-4 text-slate-500" />
                <h3 className="text-sm font-semibold text-slate-900">Live Delivery Tracker</h3>
              </div>
              <button
                type="button"
                disabled={pollingStatus || trackedMessages.length === 0}
                onClick={() => void refreshTrackedStatuses()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-md"
              >
                <RefreshCw className={`w-3 h-3 ${pollingStatus ? 'animate-spin' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            {trackedMessages.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Send an Order SMS, OTP, or Bulk message to track delivery in real time.
              </div>
            ) : (
              <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto">
                {trackedMessages.map((msg) => (
                  <div key={msg.id} className="px-5 py-3.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-mono text-xs font-medium text-slate-900">{msg.recipient}</div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-400 truncate">
                        {msg.id} · {msg.gatewayCode ?? 'Auto'} · {formatDateTime(msg.createdAt)}
                      </div>
                      {msg.errorMessage && (
                        <div className="mt-0.5 text-[11px] text-red-700 font-mono">{msg.errorMessage}</div>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <SmsStatusLabel status={msg.status} />
                    </div>
                  </div>
                ))}
              </div>
            )}

            {lastHttpLog && (
              <div className="border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowRawPayload((v) => !v)}
                  className="w-full px-5 py-3 flex items-center justify-between text-xs text-slate-600 hover:bg-slate-50 transition-colors"
                >
                  <span className="font-mono">
                    HTTP {lastHttpLog.statusCode ?? 'ERR'} · {formatDateTime(lastHttpLog.timestamp)}
                  </span>
                  <span className="inline-flex items-center gap-1 font-medium text-slate-700">
                    <span>{showRawPayload ? 'Hide Payload' : 'Inspect Payload'}</span>
                    {showRawPayload ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </span>
                </button>
                {showRawPayload && (
                  <pre className="p-4 bg-slate-950 text-slate-100 text-[11px] font-mono overflow-x-auto leading-relaxed max-h-64">
                    {JSON.stringify(
                      {
                        endpoint: lastHttpLog.endpoint,
                        headers: {
                          'Content-Type': 'application/json',
                          'X-API-Key': maskApiKey(apiKey),
                        },
                        request: lastHttpLog.requestBody,
                        response: lastHttpLog.responseBody,
                      },
                      null,
                      2
                    )}
                  </pre>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

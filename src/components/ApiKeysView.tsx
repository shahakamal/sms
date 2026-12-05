import React, { useEffect, useState } from 'react';
import { Code2, Download, KeyRound, Plus, Power, Trash2, X } from 'lucide-react';
import { apiRequest, CLIENT_WEBHOOK_EXAMPLE, formatDateTime, GATEWAY_BASE_URL } from '../api.ts';
import type { ApiKeyItem } from '../types.ts';
import { CopyButton } from './StatusText.tsx';

interface ApiKeysViewProps {
  token: string;
  refreshNonce: number;
  onUnauthorized: () => void;
  onOpenDemo?: () => void;
}

type IntegrationTab = 'curl' | 'nextjs' | 'wordpress' | 'laravel' | 'python' | 'webhook';

export function ApiKeysView({ token, refreshNonce, onUnauthorized, onOpenDemo }: ApiKeysViewProps) {
  const [keys, setKeys] = useState<ApiKeyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [name, setName] = useState('');
  const [rateLimit, setRateLimit] = useState(60);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [issuedKey, setIssuedKey] = useState<{ name: string; rawKey: string } | null>(null);

  const [activeTab, setActiveTab] = useState<IntegrationTab>('curl');
  const origin = GATEWAY_BASE_URL;

  const loadKeys = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ apiKeys: ApiKeyItem[] }>('/api/admin/api-keys', {
        token,
        onUnauthorized,
      });
      setKeys(res.apiKeys);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load API keys.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadKeys();
  }, [refreshNonce]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setModalError(null);
    try {
      const res = await apiRequest<{ apiKey: ApiKeyItem; rawKey: string }>('/api/admin/api-keys', {
        method: 'POST',
        token,
        body: {
          name: name.trim(),
          rateLimitPerMin: rateLimit,
          defaultWebhookUrl: webhookUrl.trim() || undefined,
        },
        onUnauthorized,
      });
      setIssuedKey({ name: res.apiKey.name, rawKey: res.rawKey });
      setName('');
      setWebhookUrl('');
      await loadKeys();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to generate API key.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleActive = async (key: ApiKeyItem) => {
    try {
      await apiRequest(`/api/admin/api-keys/${key.id}`, {
        method: 'PATCH',
        token,
        body: { isActive: !key.isActive },
        onUnauthorized,
      });
      await loadKeys();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update API key.');
    }
  };

  const handleDelete = async (key: ApiKeyItem) => {
    try {
      await apiRequest(`/api/admin/api-keys/${key.id}`, {
        method: 'DELETE',
        token,
        onUnauthorized,
      });
      await loadKeys();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete API key.');
    }
  };

  const guides: Record<IntegrationTab, { label: string; hint: string; code: string }> = {
    curl: {
      label: 'cURL',
      hint: `Terminal test · POST ${origin}/api/v1/messages/send`,
      code: `curl -X POST "${origin}/api/v1/messages/send" \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: YOUR_CLIENT_API_KEY" \\
  -d '{
    "recipient": "+8801712345678",
    "message": "Your login OTP is 948201",
    "priority": 1
  }'`,
    },
    nextjs: {
      label: 'Next.js / Node',
      hint: 'Add SMS_GATEWAY_API_KEY in .env.local · Call from backend route (never browser JS)',
      code: `// app/api/send-sms/route.ts
export async function POST(req: Request) {
  const { phone, message } = await req.json();

  const res = await fetch('${origin}/api/v1/messages/send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': process.env.SMS_GATEWAY_API_KEY!,
    },
    body: JSON.stringify({
      recipient: phone,
      message,
      priority: 1,
      webhookUrl: '${CLIENT_WEBHOOK_EXAMPLE}',
    }),
  });

  return Response.json(await res.json(), { status: res.status });
}`,
    },
    wordpress: {
      label: 'WordPress',
      hint: 'Define SMS_GATEWAY_API_KEY in wp-config.php · Hook into WooCommerce functions.php',
      code: `add_action('woocommerce_thankyou', function ($order_id) {
    $order = wc_get_order($order_id);
    if (!$order || $order->get_meta('_sms_sent')) return;

    $phone = preg_replace('/\\s+/', '', $order->get_billing_phone());
    if (!$phone) return;

    wp_remote_post('${origin}/api/v1/messages/send', [
        'timeout' => 10,
        'headers' => [
            'Content-Type' => 'application/json',
            'X-API-Key'    => SMS_GATEWAY_API_KEY,
        ],
        'body' => wp_json_encode([
            'recipient' => $phone,
            'message'   => sprintf('Order #%s confirmed (%s %s).', $order->get_order_number(), $order->get_currency(), $order->get_total()),
            'priority'  => 2,
        ]),
    ]);

    $order->update_meta_data('_sms_sent', '1');
    $order->save();
});`,
    },
    laravel: {
      label: 'Laravel',
      hint: 'Set SMS_GATEWAY_KEY in .env · Dispatch via Http::withHeaders()',
      code: `$response = Http::timeout(10)
    ->withHeaders([
        'X-API-Key' => config('services.sms_gateway.key'),
    ])
    ->post('${origin}/api/v1/messages/send', [
        'recipient'  => $phone,
        'message'    => "Your verification code is {$otp}.",
        'priority'   => 1,
        'webhookUrl' => '${CLIENT_WEBHOOK_EXAMPLE}',
    ]);`,
    },
    python: {
      label: 'Python / Django',
      hint: 'Store SMS_GATEWAY_API_KEY in env · Use requests.post() inside views or tasks',
      code: `import os, requests

res = requests.post(
    "${origin}/api/v1/messages/send",
    headers={"X-API-Key": os.environ["SMS_GATEWAY_API_KEY"]},
    json={
        "recipient": "+8801712345678",
        "message": "Your login OTP is 948201",
        "priority": 1,
    },
    timeout=10,
)
print(res.json())`,
    },
    webhook: {
      label: 'Webhook',
      hint: `Receive SENT / DELIVERED / FAILED & incoming SMS events at ${CLIENT_WEBHOOK_EXAMPLE}`,
      code: `app.post('/api/sms-webhook', express.json(), (req, res) => {
  const { event, messageId, status, sender, message } = req.body;

  if (event === 'sms.status') {
    console.log('Delivery update:', messageId, status);
  } else if (event === 'sms.incoming') {
    console.log('Incoming SMS:', sender, message);
  }

  res.status(200).json({ received: true });
});`,
    },
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Client API Keys &amp; Webhooks</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Issue backend <span className="font-mono text-slate-700">X-API-Key</span> credentials for external websites.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setIssuedKey(null);
            setError(null);
            setModalError(null);
            setShowCreateModal(true);
          }}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Generate API Key</span>
        </button>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && keys.length === 0 ? (
          <div className="p-6 space-y-3">
            {[1, 2].map((i) => (
              <div key={i} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : keys.length === 0 ? (
          <div className="p-10 text-center">
            <KeyRound className="w-8 h-8 text-slate-300 mx-auto mb-3" />
            <h3 className="text-sm font-medium text-slate-900">No client API keys created</h3>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              Generate an API key to send single or bulk SMS messages from WordPress, Laravel, Next.js, or Python backends.
            </p>
            <button
              type="button"
              onClick={() => {
                setIssuedKey(null);
                setModalError(null);
                setShowCreateModal(true);
              }}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Generate API Key</span>
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Application</th>
                  <th className="py-3 px-4">Key Prefix</th>
                  <th className="py-3 px-4">Rate Limit</th>
                  <th className="py-3 px-4">Webhook</th>
                  <th className="py-3 px-4">State</th>
                  <th className="py-3 px-4">Created</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {keys.map((k) => (
                  <tr key={k.id} className="hover:bg-slate-50/60">
                    <td className="py-3.5 px-4 font-medium text-slate-900">{k.name}</td>
                    <td className="py-3.5 px-4 font-mono text-slate-600">{k.keyPrefix}...</td>
                    <td className="py-3.5 px-4 font-mono tabular-nums text-slate-700">
                      {k.rateLimitPerMin}/min
                    </td>
                    <td className="py-3.5 px-4 font-mono text-slate-500 max-w-xs truncate">
                      {k.defaultWebhookUrl ?? '—'}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <span className={`font-medium ${k.isActive ? 'text-emerald-700' : 'text-slate-400'}`}>
                        {k.isActive ? 'Active' : 'Disabled'}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                      {formatDateTime(k.createdAt)}
                    </td>
                    <td className="py-3.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleToggleActive(k)}
                          className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md inline-flex items-center gap-1"
                        >
                          <Power className="w-3.5 h-3.5 text-slate-500" />
                          <span>{k.isActive ? 'Disable' : 'Enable'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(k)}
                          title="Revoke API key"
                          className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Unified Client Website Integration Card */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Code2 className="w-4 h-4 text-blue-700 mt-0.5 shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900">Website Integration Guide</h3>
              <p className="text-xs text-slate-500 mt-0.5">{guides[activeTab].hint}</p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
              {(Object.keys(guides) as IntegrationTab[]).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setActiveTab(tab)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    activeTab === tab
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {guides[tab].label}
                </button>
              ))}
            </div>
            <CopyButton text={guides[activeTab].code} />
            <a
              href="/SMS_GATEWAY_DEVELOPER_GUIDE.txt"
              download="SMS_GATEWAY_DEVELOPER_GUIDE.txt"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5 text-slate-500" />
              <span>.txt Guide</span>
            </a>
            {onOpenDemo && (
              <button
                type="button"
                onClick={onOpenDemo}
                className="px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors whitespace-nowrap shrink-0"
              >
                Test in Demo Store
              </button>
            )}
          </div>
        </div>

        <pre className="p-5 bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed">
          {guides[activeTab].code}
        </pre>
      </section>

      {/* Generate API Key Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                {issuedKey ? 'Client API Key Issued' : 'Generate Client API Key'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setShowCreateModal(false);
                  setIssuedKey(null);
                }}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {issuedKey ? (
              <div className="p-6 space-y-4">
                <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  Save this X-API-Key securely in your client website environment variables. Only a SHA-256 hash is stored on the gateway server.
                </div>
                <div>
                  <div className="text-xs font-medium text-slate-500 mb-1">
                    X-API-Key ({issuedKey.name})
                  </div>
                  <div className="flex items-center justify-between gap-2 p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                    <code className="text-xs font-mono text-slate-900 break-all">{issuedKey.rawKey}</code>
                    <CopyButton text={issuedKey.rawKey} />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setShowCreateModal(false);
                      setIssuedKey(null);
                    }}
                    className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreate} className="p-6 space-y-4">
                <div>
                  <label htmlFor="key-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Client Website / Service Name
                  </label>
                  <input
                    id="key-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Ecommerce Storefront"
                    className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="key-rate" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Rate Limit (requests / minute)
                  </label>
                  <input
                    id="key-rate"
                    type="number"
                    min={1}
                    max={1000}
                    value={rateLimit}
                    onChange={(e) => setRateLimit(Number(e.target.value))}
                    className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                <div>
                  <label htmlFor="key-webhook" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Default Delivery Webhook URL (optional)
                  </label>
                  <input
                    id="key-webhook"
                    type="url"
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder={CLIENT_WEBHOOK_EXAMPLE}
                    className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  />
                </div>
                {modalError && (
                  <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {modalError}
                  </div>
                )}

                <div className="pt-2 flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setModalError(null);
                      setShowCreateModal(false);
                    }}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
                  >
                    {submitting ? 'Generating...' : 'Create API Key'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

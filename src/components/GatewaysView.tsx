import React, { useState } from 'react';
import {
  KeyRound,
  Plus,
  RefreshCw,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
  Smartphone,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, formatRelativeTime, GATEWAY_BASE_URL } from '../api.ts';
import type { GatewayItem } from '../types.ts';
import { BatteryStatus, CopyButton, GatewayStatusLabel, SignalBars } from './StatusText.tsx';

interface GatewaysViewProps {
  token: string;
  gateways: GatewayItem[];
  loading: boolean;
  onRefresh: () => void;
  onUnauthorized: () => void;
  showAddModal: boolean;
  setShowAddModal: (open: boolean) => void;
}

export function GatewaysView({
  token,
  gateways,
  loading,
  onRefresh,
  onUnauthorized,
  showAddModal,
  setShowAddModal,
}: GatewaysViewProps) {
  const [deviceName, setDeviceName] = useState('');
  const [autoApprove, setAutoApprove] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [issuedCreds, setIssuedCreds] = useState<{
    gatewayCode: string;
    token: string;
    deviceName: string;
  } | null>(null);

  // Optional live Android API test drawer for verifying device handshake
  const [testGateway, setTestGateway] = useState<GatewayItem | null>(null);
  const [testToken, setTestToken] = useState('');
  const [testBatteryLevel, setTestBatteryLevel] = useState(85);
  const [testIsCharging, setTestIsCharging] = useState(true);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  // Daily Quota & SIM Failover configuration modal
  const [configGateway, setConfigGateway] = useState<GatewayItem | null>(null);
  const [configDailyLimit, setConfigDailyLimit] = useState('');
  const [configSimFailover, setConfigSimFailover] = useState(false);
  const [configSaving, setConfigSaving] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);

  const serverUrl = GATEWAY_BASE_URL;

  const handleCreateGateway = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setModalError(null);
    try {
      const res = await apiRequest<{ gateway: GatewayItem; token: string }>('/api/admin/gateways', {
        method: 'POST',
        token,
        body: {
          deviceName: deviceName.trim() || 'Office Gateway Phone',
          approved: autoApprove,
        },
        onUnauthorized,
      });
      setIssuedCreds({
        gatewayCode: res.gateway.gatewayCode,
        token: res.token,
        deviceName: res.gateway.deviceName,
      });
      setDeviceName('');
      onRefresh();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to create gateway.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleApprove = async (gw: GatewayItem) => {
    try {
      await apiRequest(`/api/admin/gateways/${gw.id}`, {
        method: 'PATCH',
        token,
        body: { approved: !gw.approved },
        onUnauthorized,
      });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update gateway.');
    }
  };

  const handleRotateToken = async (gw: GatewayItem) => {
    try {
      const res = await apiRequest<{ gateway: GatewayItem; token: string }>(
        `/api/admin/gateways/${gw.id}/rotate-token`,
        {
          method: 'POST',
          token,
          onUnauthorized,
        }
      );
      setIssuedCreds({
        gatewayCode: res.gateway.gatewayCode,
        token: res.token,
        deviceName: res.gateway.deviceName,
      });
      setShowAddModal(true);
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rotate device token.');
    }
  };

  const handleDeleteGateway = async (gw: GatewayItem) => {
    try {
      await apiRequest(`/api/admin/gateways/${gw.id}`, {
        method: 'DELETE',
        token,
        onUnauthorized,
      });
      onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete gateway.');
    }
  };

  const openQuotaConfig = (gw: GatewayItem) => {
    setConfigGateway(gw);
    setConfigDailyLimit(gw.dailyLimit !== null ? String(gw.dailyLimit) : '');
    setConfigSimFailover(Boolean(gw.simFailover));
    setConfigError(null);
  };

  const handleSaveQuotaConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configGateway) return;
    setConfigError(null);
    const trimmed = configDailyLimit.trim();
    let parsedLimit: number | null = null;
    if (trimmed !== '') {
      const n = Number(trimmed);
      if (!Number.isFinite(n) || n < 1 || n > 100000) {
        setConfigError('Daily SMS limit must be between 1 and 100,000, or leave empty for unlimited.');
        return;
      }
      parsedLimit = Math.round(n);
    }

    setConfigSaving(true);
    try {
      await apiRequest(`/api/admin/gateways/${configGateway.id}`, {
        method: 'PATCH',
        token,
        body: {
          dailyLimit: parsedLimit,
          simFailover: configSimFailover,
        },
        onUnauthorized,
      });
      setConfigGateway(null);
      onRefresh();
    } catch (err) {
      setConfigError(err instanceof Error ? err.message : 'Failed to update gateway quota settings.');
    } finally {
      setConfigSaving(false);
    }
  };

  const runHandshakeAction = async (action: 'register' | 'heartbeat' | 'poll' | 'incoming') => {
    if (!testGateway || !testToken.trim()) {
      setTestResult('Enter the device Bearer token to invoke the Android API endpoint.');
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const headers: Record<string, string> = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${testToken.trim()}`,
        'X-Gateway-Code': testGateway.gatewayCode,
      };
      let url = '/api/v1/gateway/heartbeat';
      let method = 'POST';
      let body: unknown = undefined;

      if (action === 'register') {
        url = '/api/v1/gateway/register';
        body = {
          gatewayCode: testGateway.gatewayCode,
          deviceName: testGateway.deviceName || 'Samsung Galaxy A15',
          model: 'samsung SM-A155F',
          osVersion: 'Android 14 (API 34)',
          simCount: 2,
          simSlots: [
            { slotIndex: 0, carrierName: 'SIM 1 Carrier', phoneNumber: '+8801700000001', signalBars: 4 },
            { slotIndex: 1, carrierName: 'SIM 2 Carrier', phoneNumber: '+8801900000002', signalBars: 3 },
          ],
        };
      } else if (action === 'heartbeat') {
        url = '/api/v1/gateway/heartbeat';
        body = {
          batteryLevel: Math.max(0, Math.min(100, Math.round(testBatteryLevel))),
          isCharging: testIsCharging,
          signalStrength: 4,
          networkType: 'Wi-Fi',
          simSlots:
            testGateway.simSlots.length > 0
              ? testGateway.simSlots
              : [{ slotIndex: 0, carrierName: 'SIM 1 Carrier', phoneNumber: '+8801700000001', signalBars: 4 }],
          pendingCount: 0,
          uptimeSeconds: 3600,
        };
      } else if (action === 'poll') {
        url = '/api/v1/gateway/queue/pending';
        method = 'GET';
      } else if (action === 'incoming') {
        url = '/api/v1/gateway/sms/incoming';
        body = {
          sender: '+8801712345678',
          message: 'YES CONFIRM',
          timestamp: Date.now(),
          simSlot: 0,
        };
      }

      const res = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const json = await res.json();
      setTestResult(`HTTP ${res.status}\n${JSON.stringify(json, null, 2)}`);
      onRefresh();
    } catch (err) {
      setTestResult(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Paired Android Gateways</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Devices automatically transition to Offline if no heartbeat arrives within 90 seconds.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setIssuedCreds(null);
            setError(null);
            setModalError(null);
            setShowAddModal(true);
          }}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Add New Gateway</span>
        </button>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && gateways.length === 0 ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : gateways.length === 0 ? (
          <div className="p-12 text-center">
            <Smartphone className="w-9 h-9 text-slate-300 mx-auto mb-3" />
            <h3 className="text-sm font-medium text-slate-900">No gateway devices configured</h3>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              Create your first gateway entry to generate a Gateway Code and Bearer token for the Android SIM SMS Gateway app.
            </p>
            <button
              type="button"
              onClick={() => {
                setIssuedCreds(null);
                setShowAddModal(true);
              }}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add New Gateway</span>
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Device / Code</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Battery &amp; Charging</th>
                  <th className="py-3 px-4">Network &amp; SIM Slots</th>
                  <th className="py-3 px-4">Daily Quota</th>
                  <th className="py-3 px-4">Last Heartbeat</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {gateways.map((gw) => {
                  const sentToday = gw.sentToday ?? 0;
                  const limitReached = gw.dailyLimit !== null && sentToday >= gw.dailyLimit;
                  return (
                    <tr key={gw.id} className="hover:bg-slate-50/60">
                      <td className="py-3.5 px-4">
                        <div className="font-medium text-sm text-slate-900">
                          {gw.deviceName || 'Unnamed Device'}
                        </div>
                        <div className="mt-0.5 font-mono text-slate-500">
                          {gw.gatewayCode}
                          {gw.model ? ` · ${gw.model}` : ''}
                          {gw.osVersion ? ` · ${gw.osVersion}` : ''}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <GatewayStatusLabel status={gw.status} />
                        <div className="mt-1 text-[11px] text-slate-400">
                          {gw.approved ? 'Approved' : 'Blocked / Unapproved'}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <BatteryStatus
                          batteryLevel={gw.batteryLevel}
                          isCharging={gw.isCharging}
                          chargingStatus={gw.chargingStatus}
                        />
                      </td>
                      <td className="py-3.5 px-4">
                        {gw.networkType && (
                          <div className="text-[11px] text-slate-500 mb-1">
                            Network: <span className="font-medium text-slate-700">{gw.networkType}</span>
                          </div>
                        )}
                        {gw.simSlots.length === 0 ? (
                          <span className="text-slate-400">Awaiting registration</span>
                        ) : (
                          <div className="space-y-1">
                            {gw.simSlots.map((slot) => (
                              <div key={slot.slotIndex} className="flex items-center gap-2">
                                <SignalBars bars={slot.signalBars} />
                                <span className="font-medium text-slate-800">
                                  SIM {slot.slotIndex + 1}: {slot.carrierName}
                                </span>
                                {slot.phoneNumber && (
                                  <span className="font-mono text-slate-500">{slot.phoneNumber}</span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <div className={`font-mono tabular-nums font-medium ${limitReached ? 'text-amber-700' : 'text-slate-800'}`}>
                          {sentToday} / {gw.dailyLimit !== null ? gw.dailyLimit : 'Unlimited'}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {limitReached ? 'Cap reached · Auto-failover' : gw.simFailover ? 'Auto-SIM rotate on' : 'Single/Manual SIM'}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatRelativeTime(gw.lastHeartbeatAt)}
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openQuotaConfig(gw)}
                            title="Configure Daily Limit & SIM Failover"
                            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md inline-flex items-center gap-1"
                          >
                            <SlidersHorizontal className="w-3.5 h-3.5 text-slate-500" />
                            <span>Quota / SIM</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setTestGateway(gw);
                              setTestResult(null);
                            }}
                            title="Test Android API Endpoints"
                            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md inline-flex items-center gap-1"
                          >
                            <Terminal className="w-3.5 h-3.5 text-slate-500" />
                            <span>Test API</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleToggleApprove(gw)}
                            title={gw.approved ? 'Block Gateway' : 'Approve Gateway'}
                            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md inline-flex items-center gap-1"
                          >
                            {gw.approved ? (
                              <>
                                <ShieldOff className="w-3.5 h-3.5 text-amber-700" />
                                <span>Block</span>
                              </>
                            ) : (
                              <>
                                <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
                                <span>Approve</span>
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRotateToken(gw)}
                            title="Revoke & Rotate Bearer Token"
                            className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md inline-flex items-center gap-1"
                          >
                            <RefreshCw className="w-3.5 h-3.5 text-slate-500" />
                            <span>Rotate Token</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteGateway(gw)}
                            title="Delete Gateway"
                            className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add Gateway / Issued Credentials Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                {issuedCreds ? 'Gateway Pairing Credentials' : 'Add New Android Gateway'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowAddModal(false);
                  setIssuedCreds(null);
                }}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {issuedCreds ? (
              <div className="p-6 space-y-4">
                <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  Copy this Bearer token now. For security, only its SHA-256 hash is stored on the server and it cannot be viewed again unless rotated.
                </div>

                <div className="space-y-3">
                  <div>
                    <div className="text-xs font-medium text-slate-500 mb-1">Server URL</div>
                    <div className="flex items-center justify-between gap-2 p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                      <code className="text-xs font-mono text-slate-900 truncate">{serverUrl}</code>
                      <CopyButton text={serverUrl} />
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-medium text-slate-500 mb-1">Gateway Code</div>
                    <div className="flex items-center justify-between gap-2 p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                      <code className="text-xs font-mono font-semibold text-slate-900">
                        {issuedCreds.gatewayCode}
                      </code>
                      <CopyButton text={issuedCreds.gatewayCode} />
                    </div>
                  </div>
                  <div>
                    <div className="text-xs font-medium text-slate-500 mb-1">Device Authentication Token</div>
                    <div className="flex items-center justify-between gap-2 p-2.5 bg-slate-50 border border-slate-200 rounded-lg">
                      <code className="text-xs font-mono text-slate-900 break-all">{issuedCreds.token}</code>
                      <CopyButton text={issuedCreds.token} />
                    </div>
                  </div>
                </div>

                <div className="pt-2 flex justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddModal(false);
                      setIssuedCreds(null);
                    }}
                    className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
                  >
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleCreateGateway} className="p-6 space-y-4">
                <div>
                  <label htmlFor="gateway-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Device Label
                  </label>
                  <input
                    id="gateway-name"
                    type="text"
                    value={deviceName}
                    onChange={(e) => setDeviceName(e.target.value)}
                    placeholder="e.g. Office Gateway Phone 1"
                    className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    required
                  />
                </div>

                <label className="flex items-start gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoApprove}
                    onChange={(e) => setAutoApprove(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  <span className="text-xs text-slate-600 leading-relaxed">
                    Approve device immediately on pairing (uncheck to hold in Pending Approval until manually enabled).
                  </span>
                </label>

                {modalError && (
                  <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                    {modalError}
                  </div>
                )}

                <div className="pt-2 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
                  >
                    {submitting ? 'Generating...' : 'Generate Gateway Credentials'}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Android API Handshake Test Modal */}
      {testGateway && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-slate-500" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Test Android Gateway Contract · {testGateway.gatewayCode}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setTestGateway(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label htmlFor="test-bearer-token" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Device Bearer Token
                </label>
                <input
                  id="test-bearer-token"
                  type="password"
                  value={testToken}
                  onChange={(e) => setTestToken(e.target.value)}
                  placeholder="Paste gw_... token for this gateway"
                  className="w-full px-3.5 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>

              <div className="grid grid-cols-2 gap-3 p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <div>
                  <label htmlFor="test-battery" className="block text-[11px] font-medium text-slate-600 mb-1">
                    Heartbeat Battery (%)
                  </label>
                  <input
                    id="test-battery"
                    type="number"
                    min={0}
                    max={100}
                    value={testBatteryLevel}
                    onChange={(e) => setTestBatteryLevel(Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-4">
                  <input
                    type="checkbox"
                    checked={testIsCharging}
                    onChange={(e) => setTestIsCharging(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                  <span>Device is charging</span>
                </label>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => runHandshakeAction('register')}
                  className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md"
                >
                  POST /register
                </button>
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => runHandshakeAction('heartbeat')}
                  className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md"
                >
                  POST /heartbeat
                </button>
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => runHandshakeAction('poll')}
                  className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md"
                >
                  GET /queue/pending
                </button>
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => runHandshakeAction('incoming')}
                  className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-md"
                >
                  POST /sms/incoming
                </button>
              </div>

              {testResult && (
                <pre className="p-3.5 bg-slate-950 text-slate-100 text-xs font-mono rounded-lg overflow-x-auto max-h-56">
                  {testResult}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Daily Quota & Auto-SIM Failover Modal */}
      {configGateway && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-slate-500" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Daily Quota &amp; SIM Settings · {configGateway.gatewayCode}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConfigGateway(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveQuotaConfig} className="p-6 space-y-4">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
                Sent today on <strong>{configGateway.deviceName || configGateway.gatewayCode}</strong>:{' '}
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {configGateway.sentToday ?? 0}
                </span>{' '}
                SMS
              </div>

              <div>
                <label htmlFor="gw-daily-limit" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Daily SMS Limit (leave blank for Unlimited)
                </label>
                <input
                  id="gw-daily-limit"
                  type="number"
                  min={1}
                  max={100000}
                  value={configDailyLimit}
                  onChange={(e) => setConfigDailyLimit(e.target.value)}
                  placeholder="Unlimited (e.g. 200)"
                  className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
                <p className="mt-1 text-[11px] text-slate-500 leading-relaxed">
                  Once this phone reaches its daily cap, queued Auto Load-Balance messages will automatically route to your other online Android phones.
                </p>
              </div>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={configSimFailover}
                  onChange={(e) => setConfigSimFailover(e.target.checked)}
                  className="mt-0.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  <strong>Auto-alternate SIM 1 &amp; SIM 2</strong> when SMS SIM Slot is set to Auto on dual-SIM phones to distribute carrier load evenly.
                </span>
              </label>

              {configError && (
                <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                  {configError}
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfigGateway(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={configSaving}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
                >
                  {configSaving ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

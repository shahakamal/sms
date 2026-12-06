import React from 'react';
import {
  ArrowRight,
  KeyRound,
  MessageSquare,
  Plus,
  Send,
  Smartphone,
} from 'lucide-react';
import { formatDateTime, formatRelativeTime } from '../api.ts';
import type { ActiveTab, GatewayItem, OverviewStats, SmsMessageItem } from '../types.ts';
import { BatteryStatus, GatewayStatusLabel, SignalBars, SmsStatusLabel } from './StatusText.tsx';

interface OverviewViewProps {
  stats: OverviewStats | null;
  gateways: GatewayItem[];
  recentMessages: SmsMessageItem[];
  loading: boolean;
  onNavigate: (tab: ActiveTab) => void;
  onOpenAddGateway: () => void;
  onOpenSendTestSms: () => void;
}

export function OverviewView({
  stats,
  gateways,
  recentMessages,
  loading,
  onNavigate,
  onOpenAddGateway,
  onOpenSendTestSms,
}: OverviewViewProps) {
  if (loading && !stats) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-64 bg-white border border-slate-200 rounded-xl animate-pulse" />
      </div>
    );
  }

  const s = stats ?? {
    totalGateways: 0,
    onlineGateways: 0,
    offlineGateways: 0,
    pendingApprovalGateways: 0,
    pendingSms: 0,
    dispatchedSms: 0,
    sentSms: 0,
    deliveredSms: 0,
    failedSms: 0,
    incomingSmsCount: 0,
    activeApiKeys: 0,
  };

  return (
    <div className="space-y-6">
      {/* 4-Column KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Connected Gateways</span>
            <Smartphone className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {s.onlineGateways}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              / {s.totalGateways} total
            </span>
          </div>
          <div className="mt-1.5 text-xs text-slate-500">
            {s.offlineGateways} offline · {s.pendingApprovalGateways} pending
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Outgoing Queue</span>
            <Send className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {s.pendingSms + s.dispatchedSms}
            </span>
            <span className="text-xs text-slate-500">queued</span>
          </div>
          <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {s.pendingSms} pending · {s.dispatchedSms} in transit
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Delivery Outcomes</span>
            <MessageSquare className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {s.deliveredSms + s.sentSms}
            </span>
            <span className="text-xs text-slate-500">sent &amp; delivered</span>
          </div>
          <div className="mt-1.5 text-xs text-slate-500 tabular-nums">
            {s.failedSms} failed · {s.incomingSmsCount} incoming
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Active Client Keys</span>
            <KeyRound className="w-4 h-4 text-slate-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
              {s.activeApiKeys}
            </span>
            <span className="text-xs text-slate-500">active keys</span>
          </div>
          <div className="mt-1.5">
            <button
              type="button"
              onClick={() => onNavigate('api-keys')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 inline-flex items-center gap-1"
            >
              <span>Manage API keys</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Split: Active Gateways & Recent Queue */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Android Gateways</h2>
              <p className="text-xs text-slate-500 mt-0.5">Live heartbeat and SIM slot telemetry</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('gateways')}
              className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
            >
              View all
            </button>
          </div>

          {gateways.length === 0 ? (
            <div className="p-8 text-center">
              <Smartphone className="w-8 h-8 text-slate-300 mx-auto mb-3" />
              <p className="text-sm font-medium text-slate-900">No gateway phones paired yet</p>
              <p className="text-xs text-slate-500 mt-1 max-w-xs mx-auto">
                Generate a Gateway Code and Bearer token to pair your Android SIM SMS Gateway app.
              </p>
              <button
                type="button"
                onClick={onOpenAddGateway}
                className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add New Gateway</span>
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {gateways.slice(0, 6).map((gw) => (
                <div key={gw.id} className="px-5 py-3.5 flex items-center justify-between gap-4 hover:bg-slate-50/70">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2.5">
                      <span className="text-sm font-medium text-slate-900 truncate">
                        {gw.deviceName || gw.gatewayCode}
                      </span>
                      <span className="text-xs font-mono text-slate-500">{gw.gatewayCode}</span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-xs text-slate-500 flex-wrap">
                      <GatewayStatusLabel status={gw.status} />
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">Heartbeat {formatRelativeTime(gw.lastHeartbeatAt)}</span>
                      {gw.simSlots.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{gw.simSlots.map((slot) => slot.carrierName).join(' / ')}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {gw.batteryLevel !== null && (
                      <BatteryStatus
                        batteryLevel={gw.batteryLevel}
                        isCharging={gw.isCharging}
                        chargingStatus={gw.chargingStatus}
                        compact
                      />
                    )}
                    {gw.signalStrength !== null && <SignalBars bars={gw.signalStrength} />}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">Recent SMS Queue</h2>
              <p className="text-xs text-slate-500 mt-0.5">Latest outbound messages</p>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={onOpenSendTestSms}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Send className="w-3 h-3" />
                <span>Send Test SMS</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('messages')}
                className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0"
              >
                Open queue
              </button>
            </div>
          </div>

          {recentMessages.length === 0 ? (
            <div className="p-8 text-center">
              <MessageSquare className="w-8 h-8 text-slate-300 mx-auto mb-3" />
              <p className="text-sm font-medium text-slate-900">SMS queue is empty</p>
              <p className="text-xs text-slate-500 mt-1 max-w-sm mx-auto">
                Messages submitted via client API keys or the Send Test SMS action appear here in real time.
              </p>
              <button
                type="button"
                onClick={onOpenSendTestSms}
                className="mt-4 inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Send Test SMS</span>
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/50">
                    <th className="py-2.5 px-4">Recipient</th>
                    <th className="py-2.5 px-4">Message</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4 text-right">Created</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {recentMessages.map((msg) => (
                    <tr key={msg.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono text-xs text-slate-900 whitespace-nowrap">
                        {msg.recipient}
                        <div className="text-[11px] text-slate-400">
                          {msg.gatewayCode ?? 'Auto-route'} · {msg.simSlot === null ? 'Auto SIM' : `SIM ${msg.simSlot + 1}`}
                        </div>
                      </td>
                      <td className="py-2.5 px-4 text-xs text-slate-700 max-w-xs truncate">
                        {msg.message}
                      </td>
                      <td className="py-2.5 px-4 whitespace-nowrap">
                        <SmsStatusLabel status={msg.status} />
                        {(msg.errorMessage || msg.carrierErrorCode !== null) && (
                          <div className="mt-0.5 font-mono text-[11px] text-red-700 max-w-[180px] truncate" title={msg.errorMessage ?? ''}>
                            {msg.carrierErrorCode !== null ? `Code ${msg.carrierErrorCode}: ` : ''}
                            {msg.errorMessage ?? 'Carrier error'}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                        {formatDateTime(msg.createdAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

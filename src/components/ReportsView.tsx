import React, { useEffect, useState } from 'react';
import { BarChart3, Download } from 'lucide-react';
import { apiRequest } from '../api.ts';
import type { AnalyticsReport } from '../types.ts';
import { GatewayStatusLabel } from './StatusText.tsx';

interface ReportsViewProps {
  token: string;
  refreshNonce: number;
  onUnauthorized: () => void;
}

const PERIOD_OPTIONS = [
  { days: 7, label: 'Last 7 Days' },
  { days: 14, label: 'Last 14 Days' },
  { days: 30, label: 'Last 30 Days' },
];

export function ReportsView({ token, refreshNonce, onUnauthorized }: ReportsViewProps) {
  const [days, setDays] = useState<number>(7);
  const [report, setReport] = useState<AnalyticsReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const loadReport = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ report: AnalyticsReport }>(`/api/admin/analytics?days=${days}`, {
        token,
        onUnauthorized,
      });
      setReport(res.report);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load analytics report.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadReport();
  }, [days, refreshNonce]);

  const handleExportCsv = async () => {
    setExporting(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/messages/export', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (!res.ok) {
        throw new Error('Failed to export SMS logs CSV.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sms-logs-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export CSV.');
    } finally {
      setExporting(false);
    }
  };

  const totalCount = report?.totals.total ?? 0;
  const successCount = (report?.totals.delivered ?? 0) + (report?.totals.sent ?? 0);
  const failedCount = report?.totals.failed ?? 0;
  const pendingCount = report?.totals.pending ?? 0;
  const completedCount = successCount + failedCount;
  const deliveryRate = completedCount > 0 ? Math.round((successCount / completedCount) * 100) : 0;

  const maxDailyTotal = report
    ? Math.max(1, ...report.daily.map((d) => d.total))
    : 1;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">SMS Reports &amp; Daily Analytics</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Track daily SMS volume, delivery success rate, and per-phone SIM quota consumption.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            {PERIOD_OPTIONS.map((opt) => (
              <button
                key={opt.days}
                type="button"
                onClick={() => setDays(opt.days)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  days === opt.days
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={exporting}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{exporting ? 'Exporting...' : 'Export All CSV'}</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      {/* KPI Summary */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Total SMS ({days}d)</div>
          <div className="mt-2 text-2xl font-bold tracking-tight text-slate-900 font-mono tabular-nums">
            {loading && !report ? '—' : totalCount}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Sent &amp; Delivered</div>
          <div className="mt-2 text-2xl font-bold tracking-tight text-emerald-700 font-mono tabular-nums">
            {loading && !report ? '—' : successCount}
          </div>
          <div className="mt-1 text-[11px] text-slate-500 tabular-nums">
            Delivery rate: {completedCount > 0 ? `${deliveryRate}%` : '—'}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">Failed</div>
          <div className="mt-2 text-2xl font-bold tracking-tight text-red-700 font-mono tabular-nums">
            {loading && !report ? '—' : failedCount}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="text-xs font-medium text-slate-500">In Queue / Scheduled</div>
          <div className="mt-2 text-2xl font-bold tracking-tight text-amber-700 font-mono tabular-nums">
            {loading && !report ? '—' : pendingCount}
          </div>
        </div>
      </div>

      {/* Daily Volume Breakdown */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-slate-500" />
            <h3 className="text-sm font-semibold text-slate-900">Daily Volume Breakdown</h3>
          </div>
          <span className="text-xs text-slate-500">Most recent first</span>
        </div>

        {loading && !report ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-9 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : !report || report.daily.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">No daily data available yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4 w-1/3">Volume Distribution</th>
                  <th className="py-3 px-4 text-right">Total</th>
                  <th className="py-3 px-4 text-right">Delivered</th>
                  <th className="py-3 px-4 text-right">Sent</th>
                  <th className="py-3 px-4 text-right">Pending</th>
                  <th className="py-3 px-4 text-right">Failed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {[...report.daily].reverse().map((day) => {
                  const ok = day.delivered + day.sent;
                  const okPct = Math.round((ok / maxDailyTotal) * 100);
                  const pendPct = Math.round((day.pending / maxDailyTotal) * 100);
                  const failPct = Math.round((day.failed / maxDailyTotal) * 100);
                  return (
                    <tr key={day.date} className="hover:bg-slate-50/60">
                      <td className="py-3 px-4 font-mono tabular-nums text-slate-800 whitespace-nowrap">
                        {day.date}
                      </td>
                      <td className="py-3 px-4">
                        <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden flex">
                          {ok > 0 && (
                            <div
                              className="h-full bg-emerald-600"
                              style={{ width: `${Math.max(2, okPct)}%` }}
                              title={`Delivered/Sent: ${ok}`}
                            />
                          )}
                          {day.pending > 0 && (
                            <div
                              className="h-full bg-amber-500"
                              style={{ width: `${Math.max(2, pendPct)}%` }}
                              title={`Pending: ${day.pending}`}
                            />
                          )}
                          {day.failed > 0 && (
                            <div
                              className="h-full bg-red-600"
                              style={{ width: `${Math.max(2, failPct)}%` }}
                              title={`Failed: ${day.failed}`}
                            />
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900">
                        {day.total}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                        {day.delivered}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                        {day.sent}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-700">
                        {day.pending}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-red-700">
                        {day.failed}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Per-Gateway Usage & Quota Table */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">Gateway Usage &amp; Daily Quotas</h3>
        </div>
        {!report || report.gateways.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">No paired gateways registered yet.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Gateway</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Today Quota</th>
                  <th className="py-3 px-4">SIM Rotation</th>
                  <th className="py-3 px-4 text-right">Period Total</th>
                  <th className="py-3 px-4 text-right">Delivered / Sent</th>
                  <th className="py-3 px-4 text-right">Failed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {report.gateways.map((gw) => (
                  <tr key={gw.id} className="hover:bg-slate-50/60">
                    <td className="py-3 px-4">
                      <div className="font-medium text-slate-900">{gw.deviceName || 'Unnamed Device'}</div>
                      <div className="font-mono text-[11px] text-slate-500">{gw.gatewayCode}</div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <GatewayStatusLabel status={gw.status} />
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums text-slate-800 whitespace-nowrap">
                      {gw.sentToday} / {gw.dailyLimit !== null ? gw.dailyLimit : 'Unlimited'}
                    </td>
                    <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                      {gw.simFailover ? 'Auto SIM 1/2' : 'Manual / Default'}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums font-medium text-slate-900">
                      {gw.totalMessages}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                      {gw.deliveredCount}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-red-700">
                      {gw.failedCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

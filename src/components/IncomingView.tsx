import React, { useEffect, useState } from 'react';
import { Inbox, Search } from 'lucide-react';
import { apiRequest, formatDateTime } from '../api.ts';
import type { GatewayItem, IncomingSmsItem } from '../types.ts';

interface IncomingViewProps {
  token: string;
  gateways: GatewayItem[];
  refreshNonce: number;
  onUnauthorized: () => void;
}

export function IncomingView({ token, gateways, refreshNonce, onUnauthorized }: IncomingViewProps) {
  const [items, setItems] = useState<IncomingSmsItem[]>([]);
  const [gatewayFilter, setGatewayFilter] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadIncoming = async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (gatewayFilter) params.set('gatewayId', gatewayFilter);
      if (search.trim()) params.set('search', search.trim());
      const res = await apiRequest<{ items: IncomingSmsItem[] }>(
        `/api/admin/incoming?${params.toString()}`,
        { token, onUnauthorized }
      );
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load incoming SMS.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadIncoming();
  }, [gatewayFilter, refreshNonce]);

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    void loadIncoming();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Incoming SMS Inbox</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Messages physically received on paired Android SIM cards and forwarded to your webhook.
          </p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <select
          value={gatewayFilter}
          onChange={(e) => setGatewayFilter(e.target.value)}
          aria-label="Filter by gateway"
          className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 sm:w-56"
        >
          <option value="">All Gateway Devices</option>
          {gateways.map((gw) => (
            <option key={gw.id} value={gw.id}>
              {gw.deviceName || gw.gatewayCode}
            </option>
          ))}
        </select>

        <form onSubmit={handleSearch} className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search sender or content..."
              className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            />
          </div>
          <button
            type="submit"
            className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap shrink-0"
          >
            Search
          </button>
        </form>
      </div>

      {error && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && items.length === 0 ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-12 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="p-12 text-center">
            <Inbox className="w-9 h-9 text-slate-300 mx-auto mb-3" />
            <h3 className="text-sm font-medium text-slate-900">No incoming messages logged</h3>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              When any connected Android device receives an SMS on SIM 1 or SIM 2, it forwards the payload to POST /api/v1/gateway/sms/incoming and appears here.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Sender</th>
                  <th className="py-3 px-4">Message</th>
                  <th className="py-3 px-4">Receiving Device</th>
                  <th className="py-3 px-4 text-right">Received</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/60 align-top">
                    <td className="py-3 px-4 font-mono font-medium text-slate-900 whitespace-nowrap">
                      {item.sender}
                    </td>
                    <td className="py-3 px-4 text-slate-800 max-w-lg break-words leading-relaxed">
                      {item.message}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap text-slate-600">
                      <div>{item.deviceName || item.gatewayCode || 'Gateway'}</div>
                      <div className="text-[11px] font-mono text-slate-400">
                        {item.gatewayCode ?? ''} · SIM {item.simSlot + 1}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-slate-500 tabular-nums whitespace-nowrap">
                      {formatDateTime(item.receivedAt)}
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

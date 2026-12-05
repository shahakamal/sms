import React, { useEffect, useMemo, useState } from 'react';
import { Ban, Plus, Search, ShieldOff, Upload, X } from 'lucide-react';
import { apiRequest, formatDateTime } from '../api.ts';
import type { BlockedNumberItem } from '../types.ts';

interface BlockedNumbersViewProps {
  token: string;
  refreshNonce: number;
  onUnauthorized: () => void;
}

export function BlockedNumbersView({
  token,
  refreshNonce,
  onUnauthorized,
}: BlockedNumbersViewProps) {
  const [items, setItems] = useState<BlockedNumberItem[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Add blocked number modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [numbersInput, setNumbersInput] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const loadBlockedNumbers = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ blockedNumbers: BlockedNumberItem[] }>(
        '/api/admin/blocked-numbers',
        { token, onUnauthorized }
      );
      setItems(res.blockedNumbers);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load blocked numbers.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadBlockedNumbers();
  }, [refreshNonce]);

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.phoneNumber.toLowerCase().includes(q) ||
        item.normalizedPhone.toLowerCase().includes(q) ||
        item.reason.toLowerCase().includes(q)
    );
  }, [items, search]);

  const parsedCount = useMemo(
    () =>
      numbersInput
        .split(/[\r\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean).length,
    [numbersInput]
  );

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setModalError(null);
    try {
      const text = await file.text();
      const extracted = text
        .split(/[\r\n,;]+/)
        .map((c) => c.trim().replace(/^["']|["']$/g, ''))
        .filter((c) => /\d{4,}/.test(c) && c.length <= 32);
      if (extracted.length === 0) {
        setModalError('No valid phone numbers found in the uploaded file.');
        return;
      }
      setNumbersInput((prev) => {
        const prefix = prev.trim() ? `${prev.trim()}\n` : '';
        return `${prefix}${extracted.join('\n')}`;
      });
    } catch {
      setModalError('Failed to read selected file.');
    }
  };

  const handleAddBlocked = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);

    const list = numbersInput
      .split(/[\r\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (list.length === 0) {
      setModalError('Enter at least one phone number to block.');
      return;
    }
    if (list.length > 500) {
      setModalError('Maximum 500 phone numbers can be added per batch.');
      return;
    }

    setSaving(true);
    try {
      const res = await apiRequest<{
        success: boolean;
        addedCount: number;
        existingCount: number;
      }>('/api/admin/blocked-numbers', {
        method: 'POST',
        token,
        body: {
          phoneNumbers: list,
          reason: reason.trim(),
        },
        onUnauthorized,
      });

      setNumbersInput('');
      setReason('');
      setShowAddModal(false);
      setNotice(
        res.existingCount > 0
          ? `Blocked ${res.addedCount} new number(s) (${res.existingCount} already blocked).`
          : `Blocked ${res.addedCount} phone number(s). No outgoing SMS will reach them.`
      );
      await loadBlockedNumbers();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to block number(s).');
    } finally {
      setSaving(false);
    }
  };

  const handleUnblock = async (item: BlockedNumberItem) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/blocked-numbers/${encodeURIComponent(item.id)}`, {
        method: 'DELETE',
        token,
        onUnauthorized,
      });
      setNotice(`Unblocked ${item.phoneNumber}.`);
      await loadBlockedNumbers();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to unblock phone number.');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Blocked Numbers (Do Not Send)</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Any number on this list is automatically rejected by Single API, Bulk SMS, Test SMS, and Retry queues. Matches <span className="font-mono">017...</span>, <span className="font-mono">88017...</span>, and <span className="font-mono">+88017...</span> alike.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setModalError(null);
            setShowAddModal(true);
          }}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>Block Number</span>
        </button>
      </div>

      {/* Search Toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="text-xs text-slate-500 tabular-nums">
          Total blocked: <span className="font-semibold text-slate-900">{items.length}</span>
        </div>
        <div className="relative sm:w-72">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search blocked number or reason..."
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
          />
        </div>
      </div>

      {notice && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex items-center justify-between gap-3">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-emerald-700 hover:text-emerald-900 p-0.5"
            aria-label="Dismiss notice"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
          {error}
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {loading && items.length === 0 ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-11 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="p-12 text-center">
            <Ban className="w-9 h-9 text-slate-300 mx-auto mb-3" />
            <h3 className="text-sm font-medium text-slate-900">
              {items.length === 0 ? 'No blocked numbers' : 'No blocked numbers match your search'}
            </h3>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              Add opt-out, spam, or restricted customer numbers here to guarantee zero outbound SMS delivery to them.
            </p>
            {items.length === 0 && (
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setShowAddModal(true);
                }}
                className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Block a Number</span>
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">Phone Number</th>
                  <th className="py-3 px-4">Normalized Match Key</th>
                  <th className="py-3 px-4">Reason / Note</th>
                  <th className="py-3 px-4">Blocked At</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredItems.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/60">
                    <td className="py-3 px-4 font-mono font-medium text-slate-900 whitespace-nowrap">
                      {item.phoneNumber}
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-500 whitespace-nowrap">
                      {item.normalizedPhone}
                    </td>
                    <td className="py-3 px-4 text-slate-700">
                      {item.reason || <span className="text-slate-400">—</span>}
                    </td>
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                      {formatDateTime(item.createdAt)}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => handleUnblock(item)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md"
                      >
                        <ShieldOff className="w-3 h-3 text-slate-500" />
                        <span>Unblock</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Block Number Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Block Phone Number(s)</h3>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleAddBlocked} className="p-6 space-y-4">
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="block-phones" className="block text-xs font-medium text-slate-700">
                    Phone Number(s) — one per line or comma-separated
                  </label>
                  <label className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer">
                    <Upload className="w-3 h-3" />
                    <span>Import .txt / .csv</span>
                    <input
                      type="file"
                      accept=".txt,.csv,text/plain,text/csv"
                      onChange={handleImportFile}
                      className="sr-only"
                    />
                  </label>
                </div>
                <textarea
                  id="block-phones"
                  rows={4}
                  value={numbersInput}
                  onChange={(e) => setNumbersInput(e.target.value)}
                  placeholder={'+8801712345678\n01812345678'}
                  className="w-full px-3.5 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  required
                />
                <div className="mt-1 text-[11px] text-slate-400 text-right tabular-nums">
                  {parsedCount} / 500 numbers
                </div>
              </div>

              <div>
                <label htmlFor="block-reason" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Reason (Optional)
                </label>
                <input
                  id="block-reason"
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Customer opted out / Fake order"
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>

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
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-red-700 hover:bg-red-800 disabled:opacity-60 rounded-lg"
                >
                  <Ban className="w-3.5 h-3.5" />
                  <span>{saving ? 'Blocking...' : 'Add to Blocklist'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

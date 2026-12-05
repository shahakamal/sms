import React, { useEffect, useMemo, useState } from 'react';
import {
  Ban,
  CalendarClock,
  Download,
  FileSpreadsheet,
  Layers,
  MessageSquare,
  RotateCcw,
  Search,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { apiRequest, formatDateTime } from '../api.ts';
import type { GatewayItem, SmsMessageItem, SmsTemplateItem } from '../types.ts';
import { SmsStatusLabel } from './StatusText.tsx';

interface MessagesViewProps {
  token: string;
  gateways: GatewayItem[];
  refreshNonce: number;
  onUnauthorized: () => void;
  showTestModal: boolean;
  setShowTestModal: (open: boolean) => void;
  showBulkModal: boolean;
  setShowBulkModal: (open: boolean) => void;
  templateDraft: { mode: 'test' | 'bulk'; body: string; nonce: number } | null;
  onOpenTemplates: () => void;
}

const STATUS_TABS = [
  { id: 'ALL', label: 'All' },
  { id: 'PENDING', label: 'Pending' },
  { id: 'DISPATCHED_TO_PHONE', label: 'Dispatched' },
  { id: 'SENDING', label: 'Sending' },
  { id: 'SENT', label: 'Sent' },
  { id: 'DELIVERED', label: 'Delivered' },
  { id: 'FAILED', label: 'Failed' },
];

function estimateSmsSegments(text: string): { parts: number; encoding: 'GSM-7' | 'Unicode' } {
  if (!text) return { parts: 0, encoding: 'GSM-7' };
  const isGsm = /^[\x00-\x7F]*$/.test(text);
  const encoding = isGsm ? 'GSM-7' : 'Unicode';
  const singleLimit = isGsm ? 160 : 70;
  const multiLimit = isGsm ? 153 : 67;
  const parts = text.length <= singleLimit ? 1 : Math.ceil(text.length / multiLimit);
  return { parts, encoding };
}

function parseRecipientText(raw: string, deduplicate: boolean) {
  const tokens = raw
    .split(/[\r\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const tooLong = tokens.filter((t) => t.length > 32);
  const seen = new Set<string>();
  const valid: string[] = [];
  let duplicatesRemoved = 0;

  for (const token of tokens) {
    if (token.length > 32) continue;
    if (deduplicate) {
      if (seen.has(token)) {
        duplicatesRemoved += 1;
        continue;
      }
      seen.add(token);
    }
    valid.push(token);
  }

  return {
    totalTokens: tokens.length,
    valid,
    tooLong,
    duplicatesRemoved,
  };
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const clean = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

function parseCsvDataset(text: string): {
  headers: string[];
  records: Record<string, string>[];
  detectedPhoneColumn: string;
} {
  const rows = parseCsvRows(text);
  if (rows.length < 2) {
    return { headers: [], records: [], detectedPhoneColumn: '' };
  }
  const rawHeaders = rows[0].map((h, idx) => (h.trim() ? h.trim() : `col_${idx + 1}`));
  const seenHeaders = new Set<string>();
  const headers = rawHeaders.map((h, idx) => {
    let unique = h;
    if (seenHeaders.has(unique)) unique = `${h}_${idx + 1}`;
    seenHeaders.add(unique);
    return unique;
  });

  const records: Record<string, string>[] = [];
  for (let r = 1; r < rows.length; r++) {
    const vals = rows[r];
    const obj: Record<string, string> = {};
    headers.forEach((header, idx) => {
      obj[header] = vals[idx] ?? '';
    });
    records.push(obj);
  }

  const phoneRegex = /^(phone|phone_number|phonenumber|mobile|number|recipient|cell|msisdn|contact)$/i;
  const detectedPhoneColumn =
    headers.find((h) => phoneRegex.test(h.replace(/\s+/g, '_'))) ?? headers[0] ?? '';

  return { headers, records, detectedPhoneColumn };
}

function renderPersonalizedTemplate(template: string, row: Record<string, string>): string {
  const lowerMap = new Map<string, string>();
  for (const [k, v] of Object.entries(row)) {
    lowerMap.set(k.toLowerCase(), v);
  }
  return template.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_match, rawKey: string) => {
    const key = rawKey.trim();
    if (Object.prototype.hasOwnProperty.call(row, key)) {
      return row[key] ?? '';
    }
    return lowerMap.get(key.toLowerCase()) ?? '';
  });
}

function getDefaultScheduleValue(): string {
  const d = new Date(Date.now() + 15 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function MessagesView({
  token,
  gateways,
  refreshNonce,
  onUnauthorized,
  showTestModal,
  setShowTestModal,
  showBulkModal,
  setShowBulkModal,
  templateDraft,
  onOpenTemplates,
}: MessagesViewProps) {
  const [messages, setMessages] = useState<SmsMessageItem[]>([]);
  const [templates, setTemplates] = useState<SmsTemplateItem[]>([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Send Test SMS modal state
  const [recipient, setRecipient] = useState('');
  const [messageText, setMessageText] = useState('');
  const [targetGatewayId, setTargetGatewayId] = useState('');
  const [simSlot, setSimSlot] = useState<'auto' | '0' | '1'>('auto');
  const [priority, setPriority] = useState<1 | 2>(1);
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleDatetime, setScheduleDatetime] = useState(getDefaultScheduleValue);
  const [sending, setSending] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);

  // Send Bulk SMS modal state
  const [bulkMode, setBulkMode] = useState<'standard' | 'csv'>('standard');
  const [bulkRecipientsText, setBulkRecipientsText] = useState('');
  const [bulkDeduplicate, setBulkDeduplicate] = useState(true);
  const [bulkMessageText, setBulkMessageText] = useState('');
  const [bulkGatewayId, setBulkGatewayId] = useState('');
  const [bulkSimSlot, setBulkSimSlot] = useState<'auto' | '0' | '1'>('auto');
  const [bulkPriority, setBulkPriority] = useState<1 | 2>(2);
  const [bulkScheduleEnabled, setBulkScheduleEnabled] = useState(false);
  const [bulkScheduleDatetime, setBulkScheduleDatetime] = useState(getDefaultScheduleValue);
  const [bulkSending, setBulkSending] = useState(false);
  const [bulkModalError, setBulkModalError] = useState<string | null>(null);

  // Personalized CSV Bulk state
  const [csvFileName, setCsvFileName] = useState('');
  const [csvHeaders, setCsvHeaders] = useState<string[]>([]);
  const [csvRows, setCsvRows] = useState<Record<string, string>[]>([]);
  const [csvPhoneCol, setCsvPhoneCol] = useState('');

  const parsedBulk = useMemo(
    () => parseRecipientText(bulkRecipientsText, bulkDeduplicate),
    [bulkRecipientsText, bulkDeduplicate]
  );

  const personalizedCsvItems = useMemo(() => {
    if (bulkMode !== 'csv' || !csvPhoneCol || csvRows.length === 0) {
      return { items: [] as { recipient: string; message: string }[], duplicatesRemoved: 0, skippedMissingPhone: 0 };
    }
    const items: { recipient: string; message: string }[] = [];
    const seen = new Set<string>();
    let duplicatesRemoved = 0;
    let skippedMissingPhone = 0;

    for (const row of csvRows) {
      const rec = (row[csvPhoneCol] ?? '').trim();
      if (!rec || rec.length > 32) {
        skippedMissingPhone += 1;
        continue;
      }
      if (bulkDeduplicate) {
        if (seen.has(rec)) {
          duplicatesRemoved += 1;
          continue;
        }
        seen.add(rec);
      }
      const rendered = renderPersonalizedTemplate(bulkMessageText, row);
      items.push({ recipient: rec, message: rendered });
    }
    return { items, duplicatesRemoved, skippedMissingPhone };
  }, [bulkMode, csvPhoneCol, csvRows, bulkDeduplicate, bulkMessageText]);

  const onlineGatewayCount = useMemo(
    () => gateways.filter((g) => g.status === 'ONLINE' && g.approved).length,
    [gateways]
  );

  const bulkSegments = useMemo(() => estimateSmsSegments(bulkMessageText), [bulkMessageText]);
  const testSegments = useMemo(() => estimateSmsSegments(messageText), [messageText]);

  const loadMessages = async (silent = false) => {
    if (!silent) {
      setLoading(true);
    }
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'ALL') params.set('status', statusFilter);
      if (search.trim()) params.set('search', search.trim());
      const res = await apiRequest<{ messages: SmsMessageItem[] }>(
        `/api/admin/messages?${params.toString()}`,
        { token, onUnauthorized }
      );
      setMessages(res.messages);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load SMS messages.');
    } finally {
      if (!silent) {
        setLoading(false);
      }
    }
  };

  const loadTemplates = async () => {
    try {
      const res = await apiRequest<{ templates: SmsTemplateItem[] }>('/api/admin/templates', {
        token,
        onUnauthorized,
      });
      setTemplates(res.templates);
    } catch {
      // Non-critical if templates fail to prefetch
    }
  };

  useEffect(() => {
    void loadMessages();
  }, [statusFilter, refreshNonce]);

  useEffect(() => {
    void loadTemplates();
  }, [refreshNonce, showTestModal, showBulkModal]);

  useEffect(() => {
    if (!templateDraft) return;
    if (templateDraft.mode === 'test') {
      setMessageText(templateDraft.body);
      setModalError(null);
      setShowTestModal(true);
    } else {
      setBulkMessageText(templateDraft.body);
      setBulkModalError(null);
      setShowBulkModal(true);
    }
  }, [templateDraft]);

  const hasInFlightSms = useMemo(
    () =>
      messages.some(
        (m) => m.status === 'PENDING' || m.status === 'DISPATCHED_TO_PHONE' || m.status === 'SENDING'
      ),
    [messages]
  );

  useEffect(() => {
    if (!hasInFlightSms) return;
    const timer = setInterval(() => {
      void loadMessages(true);
    }, 4000);
    return () => clearInterval(timer);
  }, [hasInFlightSms, statusFilter, search]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void loadMessages();
  };

  const handleSendTest = async (e: React.FormEvent) => {
    e.preventDefault();
    setSending(true);
    setModalError(null);
    let scheduledAtIso: string | null = null;
    if (scheduleEnabled) {
      if (!scheduleDatetime) {
        setModalError('Select a date and time for the scheduled SMS.');
        setSending(false);
        return;
      }
      const parsed = new Date(scheduleDatetime);
      if (Number.isNaN(parsed.getTime())) {
        setModalError('Invalid schedule date/time.');
        setSending(false);
        return;
      }
      scheduledAtIso = parsed.toISOString();
    }

    try {
      const res = await apiRequest<{ success: boolean; message: SmsMessageItem }>(
        '/api/admin/messages/test',
        {
          method: 'POST',
          token,
          body: {
            recipient: recipient.trim(),
            message: messageText,
            gatewayId: targetGatewayId || null,
            simSlot: simSlot === 'auto' ? null : Number(simSlot),
            priority,
            scheduledAt: scheduledAtIso,
          },
          onUnauthorized,
        }
      );
      setRecipient('');
      setMessageText('');
      setScheduleEnabled(false);
      setShowTestModal(false);
      setNotice(
        res.message.scheduledAt
          ? `Scheduled test SMS (${res.message.id}) for ${res.message.recipient} at ${formatDateTime(res.message.scheduledAt)}.`
          : `Queued test SMS (${res.message.id}) for ${res.message.recipient}.`
      );
      await loadMessages();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to queue test SMS.');
    } finally {
      setSending(false);
    }
  };

  const handleImportRecipientsFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBulkModalError(null);
    try {
      const text = await file.text();
      const extracted = text
        .split(/[\r\n,;]+/)
        .map((cell) => cell.trim().replace(/^["']|["']$/g, ''))
        .filter((cell) => /\d{4,}/.test(cell) && cell.length <= 32);

      if (extracted.length === 0) {
        setBulkModalError('No valid phone numbers found in the uploaded file.');
        return;
      }

      setBulkRecipientsText((prev) => {
        const prefix = prev.trim() ? `${prev.trim()}\n` : '';
        return `${prefix}${extracted.join('\n')}`;
      });
    } catch {
      setBulkModalError('Could not read the selected file.');
    }
  };

  const handleUploadPersonalizedCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBulkModalError(null);
    try {
      const text = await file.text();
      const parsed = parseCsvDataset(text);
      if (parsed.headers.length === 0 || parsed.records.length === 0) {
        setBulkModalError('CSV must have a header row and at least 1 data row (e.g. phone,name,amount).');
        return;
      }
      setCsvFileName(file.name);
      setCsvHeaders(parsed.headers);
      setCsvRows(parsed.records);
      setCsvPhoneCol(parsed.detectedPhoneColumn);
    } catch {
      setBulkModalError('Could not parse the selected CSV file.');
    }
  };

  const handleSendBulk = async (e: React.FormEvent) => {
    e.preventDefault();
    setBulkModalError(null);

    let scheduledAtIso: string | null = null;
    if (bulkScheduleEnabled) {
      if (!bulkScheduleDatetime) {
        setBulkModalError('Select a date and time for the scheduled bulk campaign.');
        return;
      }
      const parsed = new Date(bulkScheduleDatetime);
      if (Number.isNaN(parsed.getTime())) {
        setBulkModalError('Invalid schedule date/time.');
        return;
      }
      scheduledAtIso = parsed.toISOString();
    }

    if (bulkMode === 'csv') {
      if (csvRows.length === 0 || !csvPhoneCol) {
        setBulkModalError('Upload a CSV file with recipient phone numbers first.');
        return;
      }
      if (!bulkMessageText.trim()) {
        setBulkModalError('Message template text is required.');
        return;
      }
      if (personalizedCsvItems.items.length === 0) {
        setBulkModalError('No valid rows found under the selected phone column.');
        return;
      }
      if (personalizedCsvItems.items.length > 500) {
        setBulkModalError('Maximum 500 recipients per bulk batch. Split larger CSV files.');
        return;
      }
      if (personalizedCsvItems.items.some((i) => !i.message.trim() || i.message.length > 2000)) {
        setBulkModalError('One or more rendered SMS messages are empty or exceed 2000 characters.');
        return;
      }
    } else {
      if (parsedBulk.tooLong.length > 0) {
        setBulkModalError(`Some phone numbers exceed 32 characters (${parsedBulk.tooLong[0]}).`);
        return;
      }
      if (parsedBulk.valid.length === 0) {
        setBulkModalError('Enter at least 1 recipient phone number.');
        return;
      }
      if (parsedBulk.valid.length > 500) {
        setBulkModalError('Maximum 500 recipients per bulk batch. Split larger lists into batches.');
        return;
      }
      if (!bulkMessageText.trim()) {
        setBulkModalError('Message text is required.');
        return;
      }
    }

    setBulkSending(true);
    try {
      const payload =
        bulkMode === 'csv'
          ? {
              items: personalizedCsvItems.items,
              deduplicate: bulkDeduplicate,
              gatewayId: bulkGatewayId || null,
              simSlot: bulkSimSlot === 'auto' ? null : Number(bulkSimSlot),
              priority: bulkPriority,
              scheduledAt: scheduledAtIso,
            }
          : {
              recipients: parsedBulk.valid,
              deduplicate: bulkDeduplicate,
              message: bulkMessageText,
              gatewayId: bulkGatewayId || null,
              simSlot: bulkSimSlot === 'auto' ? null : Number(bulkSimSlot),
              priority: bulkPriority,
              scheduledAt: scheduledAtIso,
            };

      const res = await apiRequest<{
        success: boolean;
        count: number;
        skippedBlockedCount?: number;
        skippedRateLimitedCount?: number;
        scheduledAt?: number | null;
        messageIds: string[];
      }>('/api/admin/messages/bulk', {
        method: 'POST',
        token,
        body: payload,
        onUnauthorized,
      });

      setBulkRecipientsText('');
      setBulkMessageText('');
      setCsvFileName('');
      setCsvHeaders([]);
      setCsvRows([]);
      setBulkScheduleEnabled(false);
      setShowBulkModal(false);

      const skippedBlocked = res.skippedBlockedCount ?? 0;
      const skippedOtp = res.skippedRateLimitedCount ?? 0;
      const skipNotes: string[] = [];
      if (skippedBlocked > 0) skipNotes.push(`${skippedBlocked} blocked`);
      if (skippedOtp > 0) skipNotes.push(`${skippedOtp} OTP cooldown`);
      const verb = res.scheduledAt ? `Scheduled ${res.count} bulk SMS for ${formatDateTime(res.scheduledAt)}` : `Queued ${res.count} bulk SMS message(s)`;
      setNotice(skipNotes.length > 0 ? `${verb} (skipped: ${skipNotes.join(', ')}).` : `${verb}.`);
      await loadMessages();
    } catch (err) {
      setBulkModalError(err instanceof Error ? err.message : 'Failed to queue bulk SMS.');
    } finally {
      setBulkSending(false);
    }
  };

  const handleRetry = async (id: string) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/messages/${encodeURIComponent(id)}/retry`, {
        method: 'POST',
        token,
        onUnauthorized,
      });
      await loadMessages();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to retry SMS.');
    }
  };

  const handleCancelPending = async (id: string) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/messages/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        token,
        onUnauthorized,
      });
      setNotice(`Cancelled pending SMS ${id}.`);
      await loadMessages();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to cancel pending SMS.');
    }
  };

  const handleQuickBlock = async (phone: string) => {
    setError(null);
    try {
      await apiRequest('/api/admin/blocked-numbers', {
        method: 'POST',
        token,
        body: { phoneNumber: phone, reason: 'Blocked from SMS Logs' },
        onUnauthorized,
      });
      setNotice(`Blocked ${phone}. Future SMS to this number will be rejected.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to block number.');
    }
  };

  const handleExportCsv = async () => {
    setExportingCsv(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter !== 'ALL') params.set('status', statusFilter);
      if (search.trim()) params.set('search', search.trim());
      const res = await fetch(`/api/admin/messages/export?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (!res.ok) {
        throw new Error('Failed to export SMS logs.');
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
      setExportingCsv(false);
    }
  };

  const bulkTargetCount = bulkMode === 'csv' ? personalizedCsvItems.items.length : parsedBulk.valid.length;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">SMS Queue &amp; Delivery Logs</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Track queued messages, scheduled sends, phone dispatches, delivery confirmations, and carrier errors.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={exportingCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 text-slate-600" />
            <span>{exportingCsv ? 'Exporting...' : 'Export CSV'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setBulkModalError(null);
              setShowBulkModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Layers className="w-3.5 h-3.5 text-slate-600" />
            <span>Send Bulk SMS</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setModalError(null);
              setShowTestModal(true);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Send Test SMS</span>
          </button>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                statusFilter === tab.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
          <div className="relative flex-1 sm:w-64">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search phone, ID, or text..."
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
        {loading && messages.length === 0 ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-11 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="p-12 text-center">
            <MessageSquare className="w-9 h-9 text-slate-300 mx-auto mb-3" />
            <h3 className="text-sm font-medium text-slate-900">No messages match this view</h3>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              Queue a single or bulk SMS from the dashboard, or send messages via your client API key.
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setBulkModalError(null);
                  setShowBulkModal(true);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Send Bulk SMS</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setModalError(null);
                  setShowTestModal(true);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Send Test SMS</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-4">ID &amp; Recipient</th>
                  <th className="py-3 px-4">Message</th>
                  <th className="py-3 px-4">Routing</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Timestamps</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {messages.map((msg) => (
                  <tr key={msg.id} className="hover:bg-slate-50/60 align-top">
                    <td className="py-3 px-4 whitespace-nowrap">
                      <div className="font-mono font-medium text-slate-900">{msg.recipient}</div>
                      <div className="mt-0.5 font-mono text-[11px] text-slate-400">{msg.id}</div>
                    </td>
                    <td className="py-3 px-4 max-w-sm">
                      <p className="text-slate-800 break-words leading-relaxed">{msg.message}</p>
                      {msg.errorMessage && (
                        <p className="mt-1 text-[11px] text-red-700 font-mono">
                          Code {msg.carrierErrorCode ?? '—'}: {msg.errorMessage}
                        </p>
                      )}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap text-slate-600">
                      <div className="font-mono">{msg.gatewayCode ?? 'Auto-balance'}</div>
                      <div className="mt-0.5 text-[11px] text-slate-400">
                        {msg.simSlot === null ? 'Auto SIM' : `SIM ${msg.simSlot + 1}`} ·{' '}
                        {msg.priority === 1 ? 'High (OTP)' : 'Normal'}
                      </div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <SmsStatusLabel status={msg.status} />
                      <div className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
                        {msg.partsSent}/{msg.partsCount} parts
                        {msg.retryCount > 0 ? ` · ${msg.retryCount} retries` : ''}
                      </div>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap font-mono text-[11px] text-slate-500 tabular-nums">
                      <div>Created: {formatDateTime(msg.createdAt)}</div>
                      {msg.scheduledAt && (
                        <div className="text-blue-700">Scheduled: {formatDateTime(msg.scheduledAt)}</div>
                      )}
                      {msg.deliveredAt && <div>Delivered: {formatDateTime(msg.deliveredAt)}</div>}
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        {msg.status === 'PENDING' && (
                          <button
                            type="button"
                            onClick={() => handleCancelPending(msg.id)}
                            title="Cancel pending SMS"
                            className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:text-red-700 hover:border-red-200 hover:bg-red-50 rounded-md"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Cancel</span>
                          </button>
                        )}
                        {msg.status === 'FAILED' && (
                          <button
                            type="button"
                            onClick={() => handleRetry(msg.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Retry</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleQuickBlock(msg.recipient)}
                          title={`Block ${msg.recipient}`}
                          className="inline-flex items-center gap-1 px-2 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:text-red-700 hover:border-red-200 hover:bg-red-50 rounded-md"
                        >
                          <Ban className="w-3 h-3" />
                          <span>Block</span>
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

      {/* Send Test SMS Modal */}
      {showTestModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <h3 className="text-sm font-semibold text-slate-900">Send Test SMS</h3>
              <button
                type="button"
                onClick={() => setShowTestModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSendTest} className="p-6 space-y-4 overflow-y-auto">
              <div>
                <label htmlFor="test-recipient" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Recipient Phone Number
                </label>
                <input
                  id="test-recipient"
                  type="text"
                  value={recipient}
                  onChange={(e) => setRecipient(e.target.value)}
                  placeholder="+8801712345678"
                  className="w-full px-3.5 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="test-gateway" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Target Gateway
                  </label>
                  <select
                    id="test-gateway"
                    value={targetGatewayId}
                    onChange={(e) => setTargetGatewayId(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  >
                    <option value="">Auto Load-Balance</option>
                    {gateways.map((gw) => (
                      <option key={gw.id} value={gw.id}>
                        {gw.deviceName || gw.gatewayCode} ({gw.status})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="test-sim" className="block text-xs font-medium text-slate-700 mb-1.5">
                    SIM Slot
                  </label>
                  <select
                    id="test-sim"
                    value={simSlot}
                    onChange={(e) => setSimSlot(e.target.value as 'auto' | '0' | '1')}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  >
                    <option value="auto">Auto / Default</option>
                    <option value="0">SIM 1 (Slot 0)</option>
                    <option value="1">SIM 2 (Slot 1)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="test-priority" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Priority
                  </label>
                  <select
                    id="test-priority"
                    value={priority}
                    onChange={(e) => setPriority(Number(e.target.value) as 1 | 2)}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  >
                    <option value={1}>1 — High (OTP)</option>
                    <option value={2}>2 — Normal</option>
                  </select>
                </div>
              </div>

              {priority === 1 && (
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                  OTP Protection active: Priority 1 allows <strong>1 OTP per 5 min</strong> and max <strong>3 per 30 min</strong> per phone number. Switch to Priority 2 for unlimited test messages.
                </div>
              )}

              {onlineGatewayCount === 0 && (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  No approved gateway is currently online. This SMS will stay in <strong>PENDING</strong> until an Android gateway connects.
                </div>
              )}

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="test-template-select" className="block text-xs font-medium text-slate-700">
                    Load Saved Template
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setShowTestModal(false);
                      onOpenTemplates();
                    }}
                    className="text-[11px] font-medium text-blue-700 hover:text-blue-800"
                  >
                    Manage templates
                  </button>
                </div>
                <select
                  id="test-template-select"
                  defaultValue=""
                  onChange={(e) => {
                    const tpl = templates.find((t) => t.id === e.target.value);
                    if (tpl) setMessageText(tpl.body);
                  }}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                >
                  <option value="">
                    {templates.length > 0 ? 'Choose a saved template...' : 'No saved templates yet'}
                  </option>
                  {templates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      [{tpl.category.toUpperCase()}] {tpl.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="test-message" className="block text-xs font-medium text-slate-700">
                    Message Text (UTF-8 supported)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setMessageText('Your verification code is 482910. Valid for 5 minutes.')}
                      className="px-2 py-0.5 text-[11px] font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded"
                    >
                      OTP Sample
                    </button>
                    <button
                      type="button"
                      onClick={() => setMessageText('আপনার টেস্ট SMS সফলভাবে পাঠানো হয়েছে। ধন্যবাদ।')}
                      className="px-2 py-0.5 text-[11px] font-medium text-slate-600 bg-slate-100 hover:bg-slate-200 rounded"
                    >
                      Bangla Sample
                    </button>
                  </div>
                </div>
                <textarea
                  id="test-message"
                  rows={3}
                  value={messageText}
                  onChange={(e) => setMessageText(e.target.value)}
                  placeholder="Your verification code is 482910."
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  required
                />
                <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
                  <span>
                    {/\{\{.+?\}\}/.test(messageText) ? 'Remember to replace {{variables}} before sending.' : ''}
                  </span>
                  <span>
                    {messageText.length} chars{testSegments.parts > 0 ? ` · ${testSegments.parts} SMS (${testSegments.encoding})` : ''}
                  </span>
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                <label className="flex items-center justify-between gap-2 cursor-pointer text-xs font-medium text-slate-700">
                  <span className="inline-flex items-center gap-1.5">
                    <CalendarClock className="w-3.5 h-3.5 text-slate-500" />
                    <span>Schedule for later</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={scheduleEnabled}
                    onChange={(e) => setScheduleEnabled(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                </label>
                {scheduleEnabled && (
                  <input
                    type="datetime-local"
                    value={scheduleDatetime}
                    onChange={(e) => setScheduleDatetime(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    required
                  />
                )}
              </div>

              {modalError && (
                <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                  {modalError}
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setModalError(null);
                    setShowTestModal(false);
                  }}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={sending}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
                >
                  {sending ? 'Queueing...' : scheduleEnabled ? 'Schedule SMS' : 'Queue SMS'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Send Bulk SMS Modal */}
      {showBulkModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="w-full max-w-xl bg-white border border-slate-200 rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Send Bulk SMS</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Queue up to 500 recipients at once. Blocked numbers are skipped automatically.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowBulkModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSendBulk} className="p-6 space-y-4 overflow-y-auto">
              <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setBulkMode('standard')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    bulkMode === 'standard'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Standard Bulk List
                </button>
                <button
                  type="button"
                  onClick={() => setBulkMode('csv')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    bulkMode === 'csv'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Personalized CSV</span>
                </button>
              </div>

              {onlineGatewayCount === 0 && (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                  No approved gateway is currently online. Queued messages will wait in <strong>PENDING</strong> until an Android gateway connects.
                </div>
              )}

              {bulkMode === 'standard' ? (
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label htmlFor="bulk-recipients" className="block text-xs font-medium text-slate-700">
                      Recipient Numbers (one per line or comma-separated)
                    </label>
                    <div className="flex items-center gap-2">
                      {bulkRecipientsText.trim() && (
                        <button
                          type="button"
                          onClick={() => setBulkRecipientsText('')}
                          className="text-[11px] font-medium text-slate-500 hover:text-slate-800"
                        >
                          Clear
                        </button>
                      )}
                      <label className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer transition-colors">
                        <Upload className="w-3 h-3" />
                        <span>Import .txt / .csv</span>
                        <input
                          type="file"
                          accept=".txt,.csv,text/plain,text/csv"
                          onChange={handleImportRecipientsFile}
                          className="sr-only"
                        />
                      </label>
                    </div>
                  </div>

                  <textarea
                    id="bulk-recipients"
                    rows={4}
                    value={bulkRecipientsText}
                    onChange={(e) => setBulkRecipientsText(e.target.value)}
                    placeholder={'+8801712345678\n+8801812345678\n+8801912345678'}
                    className="w-full px-3.5 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    required
                  />

                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={bulkDeduplicate}
                        onChange={(e) => setBulkDeduplicate(e.target.checked)}
                        className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                      />
                      <span>Remove duplicate numbers</span>
                    </label>
                    <span className={`tabular-nums font-medium ${parsedBulk.valid.length > 500 ? 'text-red-700' : 'text-slate-600'}`}>
                      {parsedBulk.valid.length} / 500 recipients
                      {parsedBulk.duplicatesRemoved > 0 ? ` (${parsedBulk.duplicatesRemoved} duplicates skipped)` : ''}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-xs font-medium text-slate-800">Upload Multi-Column CSV</div>
                      <div className="text-[11px] text-slate-500">
                        Example columns: <code className="font-mono">phone,name,order_id,amount</code>
                      </div>
                    </div>
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-100 rounded-md cursor-pointer transition-colors">
                      <Upload className="w-3.5 h-3.5" />
                      <span>{csvFileName ? 'Replace CSV' : 'Choose .csv File'}</span>
                      <input
                        type="file"
                        accept=".csv,text/csv"
                        onChange={handleUploadPersonalizedCsv}
                        className="sr-only"
                      />
                    </label>
                  </div>

                  {csvHeaders.length > 0 && (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                        <div>
                          <label htmlFor="csv-phone-col" className="block text-[11px] font-medium text-slate-600 mb-1">
                            Phone Number Column
                          </label>
                          <select
                            id="csv-phone-col"
                            value={csvPhoneCol}
                            onChange={(e) => setCsvPhoneCol(e.target.value)}
                            className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                          >
                            {csvHeaders.map((h) => (
                              <option key={h} value={h}>
                                {h}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="flex flex-col justify-end text-[11px] text-slate-600">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={bulkDeduplicate}
                              onChange={(e) => setBulkDeduplicate(e.target.checked)}
                              className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                            />
                            <span>Deduplicate phone numbers</span>
                          </label>
                          <div className={`mt-1 tabular-nums font-medium ${personalizedCsvItems.items.length > 500 ? 'text-red-700' : 'text-slate-700'}`}>
                            {personalizedCsvItems.items.length} / 500 valid rows
                            {personalizedCsvItems.duplicatesRemoved > 0 ? ` (${personalizedCsvItems.duplicatesRemoved} dup skipped)` : ''}
                          </div>
                        </div>
                      </div>

                      <div>
                        <div className="text-[11px] font-medium text-slate-600 mb-1">
                          Click to insert variable into message:
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {csvHeaders
                            .filter((h) => h !== csvPhoneCol)
                            .map((col) => (
                              <button
                                key={col}
                                type="button"
                                onClick={() => setBulkMessageText((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}{{${col}}}`)}
                                className="px-2 py-0.5 text-[11px] font-mono bg-white border border-slate-300 hover:bg-blue-50 hover:border-blue-300 hover:text-blue-700 rounded text-slate-700"
                              >
                                {`{{${col}}}`}
                              </button>
                            ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label htmlFor="bulk-gateway" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Target Gateway
                  </label>
                  <select
                    id="bulk-gateway"
                    value={bulkGatewayId}
                    onChange={(e) => setBulkGatewayId(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  >
                    <option value="">Auto Load-Balance</option>
                    {gateways.map((gw) => (
                      <option key={gw.id} value={gw.id}>
                        {gw.deviceName || gw.gatewayCode} ({gw.status})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label htmlFor="bulk-sim" className="block text-xs font-medium text-slate-700 mb-1.5">
                    SIM Slot
                  </label>
                  <select
                    id="bulk-sim"
                    value={bulkSimSlot}
                    onChange={(e) => setBulkSimSlot(e.target.value as 'auto' | '0' | '1')}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  >
                    <option value="auto">Auto / Default</option>
                    <option value="0">SIM 1 (Slot 0)</option>
                    <option value="1">SIM 2 (Slot 1)</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="bulk-priority" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Priority
                  </label>
                  <select
                    id="bulk-priority"
                    value={bulkPriority}
                    onChange={(e) => setBulkPriority(Number(e.target.value) as 1 | 2)}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  >
                    <option value={2}>2 — Normal (Bulk)</option>
                    <option value={1}>1 — High (OTP)</option>
                  </select>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="bulk-template-select" className="block text-xs font-medium text-slate-700">
                    Load Saved Template
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setShowBulkModal(false);
                      onOpenTemplates();
                    }}
                    className="text-[11px] font-medium text-blue-700 hover:text-blue-800"
                  >
                    Manage templates
                  </button>
                </div>
                <select
                  id="bulk-template-select"
                  defaultValue=""
                  onChange={(e) => {
                    const tpl = templates.find((t) => t.id === e.target.value);
                    if (tpl) setBulkMessageText(tpl.body);
                  }}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                >
                  <option value="">
                    {templates.length > 0 ? 'Choose a saved template...' : 'No saved templates yet'}
                  </option>
                  {templates.map((tpl) => (
                    <option key={tpl.id} value={tpl.id}>
                      [{tpl.category.toUpperCase()}] {tpl.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="bulk-message" className="block text-xs font-medium text-slate-700 mb-1.5">
                  Message Text (UTF-8 &amp; Bangla supported)
                </label>
                <textarea
                  id="bulk-message"
                  rows={4}
                  value={bulkMessageText}
                  onChange={(e) => setBulkMessageText(e.target.value)}
                  placeholder={
                    bulkMode === 'csv'
                      ? 'প্রিয় {{name}}, আপনার অর্ডার {{order_id}} কনফার্ম হয়েছে। মোট বিল: {{amount}} টাকা।'
                      : 'আপনার অর্ডার বা অফারের বার্তা এখানে লিখুন...'
                  }
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  required
                />
                <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400 tabular-nums">
                  <span>
                    {bulkMode === 'standard' && /\{\{.+?\}\}/.test(bulkMessageText)
                      ? 'Switch to Personalized CSV tab to merge {{variables}}, or replace them.'
                      : bulkSegments.parts > 0 && bulkTargetCount > 0
                        ? `Est. ${bulkSegments.parts * bulkTargetCount} total SMS parts`
                        : 'Max 2000 chars'}
                  </span>
                  <span>
                    {bulkMessageText.length} chars
                    {bulkSegments.parts > 0 ? ` · ${bulkSegments.parts} SMS (${bulkSegments.encoding})` : ''}
                  </span>
                </div>
              </div>

              {bulkMode === 'csv' && personalizedCsvItems.items.length > 0 && bulkMessageText.trim() && (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
                  <div className="text-[11px] font-medium text-slate-600">
                    Personalized Preview (first {Math.min(2, personalizedCsvItems.items.length)} rows)
                  </div>
                  {personalizedCsvItems.items.slice(0, 2).map((item, idx) => (
                    <div key={`${item.recipient}-${idx}`} className="text-xs bg-white border border-slate-200 rounded p-2">
                      <div className="font-mono text-[11px] text-slate-500">{item.recipient}</div>
                      <div className="text-slate-800 mt-0.5 break-words">{item.message}</div>
                    </div>
                  ))}
                </div>
              )}

              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2.5">
                <label className="flex items-center justify-between gap-2 cursor-pointer text-xs font-medium text-slate-700">
                  <span className="inline-flex items-center gap-1.5">
                    <CalendarClock className="w-3.5 h-3.5 text-slate-500" />
                    <span>Schedule campaign for later</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={bulkScheduleEnabled}
                    onChange={(e) => setBulkScheduleEnabled(e.target.checked)}
                    className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                  />
                </label>
                {bulkScheduleEnabled && (
                  <input
                    type="datetime-local"
                    value={bulkScheduleDatetime}
                    onChange={(e) => setBulkScheduleDatetime(e.target.value)}
                    className="w-full px-3 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    required
                  />
                )}
              </div>

              {bulkModalError && (
                <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                  {bulkModalError}
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setBulkModalError(null);
                    setShowBulkModal(false);
                  }}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={bulkSending || bulkTargetCount === 0}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>
                    {bulkSending
                      ? 'Queueing...'
                      : bulkScheduleEnabled
                        ? `Schedule ${bulkTargetCount > 0 ? `${bulkTargetCount} ` : ''}SMS`
                        : `Queue ${bulkTargetCount > 0 ? `${bulkTargetCount} ` : ''}Bulk SMS`}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

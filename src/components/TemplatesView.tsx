import React, { useEffect, useMemo, useState } from 'react';
import { FileText, Layers, Pencil, Plus, Search, Send, Trash2, X } from 'lucide-react';
import { apiRequest, formatDateTime } from '../api.ts';
import type { SmsTemplateCategory, SmsTemplateItem } from '../types.ts';
import { CopyButton } from './StatusText.tsx';

interface TemplatesViewProps {
  token: string;
  refreshNonce: number;
  onUnauthorized: () => void;
  onUseTemplate: (body: string, mode: 'test' | 'bulk') => void;
}

const CATEGORIES: { id: 'all' | SmsTemplateCategory; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'otp', label: 'OTP' },
  { id: 'order', label: 'Order' },
  { id: 'promo', label: 'Promo' },
  { id: 'alert', label: 'Alert' },
  { id: 'general', label: 'General' },
];

const CATEGORY_LABELS: Record<SmsTemplateCategory, string> = {
  otp: 'OTP',
  order: 'Order',
  promo: 'Promo',
  alert: 'Alert',
  general: 'General',
};

const VARIABLE_TOKENS = ['{{name}}', '{{code}}', '{{order_id}}', '{{amount}}', '{{link}}'];

const STARTER_PRESETS: { label: string; name: string; category: SmsTemplateCategory; body: string }[] = [
  {
    label: 'OTP Verification',
    name: 'OTP Verification Code',
    category: 'otp',
    body: 'Your verification code is {{code}}. Valid for 5 minutes. Do not share this code.',
  },
  {
    label: 'Order Confirmation',
    name: 'Order Confirmed (BD)',
    category: 'order',
    body: 'ধন্যবাদ {{name}}! আপনার অর্ডার #{{order_id}} কনফার্ম হয়েছে। মোট বিল: ৳{{amount}}।',
  },
  {
    label: 'Bangla Promo',
    name: 'Special Discount Offer',
    category: 'promo',
    body: 'প্রিয় {{name}}, আমাদের বিশেষ অফারে পাচ্ছেন ২০% ছাড়! বিস্তারিত দেখুন: {{link}}',
  },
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

export function TemplatesView({
  token,
  refreshNonce,
  onUnauthorized,
  onUseTemplate,
}: TemplatesViewProps) {
  const [templates, setTemplates] = useState<SmsTemplateItem[]>([]);
  const [categoryFilter, setCategoryFilter] = useState<'all' | SmsTemplateCategory>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create / Edit modal state
  const [showModal, setShowModal] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<SmsTemplateItem | null>(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState<SmsTemplateCategory>('general');
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const loadTemplates = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ templates: SmsTemplateItem[] }>('/api/admin/templates', {
        token,
        onUnauthorized,
      });
      setTemplates(res.templates);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load SMS templates.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTemplates();
  }, [refreshNonce]);

  const filteredTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((tpl) => {
      if (categoryFilter !== 'all' && tpl.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        tpl.name.toLowerCase().includes(q) ||
        tpl.body.toLowerCase().includes(q) ||
        tpl.category.toLowerCase().includes(q)
      );
    });
  }, [templates, categoryFilter, search]);

  const openCreateModal = () => {
    setEditingTemplate(null);
    setName('');
    setCategory('general');
    setBody('');
    setModalError(null);
    setShowModal(true);
  };

  const openEditModal = (tpl: SmsTemplateItem) => {
    setEditingTemplate(tpl);
    setName(tpl.name);
    setCategory(tpl.category);
    setBody(tpl.body);
    setModalError(null);
    setShowModal(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setModalError(null);
    if (!name.trim()) {
      setModalError('Template name is required.');
      return;
    }
    if (!body.trim()) {
      setModalError('Template message text is required.');
      return;
    }

    setSaving(true);
    try {
      if (editingTemplate) {
        await apiRequest(`/api/admin/templates/${encodeURIComponent(editingTemplate.id)}`, {
          method: 'PATCH',
          token,
          body: {
            name: name.trim(),
            category,
            body,
          },
          onUnauthorized,
        });
        setNotice(`Updated template "${name.trim()}".`);
      } else {
        await apiRequest('/api/admin/templates', {
          method: 'POST',
          token,
          body: {
            name: name.trim(),
            category,
            body,
          },
          onUnauthorized,
        });
        setNotice(`Saved new template "${name.trim()}".`);
      }
      setShowModal(false);
      await loadTemplates();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to save template.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (tpl: SmsTemplateItem) => {
    setError(null);
    try {
      await apiRequest(`/api/admin/templates/${encodeURIComponent(tpl.id)}`, {
        method: 'DELETE',
        token,
        onUnauthorized,
      });
      setNotice(`Deleted template "${tpl.name}".`);
      await loadTemplates();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete template.');
    }
  };

  const bodySegments = useMemo(() => estimateSmsSegments(body), [body]);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-slate-900">SMS Templates</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Save reusable English or Bangla SMS formats for instant loading in Test SMS and Bulk SMS.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateModal}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Template</span>
        </button>
      </div>

      {/* Category & Search Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          {CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setCategoryFilter(cat.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                categoryFilter === cat.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        <div className="relative sm:w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search templates..."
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
        {loading && templates.length === 0 ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-14 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : filteredTemplates.length === 0 ? (
          <div className="p-12 text-center">
            <FileText className="w-9 h-9 text-slate-300 mx-auto mb-3" />
            <h3 className="text-sm font-medium text-slate-900">
              {templates.length === 0 ? 'No SMS templates saved yet' : 'No templates match this filter'}
            </h3>
            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
              Create reusable templates for OTPs, order confirmations, or promotional campaigns so you never have to retype messages.
            </p>
            <button
              type="button"
              onClick={openCreateModal}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Create First Template</span>
            </button>
          </div>
        ) : (
          <div className="divide-y divide-slate-100">
            {filteredTemplates.map((tpl) => {
              const seg = estimateSmsSegments(tpl.body);
              return (
                <div
                  key={tpl.id}
                  className="p-5 flex flex-col lg:flex-row lg:items-start lg:justify-between gap-4 hover:bg-slate-50/50"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h3 className="text-sm font-semibold text-slate-900">{tpl.name}</h3>
                      <span className="text-xs font-medium text-slate-500">
                        {CATEGORY_LABELS[tpl.category]}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">{tpl.id}</span>
                    </div>
                    <p className="mt-2 text-xs text-slate-700 whitespace-pre-wrap break-words leading-relaxed bg-slate-50 border border-slate-200/80 rounded-lg p-3">
                      {tpl.body}
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-slate-400 tabular-nums">
                      <span>
                        {tpl.body.length} chars · {seg.parts} SMS ({seg.encoding})
                      </span>
                      <span>Updated {formatDateTime(tpl.updatedAt)}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onUseTemplate(tpl.body, 'test')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md whitespace-nowrap shrink-0"
                    >
                      <Send className="w-3 h-3" />
                      <span>Use in Test</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onUseTemplate(tpl.body, 'bulk')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0"
                    >
                      <Layers className="w-3 h-3" />
                      <span>Use in Bulk</span>
                    </button>
                    <CopyButton text={tpl.body} label="Copy" />
                    <button
                      type="button"
                      onClick={() => openEditModal(tpl)}
                      title="Edit Template"
                      className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-md"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(tpl)}
                      title="Delete Template"
                      className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Template Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
              <h3 className="text-sm font-semibold text-slate-900">
                {editingTemplate ? 'Edit SMS Template' : 'Create SMS Template'}
              </h3>
              <button
                type="button"
                onClick={() => setShowModal(false)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded-md"
                aria-label="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-6 space-y-4 overflow-y-auto">
              {!editingTemplate && (
                <div>
                  <div className="text-[11px] font-medium text-slate-500 mb-1.5">
                    Quick Starters (click to fill &amp; customize)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {STARTER_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          setName(preset.name);
                          setCategory(preset.category);
                          setBody(preset.body);
                        }}
                        className="px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label htmlFor="tpl-name" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Template Name
                  </label>
                  <input
                    id="tpl-name"
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Order Confirmation SMS"
                    className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                    required
                  />
                </div>

                <div>
                  <label htmlFor="tpl-category" className="block text-xs font-medium text-slate-700 mb-1.5">
                    Category
                  </label>
                  <select
                    id="tpl-category"
                    value={category}
                    onChange={(e) => setCategory(e.target.value as SmsTemplateCategory)}
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  >
                    <option value="otp">OTP</option>
                    <option value="order">Order</option>
                    <option value="promo">Promo</option>
                    <option value="alert">Alert</option>
                    <option value="general">General</option>
                  </select>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label htmlFor="tpl-body" className="block text-xs font-medium text-slate-700">
                    Message Body (UTF-8 &amp; Bangla supported)
                  </label>
                </div>
                <textarea
                  id="tpl-body"
                  rows={4}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder="আপনার অর্ডার #{{order_id}} কনফার্ম করা হয়েছে..."
                  className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                  required
                />
                <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[11px] text-slate-400 mr-1">Insert:</span>
                    {VARIABLE_TOKENS.map((tok) => (
                      <button
                        key={tok}
                        type="button"
                        onClick={() => setBody((prev) => (prev ? `${prev} ${tok}` : tok))}
                        className="px-1.5 py-0.5 text-[11px] font-mono text-slate-600 bg-slate-100 hover:bg-slate-200 rounded"
                      >
                        {tok}
                      </button>
                    ))}
                  </div>
                  <span className="text-[11px] text-slate-400 tabular-nums">
                    {body.length} chars{bodySegments.parts > 0 ? ` · ${bodySegments.parts} SMS (${bodySegments.encoding})` : ''}
                  </span>
                </div>
              </div>

              {modalError && (
                <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                  {modalError}
                </div>
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg"
                >
                  {saving ? 'Saving...' : editingTemplate ? 'Save Changes' : 'Create Template'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

import React, { useCallback, useEffect, useState } from 'react';
import {
  Ban,
  BarChart3,
  FileText,
  Globe,
  Inbox,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquare,
  RefreshCw,
  Server,
  Smartphone,
  X,
} from 'lucide-react';
import { apiRequest } from './api.ts';
import { ApiKeysView } from './components/ApiKeysView.tsx';
import { AuthGate } from './components/AuthGate.tsx';
import { BlockedNumbersView } from './components/BlockedNumbersView.tsx';
import { DemoWebsiteView } from './components/DemoWebsiteView.tsx';
import { DeployView } from './components/DeployView.tsx';
import { GatewaysView } from './components/GatewaysView.tsx';
import { IncomingView } from './components/IncomingView.tsx';
import { MessagesView } from './components/MessagesView.tsx';
import { OverviewView } from './components/OverviewView.tsx';
import { ReportsView } from './components/ReportsView.tsx';
import { TemplatesView } from './components/TemplatesView.tsx';
import type { ActiveTab, GatewayItem, OverviewStats, SmsMessageItem } from './types.ts';

const NAV_ITEMS: { id: ActiveTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'gateways', label: 'Gateways', icon: Smartphone },
  { id: 'messages', label: 'SMS Logs', icon: MessageSquare },
  { id: 'templates', label: 'Templates', icon: FileText },
  { id: 'blocklist', label: 'Blocklist', icon: Ban },
  { id: 'reports', label: 'Reports', icon: BarChart3 },
  { id: 'incoming', label: 'Incoming', icon: Inbox },
  { id: 'api-keys', label: 'API Keys', icon: KeyRound },
  { id: 'demo', label: 'Demo Store', icon: Globe },
  { id: 'deploy', label: 'Deploy', icon: Server },
];

export default function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [dbMode, setDbMode] = useState('sqlite');
  const [authToken, setAuthToken] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [stats, setStats] = useState<OverviewStats | null>(null);
  const [gateways, setGateways] = useState<GatewayItem[]>([]);
  const [recentMessages, setRecentMessages] = useState<SmsMessageItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showAddGatewayModal, setShowAddGatewayModal] = useState(false);
  const [showTestSmsModal, setShowTestSmsModal] = useState(false);
  const [showBulkSmsModal, setShowBulkSmsModal] = useState(false);
  const [templateDraft, setTemplateDraft] = useState<{
    mode: 'test' | 'bulk';
    body: string;
    nonce: number;
  } | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const [standaloneDemo, setStandaloneDemo] = useState(
    () => window.location.pathname === '/demo'
  );

  const handleUnauthorized = useCallback(() => {
    setAuthToken(null);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setStandaloneDemo(window.location.pathname === '/demo');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    apiRequest<{ needsSetup: boolean; authenticated: boolean; dbMode: string }>(
      '/api/admin/auth/status'
    )
      .then((res) => {
        setNeedsSetup(res.needsSetup);
        setDbMode(res.dbMode);
      })
      .catch(() => {})
      .finally(() => setAuthChecked(true));
  }, []);

  const loadOverview = useCallback(async () => {
    if (!authToken) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{
        stats: OverviewStats;
        gateways: GatewayItem[];
        recentMessages: SmsMessageItem[];
      }>('/api/admin/overview', {
        token: authToken,
        onUnauthorized: handleUnauthorized,
      });
      setStats(res.stats);
      setGateways(res.gateways);
      setRecentMessages(res.recentMessages);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh gateway data.');
    } finally {
      setLoading(false);
    }
  }, [authToken, handleUnauthorized]);

  useEffect(() => {
    if (!authToken) return;
    void loadOverview();
    const timer = setInterval(() => {
      void loadOverview();
    }, 10000);
    return () => clearInterval(timer);
  }, [authToken, loadOverview]);

  if (standaloneDemo) {
    return (
      <DemoWebsiteView
        adminToken={authToken}
        gateways={gateways}
        standalone
        onExitStandalone={() => {
          window.history.pushState({}, '', '/');
          setStandaloneDemo(false);
        }}
        onUnauthorized={handleUnauthorized}
      />
    );
  }

  if (!authChecked) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        Loading gateway console...
      </div>
    );
  }

  if (!authToken) {
    return (
      <AuthGate
        needsSetup={needsSetup}
        onAuthenticated={(token) => {
          setNeedsSetup(false);
          setAuthToken(token);
        }}
        onOpenDemo={() => {
          window.history.pushState({}, '', '/demo');
          setStandaloneDemo(true);
        }}
      />
    );
  }

  const currentNav = NAV_ITEMS.find((n) => n.id === activeTab) ?? NAV_ITEMS[0];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Left Sidebar (256px) */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-64 bg-white border-r border-slate-200 flex flex-col transition-transform duration-150 lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 px-5 border-b border-slate-200 flex items-center justify-between shrink-0">
          <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            SIM SMS Gateway
          </span>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="p-1 text-slate-500 hover:text-slate-800 lg:hidden"
            aria-label="Close navigation"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Primary">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveTab(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-50'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-400'}`} />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'gateways' && stats && (
                  <span className="text-xs font-mono tabular-nums text-slate-400">
                    {stats.onlineGateways}/{stats.totalGateways}
                  </span>
                )}
                {item.id === 'messages' && stats && stats.pendingSms > 0 && (
                  <span className="text-xs font-mono tabular-nums text-amber-700">
                    {stats.pendingSms}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200">
          <button
            type="button"
            onClick={() => setAuthToken(null)}
            className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-50 rounded-lg transition-colors"
          >
            <LogOut className="w-4 h-4 text-slate-400" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="p-2 -ml-2 text-slate-600 hover:text-slate-900 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-400 hidden sm:inline">Console</span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <h1 className="font-semibold text-slate-900 truncate">{currentNav.label}</h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                void loadOverview();
                setRefreshNonce((n) => n + 1);
              }}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-slate-500 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-[1440px] w-full mx-auto">
          {error && (
            <div role="alert" className="mb-5 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {error}
            </div>
          )}

          {activeTab === 'overview' && (
            <OverviewView
              stats={stats}
              gateways={gateways}
              recentMessages={recentMessages}
              loading={loading}
              onNavigate={(tab) => setActiveTab(tab)}
              onOpenAddGateway={() => {
                setActiveTab('gateways');
                setShowAddGatewayModal(true);
              }}
              onOpenSendTestSms={() => {
                setActiveTab('messages');
                setShowTestSmsModal(true);
              }}
            />
          )}

          {activeTab === 'gateways' && (
            <GatewaysView
              token={authToken}
              gateways={gateways}
              loading={loading}
              onRefresh={() => void loadOverview()}
              onUnauthorized={handleUnauthorized}
              showAddModal={showAddGatewayModal}
              setShowAddModal={setShowAddGatewayModal}
            />
          )}

          {activeTab === 'messages' && (
            <MessagesView
              token={authToken}
              gateways={gateways}
              refreshNonce={refreshNonce}
              onUnauthorized={handleUnauthorized}
              showTestModal={showTestSmsModal}
              setShowTestModal={setShowTestSmsModal}
              showBulkModal={showBulkSmsModal}
              setShowBulkModal={setShowBulkSmsModal}
              templateDraft={templateDraft}
              onOpenTemplates={() => setActiveTab('templates')}
            />
          )}

          {activeTab === 'templates' && (
            <TemplatesView
              token={authToken}
              refreshNonce={refreshNonce}
              onUnauthorized={handleUnauthorized}
              onUseTemplate={(body, mode) => {
                setTemplateDraft({ body, mode, nonce: Date.now() });
                setActiveTab('messages');
              }}
            />
          )}

          {activeTab === 'blocklist' && (
            <BlockedNumbersView
              token={authToken}
              refreshNonce={refreshNonce}
              onUnauthorized={handleUnauthorized}
            />
          )}

          {activeTab === 'reports' && (
            <ReportsView
              token={authToken}
              refreshNonce={refreshNonce}
              onUnauthorized={handleUnauthorized}
            />
          )}

          {activeTab === 'incoming' && (
            <IncomingView
              token={authToken}
              gateways={gateways}
              refreshNonce={refreshNonce}
              onUnauthorized={handleUnauthorized}
            />
          )}

          {activeTab === 'api-keys' && (
            <ApiKeysView
              token={authToken}
              refreshNonce={refreshNonce}
              onUnauthorized={handleUnauthorized}
              onOpenDemo={() => setActiveTab('demo')}
            />
          )}

          {activeTab === 'demo' && (
            <DemoWebsiteView
              adminToken={authToken}
              gateways={gateways}
              onOpenStandalone={() => {
                window.history.pushState({}, '', '/demo');
                setStandaloneDemo(true);
              }}
              onUnauthorized={handleUnauthorized}
            />
          )}

          {activeTab === 'deploy' && (
            <DeployView token={authToken} dbMode={dbMode} onUnauthorized={handleUnauthorized} />
          )}
        </main>
      </div>
    </div>
  );
}

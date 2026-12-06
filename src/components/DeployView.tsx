import React, { useEffect, useState } from 'react';
import { Server, Smartphone } from 'lucide-react';
import { apiRequest, GATEWAY_BASE_URL } from '../api.ts';
import { CopyButton } from './StatusText.tsx';

interface DeployViewProps {
  token: string;
  dbMode: string;
  onUnauthorized: () => void;
}

export function DeployView({ token, dbMode, onUnauthorized }: DeployViewProps) {
  const [files, setFiles] = useState<Record<string, string>>({});
  const [activeFile, setActiveFile] = useState('docker-compose.yml');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    apiRequest<{ files: Record<string, string> }>('/api/admin/deploy-files', {
      token,
      onUnauthorized,
    })
      .then((res) => {
        if (mounted) {
          setFiles(res.files);
          const first = Object.keys(res.files)[0];
          if (first) setActiveFile(first);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [token]);

  const fileNames = Object.keys(files);

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-base font-semibold text-slate-900">VPS &amp; Docker Production Blueprint</h2>
        <p className="text-xs text-slate-500 mt-0.5">
          Active runtime storage: <span className="font-mono text-slate-700">{dbMode}</span>. Configured Caddy HTTPS domain:{' '}
          <span className="font-mono text-slate-800">https://smsgateway.dhroon.xyz</span>. Point the DNS <span className="font-mono">A</span> record for{' '}
          <span className="font-mono text-slate-700">smsgateway.dhroon.xyz</span> to your VPS IP and run{' '}
          <span className="font-mono text-slate-700">docker compose --project-directory . -f deploy/docker-compose.yml up -d --build</span>.
        </p>
      </div>

      {/* Android App Pairing Guide */}
      <section className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex items-center gap-2 mb-3.5">
          <Smartphone className="w-4 h-4 text-blue-700" />
          <h3 className="text-sm font-semibold text-slate-900">Android App Setup</h3>
        </div>
        <ol className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-600">
          <li className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="font-medium text-slate-900 mb-1">01. Server URL &amp; Mode</div>
            Open Pairing &amp; Setup, turn off Demo Mode, and set Server URL to{' '}
            <span className="font-mono text-slate-800">{GATEWAY_BASE_URL}</span>.
          </li>
          <li className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="font-medium text-slate-900 mb-1">02. Pair Device Credentials</div>
            Paste your <span className="font-mono text-slate-800">GW-XXXXXX</span> code and Bearer token from the Gateways tab.
          </li>
          <li className="p-4 bg-slate-50 border border-slate-200 rounded-lg">
            <div className="font-medium text-slate-900 mb-1">03. Register &amp; Start Service</div>
            Tap Register &amp; Test Connection, save settings, and keep the Foreground Service running.
          </li>
        </ol>
      </section>

      {/* Safe Multi-Site VPS Setup */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-slate-600" />
            <h3 className="text-sm font-semibold text-slate-900">
              Multi-Site Safe VPS Deploy (Existing Websites Untouched)
            </h3>
          </div>
          <span className="text-xs font-mono text-slate-500">
            Repo: https://github.com/shahakamal/sms · Port: 3100
          </span>
        </div>
        <p className="text-xs text-slate-600 leading-relaxed">
          If your VPS already hosts other websites on ports <span className="font-mono">80/443</span>, clone into{' '}
          <span className="font-mono text-slate-800">/opt/smsgateway</span>, bind to an unused local port like{' '}
          <span className="font-mono text-slate-800">3100</span>, and reverse-proxy from your existing Nginx/panel.
        </p>
        <div className="flex items-start justify-between gap-3 p-3.5 bg-slate-950 text-slate-100 rounded-lg">
          <pre className="text-xs font-mono overflow-x-auto leading-relaxed">
{`sudo mkdir -p /opt/smsgateway && cd /opt/smsgateway
git clone https://github.com/shahakamal/sms.git .
npm install --include=dev && npm run build
pm2 start ./node_modules/.bin/tsx --name sms-gateway -- server.ts && pm2 save`}
          </pre>
          <CopyButton
            text={`sudo mkdir -p /opt/smsgateway && cd /opt/smsgateway\ngit clone https://github.com/shahakamal/sms.git .\nnpm install --include=dev && npm run build\npm2 start ./node_modules/.bin/tsx --name sms-gateway -- server.ts && pm2 save`}
          />
        </div>
      </section>

      {/* Docker Configuration Files */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-center gap-2">
            <Server className="w-4 h-4 text-slate-500" />
            <h3 className="text-sm font-semibold text-slate-900">Deployment Configuration Files</h3>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
              {fileNames.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setActiveFile(name)}
                  className={`px-2.5 py-1 text-xs font-mono rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    activeFile === name
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {name}
                </button>
              ))}
            </div>
            {files[activeFile] && <CopyButton text={files[activeFile]} />}
          </div>
        </div>

        {loading ? (
          <div className="p-6 h-64 bg-slate-50 animate-pulse" />
        ) : (
          <pre className="p-5 bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto leading-relaxed max-h-[32rem]">
            {files[activeFile] ?? ''}
          </pre>
        )}
      </section>
    </div>
  );
}

import React, { useState } from 'react';
import {
  AlertCircle,
  Battery,
  BatteryCharging,
  BatteryLow,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Send,
  ShieldAlert,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { ChargingStatus, GatewayStatus, SmsStatus } from '../types.ts';

export function GatewayStatusLabel({ status }: { status: GatewayStatus }) {
  if (status === 'ONLINE') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
        <Wifi className="w-3.5 h-3.5 shrink-0" />
        <span>Online</span>
      </span>
    );
  }
  if (status === 'PENDING_APPROVAL') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
        <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
        <span>Pending Approval</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 whitespace-nowrap">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline</span>
    </span>
  );
}

export function BatteryStatus({
  batteryLevel,
  isCharging,
  chargingStatus,
  compact = false,
}: {
  batteryLevel: number | null;
  isCharging: boolean | null;
  chargingStatus?: ChargingStatus;
  compact?: boolean;
}) {
  if (batteryLevel === null) {
    return <span className="text-slate-400 text-xs">No battery telemetry</span>;
  }

  const pct = Math.max(0, Math.min(100, Math.round(batteryLevel)));
  const resolvedCharging =
    chargingStatus ??
    (isCharging === true ? 'CHARGING' : isCharging === false ? 'DISCHARGING' : 'UNKNOWN');

  const isLow = pct <= 20 && resolvedCharging !== 'CHARGING';
  const isMedium = pct > 20 && pct <= 50 && resolvedCharging !== 'CHARGING';

  const barColor =
    resolvedCharging === 'CHARGING'
      ? 'bg-emerald-600'
      : isLow
        ? 'bg-red-600'
        : isMedium
          ? 'bg-amber-500'
          : 'bg-slate-700';

  const textColor =
    resolvedCharging === 'CHARGING'
      ? 'text-emerald-700'
      : isLow
        ? 'text-red-700'
        : 'text-slate-700';

  const chargingText =
    resolvedCharging === 'CHARGING'
      ? 'Charging'
      : resolvedCharging === 'DISCHARGING'
        ? 'On battery'
        : 'Status unknown';

  const Icon =
    resolvedCharging === 'CHARGING'
      ? BatteryCharging
      : isLow
        ? BatteryLow
        : Battery;

  if (compact) {
    return (
      <span
        className={`inline-flex items-center gap-1.5 text-xs font-mono tabular-nums ${textColor}`}
        title={`${pct}% · ${chargingText}`}
      >
        <Icon className="w-3.5 h-3.5 shrink-0" />
        <span>{pct}%</span>
        <span className="font-sans text-[11px] text-slate-500">
          ({resolvedCharging === 'CHARGING' ? 'Charging' : 'Battery'})
        </span>
      </span>
    );
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <Icon className={`w-3.5 h-3.5 shrink-0 ${textColor}`} />
        <span className={`font-mono font-medium tabular-nums ${textColor}`}>{pct}%</span>
        <div
          className="w-12 h-1.5 bg-slate-200 rounded-full overflow-hidden shrink-0"
          aria-hidden="true"
        >
          <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
        </div>
      </div>
      <div className="text-[11px] text-slate-500">{chargingText}</div>
    </div>
  );
}

export function SmsStatusLabel({ status }: { status: SmsStatus }) {
  switch (status) {
    case 'DELIVERED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
          <span>Delivered</span>
        </span>
      );
    case 'SENT':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 whitespace-nowrap">
          <Send className="w-3.5 h-3.5 shrink-0" />
          <span>Sent</span>
        </span>
      );
    case 'DISPATCHED_TO_PHONE':
    case 'SENDING':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          <span>{status === 'SENDING' ? 'Sending' : 'Dispatched'}</span>
        </span>
      );
    case 'FAILED':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>Failed</span>
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 shrink-0" />
          <span>Pending</span>
        </span>
      );
  }
}

export function SignalBars({ bars }: { bars: number }) {
  const clamped = Math.max(0, Math.min(4, Math.round(bars)));
  return (
    <span
      className="inline-flex items-end gap-0.5 h-3.5"
      title={`Signal ${clamped}/4`}
      aria-label={`Signal ${clamped} of 4 bars`}
    >
      {[1, 2, 3, 4].map((level) => (
        <span
          key={level}
          className={`w-1 rounded-xs ${
            level <= clamped ? 'bg-slate-800' : 'bg-slate-200'
          }`}
          style={{ height: `${level * 3 + 2}px` }}
        />
      ))}
    </span>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors whitespace-nowrap shrink-0"
    >
      {copied ? (
        <>
          <Check className="w-3.5 h-3.5 text-emerald-700" />
          <span>Copied</span>
        </>
      ) : (
        <>
          <Copy className="w-3.5 h-3.5 text-slate-500" />
          <span>{label}</span>
        </>
      )}
    </button>
  );
}

import React, { useState } from 'react';
import { Bug, Check, Copy, Trash2, X } from 'lucide-react';
import { GeoFetchDebugEntry } from '../types/land';

interface GeoDebugLogOverlayProps {
  isOpen: boolean;
  logs: GeoFetchDebugEntry[];
  onClose: () => void;
  onClear: () => void;
}

export const GeoDebugLogOverlay: React.FC<GeoDebugLogOverlayProps> = ({
  isOpen,
  logs,
  onClose,
  onClear,
}) => {
  const [copied, setCopied] = useState(false);

  if (!isOpen) return null;

  const handleCopyAll = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(logs, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard write failure in restricted contexts
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="eporcha.tech Discovery Debug Log"
      className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-end sm:items-center justify-center p-2 sm:p-4"
    >
      <div className="w-full max-w-3xl max-h-[88vh] bg-slate-900 border border-amber-500/40 rounded-2xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-slate-800 bg-slate-950 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Bug className="w-4 h-4 text-amber-400 shrink-0" />
            <div>
              <h3 className="text-xs sm:text-sm font-semibold text-white">
                Debug Log — eporcha.tech Discovery Interceptor
              </h3>
              <p className="text-[11px] text-slate-400">
                Temporary overlay capturing raw HTTP status, headers, and response body on discovery failures ({logs.length} captured)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {logs.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={handleCopyAll}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-medium flex items-center gap-1"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="w-3.5 h-3.5 text-amber-400" />
                  )}
                  <span>{copied ? 'Copied' : 'Copy JSON'}</span>
                </button>
                <button
                  type="button"
                  onClick={onClear}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-medium flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5 text-rose-400" />
                  <span>Clear</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Debug Log"
              className="px-2.5 py-1.5 rounded-lg bg-amber-500/20 border border-amber-500/40 hover:bg-amber-500/30 text-amber-200 text-[11px] font-semibold flex items-center gap-1"
            >
              <X className="w-3.5 h-3.5" />
              <span>Close</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-3 sm:p-4 overflow-y-auto space-y-3 flex-1">
          {logs.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              No malformed or failed eporcha.tech discovery responses captured yet.
            </div>
          ) : (
            logs.map((entry) => (
              <div
                key={entry.id}
                className="rounded-xl bg-slate-950 border border-slate-800 p-3 space-y-2.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded bg-rose-500/15 border border-rose-500/30 text-rose-300 font-mono text-[10px] font-semibold">
                      HTTP {entry.httpStatus ?? 'ERR'}
                      {entry.statusText ? ` ${entry.statusText}` : ''}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-300 font-mono text-[10px]">
                      {entry.transport}
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-500 font-mono">
                    {entry.timestamp}
                  </span>
                </div>

                <div className="text-amber-300 font-medium break-words">
                  {entry.errorMessage}
                </div>

                <div className="space-y-1 text-[11px] font-mono text-slate-300 break-all">
                  <div>
                    <span className="text-slate-500">Target URL: </span>
                    {entry.targetUrl}
                  </div>
                  {entry.requestUrl !== entry.targetUrl && (
                    <div>
                      <span className="text-slate-500">Request URL: </span>
                      {entry.requestUrl}
                    </div>
                  )}
                  {entry.finalUrl && entry.finalUrl !== entry.targetUrl && (
                    <div>
                      <span className="text-slate-500">Final URL: </span>
                      {entry.finalUrl}
                    </div>
                  )}
                </div>

                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold mb-1">
                    Response Headers
                  </div>
                  <pre className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 text-[10px] font-mono text-emerald-300 overflow-x-auto max-h-36 whitespace-pre-wrap break-all">
                    {Object.keys(entry.headers).length > 0
                      ? JSON.stringify(entry.headers, null, 2)
                      : '(No response headers captured)'}
                  </pre>
                </div>

                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold mb-1">
                    Raw Response Body ({entry.rawBody.length} chars)
                  </div>
                  <pre className="p-2.5 rounded-lg bg-slate-900 border border-slate-800 text-[10px] font-mono text-slate-200 overflow-x-auto max-h-48 whitespace-pre-wrap break-all">
                    {entry.rawBody || '(Empty body)'}
                  </pre>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

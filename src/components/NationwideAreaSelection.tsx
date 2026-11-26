import React, { useState } from 'react';
import {
  ChevronDown,
  Loader2,
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  Bug,
} from 'lucide-react';
import { UseCascadingGeoReturn } from '../hooks/useCascadingGeo';
import { GeoDebugLogOverlay } from './GeoDebugLogOverlay';

interface CascadingDropdownProps {
  label: string;
  options: Array<{ id: string; nameEn: string; nameBn: string }>;
  selectedId: string | null;
  onIdSelected: (id: string) => void;
  isEnabled: boolean;
  isLoading?: boolean;
}

const CascadingDropdown: React.FC<CascadingDropdownProps> = ({
  label,
  options,
  selectedId,
  onIdSelected,
  isEnabled,
  isLoading,
}) => {
  const [expanded, setExpanded] = useState(false);
  const selected = options.find(o => o.id === selectedId);

  return (
    <div className="relative w-full">
      <label className="block text-xs text-slate-400 mb-1">{label}</label>
      <button
        type="button"
        onClick={() => isEnabled && !isLoading && setExpanded(!expanded)}
        disabled={!isEnabled || isLoading}
        className={`w-full px-3 py-2.5 rounded-lg bg-slate-950 border ${
          isEnabled ? 'border-slate-800' : 'border-slate-900 opacity-50'
        } text-xs text-white text-left flex justify-between items-center focus:outline-none focus:border-emerald-500`}
      >
        <span className="truncate">
          {isLoading ? (
            <span className="flex items-center gap-2">
              <Loader2 className="w-3 h-3 animate-spin" /> Fetching...
            </span>
          ) : (
            selected ? `${selected.nameBn} (${selected.nameEn})` : 'Select...'
          )}
        </span>
        <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
      </button>

      {expanded && isEnabled && (
        <div className="absolute z-50 w-full mt-1 bg-slate-950 border border-slate-800 rounded-lg shadow-xl max-h-60 overflow-y-auto">
          {options.length === 0 ? (
            <div className="px-3 py-4 text-center text-xs text-slate-500">
              No options available.
            </div>
          ) : (
            options.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => {
                  onIdSelected(option.id);
                  setExpanded(false);
                }}
                className="w-full px-3 py-2 text-left text-xs text-white hover:bg-slate-800 flex flex-col"
              >
                <span className="font-bn">{option.nameBn}</span>
                <span className="text-[10px] text-slate-400">{option.nameEn}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};

interface NationwideAreaSelectionProps {
  geo: UseCascadingGeoReturn;
}

export const NationwideAreaSelection: React.FC<NationwideAreaSelectionProps> = ({ geo }) => {
  const [isDebugInfoExpanded, setIsDebugInfoExpanded] = useState(false);

  const isFailureOrEmpty =
    geo.geoSourceStatus === 'FAILED' ||
    geo.geoSourceStatus === 'NOT_FOUND' ||
    geo.mouzaLoadState.status === 'ERROR' ||
    Boolean(geo.discoveryStatus?.includes('No') || geo.discoveryStatus?.includes('Failed'));

  const sourceBadgeLabel =
    geo.geoSourceStatus === 'LIVE_SOURCE'
      ? 'Live Portal Source'
      : geo.geoSourceStatus === 'LOCAL_DATASET'
      ? 'Local Dataset'
      : geo.geoSourceStatus === 'CACHED'
      ? 'Offline Cache'
      : geo.geoSourceStatus === 'FAILED'
      ? 'Discovery Failed'
      : geo.geoSourceStatus === 'NOT_FOUND'
      ? 'Not Found'
      : 'Ready';

  return (
    <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-white">Nationwide Geographic Selection</h2>
          <p className="text-[11px] text-slate-400 mt-0.5">
            Administrative Hierarchy Discovery (Division → District → Upazila → Mouza)
          </p>
        </div>
        <div className="flex items-center gap-2">
          {geo.debugLogs.length > 0 && (
            <button
              type="button"
              onClick={() => geo.setIsDebugOverlayOpen(true)}
              className="px-2.5 py-1 rounded bg-amber-500/15 border border-amber-500/40 text-[10px] font-semibold text-amber-300 hover:bg-amber-500/25 flex items-center gap-1"
            >
              <Bug className="w-3 h-3" />
              <span>Debug Log ({geo.debugLogs.length})</span>
            </button>
          )}
          {geo.isDiscovering ? (
            <div className="flex items-center gap-2 px-2.5 py-1 rounded bg-emerald-500/10 border border-emerald-500/20 text-[10px] text-emerald-400 font-medium">
              <Loader2 className="w-3 h-3 animate-spin" />
              Querying Portal
            </div>
          ) : (
            <div
              className={`px-2.5 py-1 rounded border text-[10px] font-semibold ${
                geo.geoSourceStatus === 'LIVE_SOURCE'
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : geo.geoSourceStatus === 'CACHED'
                  ? 'bg-cyan-500/10 border-cyan-500/30 text-cyan-300'
                  : geo.geoSourceStatus === 'FAILED' || geo.geoSourceStatus === 'NOT_FOUND'
                  ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                  : 'bg-slate-800 border-slate-700 text-slate-300'
              }`}
            >
              {sourceBadgeLabel}
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <CascadingDropdown
          label={`১. বিভাগ (Division — ${geo.divisions.length})`}
          options={geo.divisions}
          selectedId={geo.selectedDivisionId}
          onIdSelected={geo.setSelectedDivisionId}
          isEnabled={!geo.isDiscovering}
        />

        <CascadingDropdown
          label={`২. জেলা (District — ${geo.districts.length})`}
          options={geo.districts}
          selectedId={geo.selectedDistrictId}
          onIdSelected={geo.setSelectedDistrictId}
          isEnabled={!!geo.selectedDivisionId && !geo.isDiscovering}
          isLoading={geo.isDiscovering && !!geo.selectedDivisionId && !geo.selectedDistrictId}
        />

        <CascadingDropdown
          label={`৩. উপজেলা (Upazila — ${geo.upazilas.length} Available)`}
          options={geo.upazilas}
          selectedId={geo.selectedUpazilaId}
          onIdSelected={geo.setSelectedUpazilaId}
          isEnabled={!!geo.selectedDistrictId && !geo.isDiscovering}
          isLoading={geo.isDiscovering}
        />
      </div>

      {geo.discoveryStatus && (
        <div className={`p-3 rounded-lg border flex items-start gap-3 ${
          isFailureOrEmpty
            ? 'bg-amber-500/10 border-amber-500/20 text-amber-200'
            : geo.isDiscovering
            ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
            : 'bg-slate-950 border-slate-800 text-slate-200'
        }`}>
          {geo.isDiscovering ? (
            <Loader2 className="w-4 h-4 mt-0.5 shrink-0 animate-spin text-emerald-400" />
          ) : isFailureOrEmpty ? (
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-amber-400" />
          ) : (
            <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-400" />
          )}
          <div className="flex-1 min-w-0">
            <p className="text-xs font-medium">{geo.discoveryStatus}</p>
            {(isFailureOrEmpty || geo.discoveryError) && (
              <div className="mt-2 space-y-2">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={geo.retryDiscovery}
                    className="text-[10px] font-bold text-amber-400 flex items-center gap-1 hover:underline"
                  >
                    <RefreshCw className="w-3 h-3" /> Retry
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsDebugInfoExpanded((prev) => !prev)}
                    className="px-2 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] font-semibold text-slate-200 hover:border-amber-500/40 flex items-center gap-1"
                  >
                    <Bug className="w-3 h-3 text-amber-400" />
                    <span>{isDebugInfoExpanded ? 'Hide Debug Info' : 'Debug Info'}</span>
                  </button>
                  {geo.debugLogs.length > 0 && (
                    <button
                      type="button"
                      onClick={() => geo.setIsDebugOverlayOpen(true)}
                      className="text-[10px] font-bold text-rose-300 flex items-center gap-1 hover:underline"
                    >
                      <Bug className="w-3 h-3" /> Raw Response Log ({geo.debugLogs.length})
                    </button>
                  )}
                </div>

                {isDebugInfoExpanded && (
                  <div className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 text-[10px] font-mono text-slate-300 space-y-1 break-all">
                    <div>
                      <span className="text-slate-500">State: </span>
                      {geo.mouzaLoadState.status} ({geo.geoSourceStatus || 'NONE'})
                    </div>
                    <div>
                      <span className="text-slate-500">Upazila ID: </span>
                      {geo.selectedUpazilaId || 'none'}
                      {geo.mouzaLoadState.status === 'ERROR' || geo.mouzaLoadState.status === 'SUCCESS'
                        ? ` · BBS: ${geo.mouzaLoadState.districtBbs || '?'}/${geo.mouzaLoadState.upazilaBbs || '?'}`
                        : ''}
                    </div>
                    {geo.mouzaLoadState.status === 'ERROR' && (
                      <>
                        <div>
                          <span className="text-slate-500">HTTP Status: </span>
                          {geo.mouzaLoadState.httpCode ?? 'N/A (Network/Local)'}
                        </div>
                        <div>
                          <span className="text-slate-500">Endpoint/Path: </span>
                          {geo.mouzaLoadState.endpointOrAssetPath}
                        </div>
                        <div className="text-amber-300">
                          <span className="text-slate-500">Detail: </span>
                          {geo.mouzaLoadState.rawMessage}
                        </div>
                      </>
                    )}
                    {geo.discoveryError && geo.mouzaLoadState.status !== 'ERROR' && (
                      <div className="text-amber-300">
                        <span className="text-slate-500">Warning: </span>
                        {geo.discoveryError}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {geo.activeUpazila && !geo.isDiscovering && (
        <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-400 font-bold">
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {geo.upazilas.length} Upazilas · {geo.totalMouzasCount} Mouzas ({sourceBadgeLabel})
                </span>
                <span className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20 text-[10px] text-emerald-300">
                  {geo.selectedCount} Selected
                </span>
              </div>
              <div className="text-[11px] text-slate-400 font-mono-tabular">
                District: {geo.activeDistrict?.nameEn} ({geo.upazilas.length} Upazilas) · Upazila: {geo.activeUpazila.nameEn} ({geo.activeUpazila.nameBn})
              </div>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={geo.deselectAll}
                className="px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-[10px] text-slate-400 hover:text-white"
              >
                Deselect All
              </button>
              <button
                type="button"
                onClick={geo.selectAllMouzas}
                className="px-3 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/30 text-[10px] text-emerald-400 font-bold hover:bg-emerald-600/30"
              >
                Select All Mouzas ({geo.totalMouzasCount})
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-900 text-[10px] text-slate-400 font-mono-tabular">
             <div className="flex items-center gap-3">
                <span className="text-emerald-400 font-semibold">Source: {sourceBadgeLabel}</span>
                <span>•</span>
                <span>Portal: eporcha.tech</span>
                <span>•</span>
                <span>Upazila: {geo.activeUpazila.nameEn}</span>
             </div>
             <div className="text-slate-500">
                {geo.selectedCount} of {geo.totalMouzasCount} Mouzas Selected
             </div>
          </div>
        </div>
      )}

      <GeoDebugLogOverlay
        isOpen={geo.isDebugOverlayOpen}
        logs={geo.debugLogs}
        onClose={() => geo.setIsDebugOverlayOpen(false)}
        onClear={geo.clearDebugLogs}
      />
    </div>
  );
};

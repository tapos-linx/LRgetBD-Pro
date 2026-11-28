import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DistrictNode,
  DivisionNode,
  GeoFetchDebugEntry,
  GeoSourceStatus,
  MouzaLoadState,
  MouzaNode,
  UpazilaNode,
} from '../types/land';
import { BANGLADESH_NATIONWIDE_HIERARCHY } from '../data/bangladeshNationwideHierarchy';
import { geoDiscovery } from '../services/geoDiscoveryService';

function extractUrlFromFetchInput(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.toString();
  if (typeof Request !== 'undefined' && input instanceof Request) return input.url;
  return String((input as { url?: unknown })?.url || input || '');
}

function resolveTargetPortalUrl(requestUrl: string): string {
  try {
    if (requestUrl.includes('/api/eporcha-proxy')) {
      const parsed = new URL(requestUrl, 'https://localhost');
      const target = parsed.searchParams.get('url');
      if (target) {
        try {
          return decodeURIComponent(target);
        } catch {
          return target;
        }
      }
    }
  } catch {
    // Fall back to raw requestUrl
  }
  return requestUrl;
}

function readHeadersMap(headers?: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    if (headers && typeof headers.entries === 'function') {
      for (const [k, v] of headers.entries()) {
        out[k] = v;
      }
    }
  } catch {
    // Ignore header iteration failures
  }
  return out;
}

/**
 * Intercepts fetch() calls targeting eporcha.tech (directly or via /api/eporcha-proxy).
 * If HTTP fails or response body is empty, HTML, or malformed JSON, captures raw body,
 * headers, and status code without disturbing the response stream consumed by callers.
 */
export function installEporchaFetchInterceptor(
  onErrorEntry: (entry: GeoFetchDebugEntry) => void
): () => void {
  if (typeof globalThis === 'undefined' || typeof globalThis.fetch !== 'function') {
    return () => {};
  }

  const originalFetch = globalThis.fetch;

  const interceptedFetch: typeof globalThis.fetch = async (
    input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const requestUrl = extractUrlFromFetchInput(input);
    const isEporchaTarget =
      requestUrl.includes('eporcha.tech') || requestUrl.includes('/api/eporcha-proxy');

    if (!isEporchaTarget) {
      return originalFetch.call(globalThis, input, init);
    }

    const targetUrl = resolveTargetPortalUrl(requestUrl);
    const transport: GeoFetchDebugEntry['transport'] = requestUrl.includes('/api/eporcha-proxy')
      ? 'FETCH_PROXY'
      : 'FETCH_DIRECT';

    let response: Response;
    try {
      response = await originalFetch.call(globalThis, input, init);
    } catch (err) {
      onErrorEntry({
        id: `dbg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toISOString(),
        transport,
        targetUrl,
        requestUrl,
        httpStatus: 0,
        headers: {},
        rawBody: '',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }

    try {
      const cloned =
        typeof (response as { clone?: unknown }).clone === 'function'
          ? response.clone()
          : null;
      const headers = readHeadersMap(response.headers);

      if (cloned && typeof cloned.text === 'function') {
        const rawText = await cloned.text();
        const trimmed = rawText.trim();
        const lower = trimmed.toLowerCase();
        const rawBody =
          rawText.length > 4000 ? `${rawText.slice(0, 4000)}\n... [truncated]` : rawText;

        let detectedError: string | null = null;
        if (!response.ok) {
          detectedError = `Upstream HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`;
        } else if (!trimmed) {
          detectedError = 'Empty upstream response body';
        } else if (trimmed.startsWith('<') || lower.startsWith('<!doctype')) {
          const nextDataMatch = trimmed.match(
            /<script\b[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
          );
          let hasValidNextData = false;
          if (nextDataMatch && nextDataMatch[1]) {
            try {
              const parsed = JSON.parse(nextDataMatch[1]);
              const extracted = parsed?.props?.pageProps ?? parsed;
              if (extracted && (typeof extracted !== 'object' || Object.keys(extracted).length > 0)) {
                hasValidNextData = true;
              }
            } catch {
              // Ignore parse error and proceed to error classification
            }
          }

          if (!hasValidNextData) {
            const isCloudflareOrChallenge =
              lower.includes('cf-browser-verification') ||
              lower.includes('cloudflare') ||
              lower.includes('challenge') ||
              lower.includes('just a moment') ||
              lower.includes('ddos-guard') ||
              lower.includes('ray id:') ||
              response.status === 403 ||
              response.status === 429;
            detectedError = isCloudflareOrChallenge
              ? 'Upstream response is HTML instead of JSON (Rate Limited / Cloudflare Challenge)'
              : 'Upstream response is HTML instead of JSON (Invalid Query / HTML Fallback)';
          }
        } else {
          try {
            JSON.parse(trimmed);
          } catch (parseErr) {
            detectedError = `Malformed JSON response: ${
              parseErr instanceof Error ? parseErr.message : String(parseErr)
            }`;
          }
        }

        if (detectedError) {
          onErrorEntry({
            id: `dbg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            timestamp: new Date().toISOString(),
            transport,
            targetUrl,
            requestUrl,
            finalUrl: response.url || undefined,
            httpStatus: response.status,
            statusText: response.statusText || undefined,
            headers,
            rawBody,
            errorMessage: detectedError,
          });
        }
      } else if (!response.ok) {
        onErrorEntry({
          id: `dbg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          timestamp: new Date().toISOString(),
          transport,
          targetUrl,
          requestUrl,
          finalUrl: response.url || undefined,
          httpStatus: response.status,
          statusText: response.statusText || undefined,
          headers,
          rawBody: '',
          errorMessage: `Upstream HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`,
        });
      }
    } catch {
      // Never let interceptor inspection break caller flow
    }

    return response;
  };

  const ownDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');

  try {
    if (ownDescriptor && 'value' in ownDescriptor && ownDescriptor.writable) {
      globalThis.fetch = interceptedFetch;
      return () => {
        try {
          if (globalThis.fetch === interceptedFetch) {
            globalThis.fetch = originalFetch;
          }
        } catch {
          // Ignore restore errors
        }
      };
    }

    if (!ownDescriptor || ownDescriptor.configurable) {
      Object.defineProperty(globalThis, 'fetch', {
        value: interceptedFetch,
        configurable: true,
        writable: true,
        enumerable: ownDescriptor?.enumerable ?? true,
      });
      return () => {
        try {
          if (globalThis.fetch !== interceptedFetch) return;
          if (ownDescriptor) {
            Object.defineProperty(globalThis, 'fetch', ownDescriptor);
          } else {
            delete (globalThis as Record<string, unknown>).fetch;
          }
        } catch {
          // Ignore restore errors
        }
      };
    }
  } catch {
    // Locked/getter-only Window.fetch cannot be overridden; fall back safely to geoDiscovery.onDebugError
  }

  return () => {};
}

export interface UseCascadingGeoReturn {
  // Cascading Selection State
  selectedDivisionId: string | null;
  selectedDistrictId: string | null;
  selectedUpazilaId: string | null;
  selectedUnion: string;
  mouzaSearch: string;
  selectedMouzaIds: string[];
  customMouzasByUpazila: Record<string, MouzaNode[]>;

  // Data Lists
  divisions: DivisionNode[];
  districts: DistrictNode[];
  upazilas: UpazilaNode[];
  allMouzasForUpazila: MouzaNode[];

  // Status
  isDiscovering: boolean;
  discoveryStatus: string | null;
  geoSourceStatus: GeoSourceStatus | null;
  discoveryError: string | null;
  mouzaLoadState: MouzaLoadState;

  // Temporary Discovery Debug Log Interceptor Overlay
  debugLogs: GeoFetchDebugEntry[];
  isDebugOverlayOpen: boolean;
  setIsDebugOverlayOpen: (open: boolean) => void;
  clearDebugLogs: () => void;

  // Active Hierarchy Nodes
  activeDivision: DivisionNode | null;
  activeDistrict: DistrictNode | null;
  activeUpazila: UpazilaNode | null;
  availableUnions: string[];
  visibleMouzas: MouzaNode[];
  areAllMouzasSelected: boolean;
  selectedCount: number;
  totalMouzasCount: number;

  // Actions
  setSelectedDivisionId: (divId: string | null) => Promise<void>;
  setSelectedDistrictId: (distId: string | null) => Promise<void>;
  setSelectedUpazilaId: (upzId: string | null) => Promise<void>;
  setSelectedUnion: (union: string) => void;
  setMouzaSearch: (search: string) => void;
  setSelectedMouzaIds: React.Dispatch<React.SetStateAction<string[]>>;

  // Fast Batch Controls
  selectAllMouzas: () => void;
  selectAll100Percent: () => void;
  deselectAll: () => void;
  invertSelection: () => void;
  toggleMouza: (mouzaId: string) => void;
  selectUnionOnly: (unionName: string) => void;
  addCustomMouza: (mouzaInput: Omit<MouzaNode, 'id'>) => MouzaNode | null;
  importCustomMouzasJsonOrCsv: (rawText: string) => number;

  // Discovery Trigger
  retryDiscovery: () => void;
}

export function useCascadingGeo(): UseCascadingGeoReturn {
  const divisions = BANGLADESH_NATIONWIDE_HIERARCHY;
  const initialDivision = divisions[0] || null;
  const initialDistrict = initialDivision?.districts[0] || null;
  const initialUpazila = initialDistrict?.upazilas[0] || null;
  const initialMouzas = initialUpazila ? [...initialUpazila.mouzas] : [];

  const [selectedDivisionId, setSelectedDivisionIdState] = useState<string | null>(
    initialDivision?.id || null
  );
  const [selectedDistrictId, setSelectedDistrictIdState] = useState<string | null>(
    initialDistrict?.id || null
  );
  const [selectedUpazilaId, setSelectedUpazilaIdState] = useState<string | null>(
    initialUpazila?.id || null
  );
  const [selectedUnion, setSelectedUnion] = useState<string>('ALL');
  const [mouzaSearch, setMouzaSearch] = useState<string>('');
  const [customMouzasByUpazila, setCustomMouzasByUpazila] = useState<
    Record<string, MouzaNode[]>
  >({});

  const [districts, setDistricts] = useState<DistrictNode[]>(
    initialDivision ? [...initialDivision.districts] : []
  );
  const [upazilas, setUpazilas] = useState<UpazilaNode[]>(
    initialDistrict ? [...initialDistrict.upazilas] : []
  );
  const [mouzas, setMouzas] = useState<MouzaNode[]>(initialMouzas);

  // Initialize selectedMouzaIds with ALL Mouza IDs of the initial Upazila (no slice or cap)
  const [selectedMouzaIds, setSelectedMouzaIds] = useState<string[]>(() =>
    initialMouzas.map((m) => m.id)
  );

  const [isDiscovering, setIsDiscovering] = useState(false);
  const [discoveryStatus, setDiscoveryStatus] = useState<string | null>(
    initialMouzas.length > 0
      ? `Loaded ${initialMouzas.length} Mouzas for ${initialUpazila?.nameEn || 'Nabinagar'} (Local Dataset).`
      : null
  );
  const [geoSourceStatus, setGeoSourceStatus] = useState<GeoSourceStatus | null>(
    initialMouzas.length > 0 ? 'LOCAL_DATASET' : null
  );
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [mouzaLoadState, setMouzaLoadState] = useState<MouzaLoadState>(() =>
    initialMouzas.length > 0 && initialUpazila
      ? {
          status: 'SUCCESS',
          items: initialMouzas,
          source: 'LOCAL_DATASET',
          upazilaId: initialUpazila.id,
          endpointOrAssetPath: 'bundled://bangladeshNationwideHierarchy#nabinagar-176',
          retrievedAt: new Date().toISOString(),
        }
      : { status: 'IDLE' }
  );
  const [debugLogs, setDebugLogs] = useState<GeoFetchDebugEntry[]>([]);
  const [isDebugOverlayOpen, setIsDebugOverlayOpen] = useState(false);
  const upazilaRequestSeqRef = useRef(0);

  const appendDebugLog = useCallback((entry: GeoFetchDebugEntry) => {
    setDebugLogs((prev) => {
      const recentDup = prev[0];
      if (
        recentDup &&
        recentDup.targetUrl === entry.targetUrl &&
        recentDup.httpStatus === entry.httpStatus &&
        recentDup.errorMessage === entry.errorMessage &&
        Math.abs(Date.parse(entry.timestamp) - Date.parse(recentDup.timestamp)) < 1500
      ) {
        return prev;
      }
      return [entry, ...prev].slice(0, 20);
    });
    setIsDebugOverlayOpen(true);
  }, []);

  const clearDebugLogs = useCallback(() => {
    setDebugLogs([]);
  }, []);

  useEffect(() => {
    const restoreFetch = installEporchaFetchInterceptor(appendDebugLog);
    const unsubscribeNative = geoDiscovery.onDebugError(appendDebugLog);
    return () => {
      restoreFetch();
      unsubscribeNative();
    };
  }, [appendDebugLog]);

  // Active Division
  const activeDivision = useMemo(() => {
    return divisions.find((d) => d.id === selectedDivisionId) || null;
  }, [selectedDivisionId, divisions]);

  // Active District
  const activeDistrict = useMemo(() => {
    return districts.find((d) => d.id === selectedDistrictId) || null;
  }, [selectedDistrictId, districts]);

  // Active Upazila
  const activeUpazila = useMemo(() => {
    return upazilas.find((u) => u.id === selectedUpazilaId) || null;
  }, [selectedUpazilaId, upazilas]);

  // Combined Mouzas for the active Upazila (full discovered list + any custom Mouzas, zero slice/length cap)
  const allMouzasForUpazila = useMemo(() => {
    if (!selectedUpazilaId) return mouzas;
    const customList = customMouzasByUpazila[selectedUpazilaId] || [];
    if (customList.length === 0) return mouzas;
    const existingIds = new Set(mouzas.map((m) => m.id));
    return [
      ...mouzas,
      ...customList.filter((cm) => !existingIds.has(cm.id)),
    ];
  }, [mouzas, customMouzasByUpazila, selectedUpazilaId]);

  // Available Unions
  const availableUnions = useMemo(() => {
    const set = new Set<string>();
    for (const m of allMouzasForUpazila) {
      if (m.unionNameEn) set.add(m.unionNameEn);
    }
    return Array.from(set).sort();
  }, [allMouzasForUpazila]);

  // Filtered Mouzas by Union (only for optional union filtering in view)
  const unionFilteredMouzas = useMemo(() => {
    if (selectedUnion === 'ALL') return allMouzasForUpazila;
    return allMouzasForUpazila.filter((m) => m.unionNameEn === selectedUnion);
  }, [allMouzasForUpazila, selectedUnion]);

  // Helper to build deduplicated Mouza list and IDs without any slice or length limit
  const buildFullMouzaSelection = useCallback(
    (rawList: MouzaNode[], upzId: string) => {
      const fullMouzaList: MouzaNode[] = [];
      const allMouzaIds: string[] = [];
      const seenIds = new Set<string>();

      for (const mouza of rawList) {
        if (!seenIds.has(mouza.id)) {
          seenIds.add(mouza.id);
          fullMouzaList.push(mouza);
          allMouzaIds.push(mouza.id);
        }
      }

      const customList = customMouzasByUpazila[upzId] || [];
      for (const customMouza of customList) {
        if (!seenIds.has(customMouza.id)) {
          seenIds.add(customMouza.id);
          fullMouzaList.push(customMouza);
          allMouzaIds.push(customMouza.id);
        }
      }

      return { fullMouzaList, allMouzaIds };
    },
    [customMouzasByUpazila]
  );

  // 1. Upazila Selection Handler — Fetches ALL Mouzas from eporcha.tech URL, shows the count, and auto-selects 100% of discovered Mouzas
  const handleUpazilaChange = useCallback(
    async (
      upzId: string | null,
      overrideDistrictId?: string | null,
      upazilaCountFromUrl?: number,
      overrideUpazilaList?: UpazilaNode[]
    ) => {
      setSelectedUpazilaIdState(upzId);
      setSelectedUnion('ALL');
      setMouzaSearch('');

      if (!upzId) {
        setMouzas([]);
        setSelectedMouzaIds([]);
        setDiscoveryStatus(null);
        setGeoSourceStatus(null);
        setDiscoveryError(null);
        setMouzaLoadState({ status: 'IDLE' });
        return;
      }

      const effectiveDistrictId =
        overrideDistrictId !== undefined ? overrideDistrictId : selectedDistrictId;
      const candidateUpazilas = overrideUpazilaList || upazilas;

      // Check if authoritative in-memory record has mouzas (e.g., Nabinagar 176 verified Mouzas)
      let authUpz: UpazilaNode | null =
        candidateUpazilas.find((u) => u.id === upzId) || null;
      if (!authUpz) {
        for (const div of divisions) {
          for (const dist of div.districts) {
            const match = dist.upazilas.find((u) => u.id === upzId);
            if (match) {
              authUpz = match;
              break;
            }
          }
          if (authUpz) break;
        }
      }

      const upzName = authUpz?.nameEn || upzId.replace(/^upz-/, '');
      const upzPrefix =
        upazilaCountFromUrl !== undefined
          ? `Found ${upazilaCountFromUrl} Upazilas in URL · `
          : '';

      if (authUpz && authUpz.mouzas.length > 0) {
        const { fullMouzaList, allMouzaIds } = buildFullMouzaSelection(
          authUpz.mouzas,
          upzId
        );
        setMouzas(fullMouzaList);
        setSelectedMouzaIds(allMouzaIds);
        setGeoSourceStatus('LOCAL_DATASET');
        setDiscoveryError(null);
        setMouzaLoadState({
          status: 'SUCCESS',
          items: fullMouzaList,
          source: 'LOCAL_DATASET',
          upazilaId: upzId,
          upazilaBbs: authUpz.bbsCode,
          districtBbs: authUpz.districtBbsCode,
          endpointOrAssetPath: 'bundled://bangladeshNationwideHierarchy',
          retrievedAt: new Date().toISOString(),
        });
        setDiscoveryStatus(
          `${upzPrefix}Loaded ${fullMouzaList.length} Mouzas for ${upzName} (Local Dataset). Selected ${allMouzaIds.length} Mouzas (100%).`
        );
        setIsDiscovering(false);
        return;
      }

      const requestSeq = ++upazilaRequestSeqRef.current;

      setIsDiscovering(true);
      setDiscoveryError(null);
      setMouzaLoadState({
        status: 'LOADING',
        upazilaId: upzId,
        districtId: effectiveDistrictId,
      });
      setDiscoveryStatus(
        `${upzPrefix}Querying eporcha.tech API for Mouzas in ${upzName}...`
      );

      try {
        const summary = await geoDiscovery.queryMouzasFromPortalUrl(
          upzId,
          effectiveDistrictId,
          authUpz?.bbsCode && authUpz?.districtBbsCode
            ? {
                bbsCode: authUpz.bbsCode,
                districtBbsCode: authUpz.districtBbsCode,
              }
            : undefined
        );
        if (requestSeq !== upazilaRequestSeqRef.current) return;

        const { fullMouzaList, allMouzaIds } = buildFullMouzaSelection(
          summary.mouzas,
          upzId
        );

        setMouzas(fullMouzaList);
        // Auto-select ALL discovered Mouza IDs (100%)
        setSelectedMouzaIds(allMouzaIds);
        setGeoSourceStatus(summary.sourceStatus);
        setDiscoveryError(summary.errorMessage || null);

        if (summary.debugDiagnostic) {
          appendDebugLog(summary.debugDiagnostic);
        }

        if (summary.sourceStatus === 'FAILED' || summary.totalFound === 0) {
          setMouzaLoadState({
            status: 'ERROR',
            upazilaId: upzId,
            upazilaBbs: summary.bbsCode || authUpz?.bbsCode,
            districtBbs: summary.districtBbsCode || authUpz?.districtBbsCode,
            httpCode: summary.httpStatus ?? summary.debugDiagnostic?.httpStatus ?? null,
            endpointOrAssetPath: summary.portalUrl || 'eporcha.tech/api/dlrms/mouzas/jl-numbers',
            rawMessage: summary.errorMessage || `No Mouza records found for ${upzName}.`,
          });
        } else {
          setMouzaLoadState({
            status: 'SUCCESS',
            items: fullMouzaList,
            source: summary.sourceStatus,
            upazilaId: upzId,
            upazilaBbs: summary.bbsCode || authUpz?.bbsCode,
            districtBbs: summary.districtBbsCode || authUpz?.districtBbsCode,
            endpointOrAssetPath: summary.portalUrl,
            retrievedAt: summary.retrievedAt,
          });
        }

        if (summary.sourceStatus === 'FAILED') {
          setDiscoveryStatus(
            `${upzPrefix}Discovery failed for ${upzName}: ${summary.errorMessage || 'Unable to query upstream source.'}`
          );
        } else if (summary.totalFound > 0) {
          const sourceLabel =
            summary.sourceStatus === 'CACHED'
              ? 'Offline Cache'
              : summary.isLive
              ? 'Live Portal Source'
              : 'Local Dataset';
          setDiscoveryStatus(
            `${upzPrefix}Found ${summary.totalFound} Mouzas for ${summary.upazilaNameEn || upzName} (${sourceLabel}). Selected ${allMouzaIds.length} Mouzas (100%).`
          );
        } else {
          setDiscoveryStatus(
            `${upzPrefix}No Mouza records found for ${upzName}.`
          );
        }
      } catch (err) {
        if (requestSeq !== upazilaRequestSeqRef.current) return;
        const msg = err instanceof Error ? err.message : String(err);
        console.error('Mouza URL Discovery Failed:', err);
        setGeoSourceStatus('FAILED');
        setDiscoveryError(msg);
        setMouzaLoadState({
          status: 'ERROR',
          upazilaId: upzId,
          upazilaBbs: authUpz?.bbsCode,
          districtBbs: authUpz?.districtBbsCode,
          httpCode: null,
          endpointOrAssetPath: 'eporcha.tech/api/dlrms/mouzas/jl-numbers',
          rawMessage: msg,
        });
        setDiscoveryStatus(`Failed to fetch Mouzas for ${upzName}: ${msg}`);
      } finally {
        if (requestSeq === upazilaRequestSeqRef.current) {
          setIsDiscovering(false);
        }
      }
    },
    [upazilas, divisions, selectedDistrictId, buildFullMouzaSelection, appendDebugLog]
  );

  // 2. District Selection Handler — First fetches ALL Upazilas for the District from URL, populates the cascading menu, then fetches Mouzas for the first Upazila
  const handleDistrictChange = useCallback(
    async (distId: string | null) => {
      setSelectedDistrictIdState(distId);
      setSelectedUnion('ALL');
      setMouzaSearch('');

      if (!distId) {
        setSelectedUpazilaIdState(null);
        setUpazilas([]);
        setMouzas([]);
        setSelectedMouzaIds([]);
        setDiscoveryStatus(null);
        setGeoSourceStatus(null);
        setDiscoveryError(null);
        return;
      }

      let authDist: DistrictNode | null =
        districts.find((d) => d.id === distId) || null;
      if (!authDist) {
        for (const div of divisions) {
          const match = div.districts.find((d) => d.id === distId);
          if (match) {
            authDist = match;
            break;
          }
        }
      }

      const distName = authDist?.nameEn || distId.replace(/^dist-/, '');

      setIsDiscovering(true);
      setDiscoveryError(null);
      setDiscoveryStatus(
        `Querying eporcha.tech API for all Upazilas in ${distName} District...`
      );

      try {
        const upzSummary = await geoDiscovery.queryUpazilasFromPortalUrl(distId);
        const discoveredUpazilas = upzSummary.upazilas;

        if (upzSummary.debugDiagnostic) {
          appendDebugLog(upzSummary.debugDiagnostic);
        }

        setUpazilas(discoveredUpazilas);
        setGeoSourceStatus(upzSummary.sourceStatus);
        setDiscoveryError(upzSummary.errorMessage || null);

        if (discoveredUpazilas.length > 0) {
          const firstUpz = discoveredUpazilas[0];
          setSelectedUpazilaIdState(firstUpz.id);
          await handleUpazilaChange(
            firstUpz.id,
            distId,
            upzSummary.totalFound,
            discoveredUpazilas
          );
        } else {
          setSelectedUpazilaIdState(null);
          setMouzas([]);
          setSelectedMouzaIds([]);
          setDiscoveryStatus(
            upzSummary.errorMessage ||
              `No upazilas found for ${distName} District.`
          );
          setIsDiscovering(false);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('Upazila URL Discovery Failed:', err);
        setGeoSourceStatus('FAILED');
        setDiscoveryError(msg);
        setDiscoveryStatus(`Failed to fetch Upazilas for ${distName}: ${msg}`);
        setIsDiscovering(false);
      }
    },
    [districts, divisions, handleUpazilaChange, appendDebugLog]
  );

  // 3. Division Selection Handler — Cascades down to first District and triggers District -> Upazila -> Mouza URL discovery
  const handleDivisionChange = useCallback(
    async (divId: string | null) => {
      setSelectedDivisionIdState(divId);
      setSelectedUnion('ALL');
      setMouzaSearch('');

      if (!divId) {
        setSelectedDistrictIdState(null);
        setSelectedUpazilaIdState(null);
        setDistricts([]);
        setUpazilas([]);
        setMouzas([]);
        setSelectedMouzaIds([]);
        setDiscoveryStatus(null);
        setGeoSourceStatus(null);
        setDiscoveryError(null);
        return;
      }

      const authDiv = divisions.find((d) => d.id === divId) || null;
      if (authDiv && authDiv.districts.length > 0) {
        const nextDistricts = [...authDiv.districts];
        const firstDist = nextDistricts[0];
        setDistricts(nextDistricts);
        if (firstDist) {
          await handleDistrictChange(firstDist.id);
          return;
        }
      }

      setIsDiscovering(true);
      setDiscoveryStatus('Fetching districts from portal...');
      const discoveredDistricts = await geoDiscovery.discoverDistricts(divId);
      setDistricts(discoveredDistricts);
      setIsDiscovering(false);
      if (discoveredDistricts.length > 0) {
        await handleDistrictChange(discoveredDistricts[0].id);
      } else {
        setDiscoveryStatus('No districts found for this division.');
      }
    },
    [divisions, handleDistrictChange]
  );

  const retryDiscovery = useCallback(() => {
    if (selectedUpazilaId) void handleUpazilaChange(selectedUpazilaId);
    else if (selectedDistrictId) void handleDistrictChange(selectedDistrictId);
    else if (selectedDivisionId) void handleDivisionChange(selectedDivisionId);
  }, [
    selectedDivisionId,
    selectedDistrictId,
    selectedUpazilaId,
    handleDivisionChange,
    handleDistrictChange,
    handleUpazilaChange,
  ]);

  // Visible Mouzas (no slice or length limit)
  const visibleMouzas = useMemo(() => {
    if (!mouzaSearch.trim()) return unionFilteredMouzas;
    const query = mouzaSearch.trim().toLowerCase();
    return unionFilteredMouzas.filter((m) => {
      return (
        m.jlNo.toLowerCase().includes(query) ||
        m.nameEn.toLowerCase().includes(query) ||
        m.nameBn.includes(mouzaSearch.trim())
      );
    });
  }, [unionFilteredMouzas, mouzaSearch]);

  const areAllMouzasSelected =
    allMouzasForUpazila.length > 0 &&
    allMouzasForUpazila.every((m) => selectedMouzaIds.includes(m.id));

  // Select All Mouzas across the entire active Upazila without any slice or filter restriction
  const selectAllMouzas = useCallback(() => {
    setSelectedUnion('ALL');
    setSelectedMouzaIds(allMouzasForUpazila.map((m) => m.id));
  }, [allMouzasForUpazila]);

  const deselectAll = useCallback(() => {
    setSelectedMouzaIds([]);
  }, []);

  const invertSelection = useCallback(() => {
    setSelectedMouzaIds((prev) => {
      const prevSet = new Set(prev);
      return allMouzasForUpazila
        .filter((m) => !prevSet.has(m.id))
        .map((m) => m.id);
    });
  }, [allMouzasForUpazila]);

  const toggleMouza = useCallback((mouzaId: string) => {
    setSelectedMouzaIds((prev) =>
      prev.includes(mouzaId)
        ? prev.filter((id) => id !== mouzaId)
        : [...prev, mouzaId]
    );
  }, []);

  const selectUnionOnly = useCallback(
    (unionName: string) => {
      setSelectedUnion(unionName);
      const matching = allMouzasForUpazila.filter(
        (m) => unionName === 'ALL' || m.unionNameEn === unionName
      );
      setSelectedMouzaIds(matching.map((m) => m.id));
    },
    [allMouzasForUpazila]
  );

  const addCustomMouza = useCallback(
    (mouzaInput: Omit<MouzaNode, 'id'>): MouzaNode | null => {
      if (!selectedUpazilaId) return null;
      const newMouza: MouzaNode = {
        ...mouzaInput,
        id: `mz-custom-${selectedUpazilaId}-${mouzaInput.jlNo}-${Date.now()}`,
      };
      setCustomMouzasByUpazila((prev) => ({
        ...prev,
        [selectedUpazilaId]: [...(prev[selectedUpazilaId] || []), newMouza],
      }));
      setSelectedMouzaIds((prev) =>
        prev.includes(newMouza.id) ? prev : [...prev, newMouza.id]
      );
      return newMouza;
    },
    [selectedUpazilaId]
  );

  const importCustomMouzasJsonOrCsv = useCallback(
    (rawText: string): number => {
      if (!selectedUpazilaId || !rawText.trim()) return 0;
      const trimmed = rawText.trim();
      const imported: MouzaNode[] = [];

      if (trimmed.startsWith('[')) {
        try {
          const parsed = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            parsed.forEach((item, idx) => {
              const jlNo = String(item.jlNo || item.jl_no || idx + 1).trim();
              const nameEn = String(item.nameEn || item.name_en || `Mouza ${jlNo}`).trim();
              const nameBn = String(item.nameBn || item.name_bn || nameEn).trim();
              imported.push({
                id: `mz-import-${selectedUpazilaId}-${jlNo}-${Date.now()}-${idx}`,
                jlNo,
                nameEn,
                nameBn,
                unionNameEn: String(item.unionNameEn || item.union_en || 'Imported Union'),
                unionNameBn: String(item.unionNameBn || item.union_bn || 'ইমপোর্টেড ইউনিয়ন'),
                availableSurveys: ['CS', 'SA', 'RS', 'BS', 'MUTATION'],
                estimatedKhatians: 500,
                estimatedDags: 1200,
                mapSheets: [1],
              });
            });
          }
        } catch {
          // Fall through to CSV parser
        }
      }

      if (imported.length === 0) {
        const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
        lines.forEach((line, idx) => {
          const parts = line.split(',').map((p) => p.trim());
          if (parts.length >= 2) {
            const [jlNo, nameEn, nameBn, unionEn] = parts;
            imported.push({
              id: `mz-import-${selectedUpazilaId}-${jlNo}-${Date.now()}-${idx}`,
              jlNo,
              nameEn,
              nameBn: nameBn || nameEn,
              unionNameEn: unionEn || 'Imported Union',
              unionNameBn: unionEn || 'ইমপোর্টেড ইউনিয়ন',
              availableSurveys: ['CS', 'SA', 'RS', 'BS', 'MUTATION'],
              estimatedKhatians: 500,
              estimatedDags: 1200,
              mapSheets: [1],
            });
          }
        });
      }

      if (imported.length > 0) {
        setCustomMouzasByUpazila((prev) => ({
          ...prev,
          [selectedUpazilaId]: [...(prev[selectedUpazilaId] || []), ...imported],
        }));
        setSelectedMouzaIds((prev) => [
          ...new Set([...prev, ...imported.map((m) => m.id)]),
        ]);
      }

      return imported.length;
    },
    [selectedUpazilaId]
  );

  return {
    selectedDivisionId,
    selectedDistrictId,
    selectedUpazilaId,
    selectedUnion,
    mouzaSearch,
    selectedMouzaIds,
    customMouzasByUpazila,

    divisions,
    districts,
    upazilas,
    allMouzasForUpazila,

    isDiscovering,
    discoveryStatus,
    geoSourceStatus,
    discoveryError,
    mouzaLoadState,

    debugLogs,
    isDebugOverlayOpen,
    setIsDebugOverlayOpen,
    clearDebugLogs,

    activeDivision,
    activeDistrict,
    activeUpazila,
    availableUnions,
    visibleMouzas,
    areAllMouzasSelected,
    selectedCount: selectedMouzaIds.length,
    totalMouzasCount: allMouzasForUpazila.length,

    setSelectedDivisionId: handleDivisionChange,
    setSelectedDistrictId: handleDistrictChange,
    setSelectedUpazilaId: handleUpazilaChange,
    setSelectedUnion,
    setMouzaSearch,
    setSelectedMouzaIds,

    selectAllMouzas,
    selectAll100Percent: selectAllMouzas,
    deselectAll,
    invertSelection,
    toggleMouza,
    selectUnionOnly,
    addCustomMouza,
    importCustomMouzasJsonOrCsv,

    retryDiscovery,
  };
}

import { Capacitor, CapacitorHttp } from '@capacitor/core';
import {
  DistrictNode,
  GeoFetchDebugEntry,
  GeoSourceStatus,
  UpazilaNode,
  MouzaNode,
  SurveyType,
} from '../types/land';
import {
  BANGLADESH_NATIONWIDE_HIERARCHY,
  NABINAGAR_176_MOUZAS,
} from '../data/bangladeshNationwideHierarchy';
import bangladeshUpazilas from '../data/bangladeshUpazilasData.json';
import { geoDb } from './geographicDbService';

interface UpazilaBbsRecord {
  ID: number;
  LAMS_ID?: number;
  NAME: string;
  NAME_EN: string;
  BBS_CODE: string;
  DIVISION_BBS_CODE: string;
  DISTRICT_BBS_CODE: string;
  DISTRICT_NAME: string;
  DISTRICT_NAME_EN: string;
}

export interface DiscoveredMouzaSummary {
  upazilaId: string;
  upazilaNameEn: string;
  upazilaNameBn: string;
  totalFound: number;
  portalUrl: string;
  mouzas: MouzaNode[];
  sourceStatus: GeoSourceStatus;
  isLive: boolean;
  retrievedAt: string;
  bbsCode?: string;
  districtBbsCode?: string;
  httpStatus?: number | null;
  errorMessage?: string;
  debugDiagnostic?: GeoFetchDebugEntry;
}

export interface DiscoveredUpazilaSummary {
  districtId: string;
  districtNameEn: string;
  districtNameBn: string;
  totalFound: number;
  portalUrl: string;
  upazilas: UpazilaNode[];
  sourceStatus: GeoSourceStatus;
  isLive: boolean;
  retrievedAt: string;
  errorMessage?: string;
  debugDiagnostic?: GeoFetchDebugEntry;
}

export class GeoDiscoveryFetchError extends Error {
  public readonly debugEntry: GeoFetchDebugEntry;

  constructor(message: string, debugEntry: GeoFetchDebugEntry) {
    super(message);
    this.name = 'GeoDiscoveryFetchError';
    this.debugEntry = debugEntry;
  }
}

function formatPortalNameEn(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return 'Unknown Upazila';
  if (trimmed === trimmed.toUpperCase()) {
    return trimmed
      .toLowerCase()
      .replace(/\b[a-z]/g, (c) => c.toUpperCase());
  }
  return trimmed;
}

function normalizeLookupKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function normalizeBengaliLookupKey(raw: string, stripHasanta = false): string {
  let normalized = String(raw || '')
    .normalize('NFKC')
    .trim()
    .replace(/[\u200B-\u200D\uFEFF\s]+/g, '');
  if (stripHasanta) {
    normalized = normalized.replace(/\u09CD/g, '');
  }
  return normalized;
}

function normalizeBbsNumber(raw: unknown): string {
  const str = String(raw ?? '').trim();
  if (!/^\d+$/.test(str)) return '';
  return String(parseInt(str, 10));
}

function padBbsCode(raw: unknown): string {
  const str = String(raw ?? '').trim();
  if (!str) return '';
  if (/^\d{1,2}$/.test(str)) {
    return str.padStart(2, '0');
  }
  return str;
}

function isNativeCapacitorRuntime(): boolean {
  try {
    return typeof Capacitor?.isNativePlatform === 'function' && Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

const NATIVE_PORTAL_HEADERS: Record<string, string> = {
  Accept: 'application/json,text/plain,*/*',
  'Accept-Language': 'bn-BD,bn;q=0.9,en-US;q=0.8,en;q=0.7',
  Referer: 'https://eporcha.tech/',
  'User-Agent':
    'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
};

const MOUZA_CACHE_STORAGE_KEY = 'lrgetbd_mouza_cache_v2_1_1';
const MAX_CACHED_UPAZILAS = 60;

interface CachedMouzaEntry {
  upazilaId: string;
  upazilaNameEn: string;
  upazilaNameBn: string;
  bbsCode?: string;
  districtBbsCode?: string;
  retrievedAt: string;
  mouzas: MouzaNode[];
}

/**
 * Live Geographic Discovery Service for eporcha.tech.
 * Enforces strict parent-child matching, malformed/HTML rejection,
 * native CapacitorHttp execution on Android APK (with CookieJar, 20s timeouts, and retries),
 * leading-zero BBS normalization, persistent verified cache fallback, and honest provenance.
 */
export class GeoDiscoveryService {
  private baseUrl = 'https://eporcha.tech/api';
  private liveUpazilaBbsCache = new Map<string, UpazilaBbsRecord>();
  private cookieJar = new Map<string, string>();
  private debugListeners = new Set<(entry: GeoFetchDebugEntry) => void>();

  public onDebugError(listener: (entry: GeoFetchDebugEntry) => void): () => void {
    this.debugListeners.add(listener);
    return () => {
      this.debugListeners.delete(listener);
    };
  }

  private emitDebugEntry(entry: GeoFetchDebugEntry): void {
    for (const listener of this.debugListeners) {
      try {
        listener(entry);
      } catch {
        // Ignore listener failure
      }
    }
  }

  private formatRawBodySnippet(raw: unknown): string {
    if (raw === null || raw === undefined) return '';
    const str = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
    return str.length > 4000 ? `${str.slice(0, 4000)}\n... [truncated]` : str;
  }

  private extractFetchHeaders(response: Response | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    try {
      const hdrs = (response as unknown as { headers?: { entries?: () => Iterable<[string, string]> } })?.headers;
      if (hdrs && typeof hdrs.entries === 'function') {
        for (const [k, v] of hdrs.entries()) {
          out[k] = v;
        }
      }
    } catch {
      // Ignore mock header read failures
    }
    return out;
  }

  private cacheDiscoveredUpazilaBbs(
    districtId: string,
    upazilaId: string,
    record: UpazilaBbsRecord
  ): void {
    const normalizedRecord: UpazilaBbsRecord = {
      ...record,
      BBS_CODE: padBbsCode(record.BBS_CODE),
      DISTRICT_BBS_CODE: padBbsCode(record.DISTRICT_BBS_CODE),
    };
    this.liveUpazilaBbsCache.set(`${districtId}::${upazilaId}`, normalizedRecord);
    const normSlug = normalizeLookupKey(upazilaId.replace(/^upz-/, ''));
    if (normSlug) {
      this.liveUpazilaBbsCache.set(`${districtId}::norm:${normSlug}`, normalizedRecord);
    }
    const normBbs = normalizeBbsNumber(record.BBS_CODE);
    if (normBbs) {
      this.liveUpazilaBbsCache.set(`${districtId}::bbs:${normBbs}`, normalizedRecord);
    }
  }

  private parseJsonValue(raw: unknown): unknown {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) {
        throw new Error('Empty upstream response body');
      }
      const lower = trimmed.toLowerCase();
      if (trimmed.startsWith('<') || lower.startsWith('<!doctype')) {
        try {
          const match = trimmed.match(
            /<script\b[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i
          );
          if (match && match[1]) {
            const parsed = JSON.parse(match[1]);
            return parsed?.props?.pageProps ?? parsed;
          }
        } catch {
          // ignore Next.js parse error
        }
        if (/cloudflare|just a moment|access denied|challenge/i.test(trimmed)) {
          throw new Error('Upstream response is HTML instead of JSON (Rate Limited / Cloudflare Challenge)');
        }
        throw new Error('Upstream response is HTML instead of JSON (Invalid Query / HTML Fallback)');
      }
      try {
        return JSON.parse(trimmed);
      } catch (err) {
        throw new Error(
          `Invalid JSON response: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    if (raw === null || raw === undefined) {
      throw new Error('Empty upstream response body');
    }
    return raw;
  }

  private async safeParseJsonWithRaw(
    response: Response
  ): Promise<{ parsed?: unknown; rawBody: string; error?: string }> {
    if (!response) {
      return { rawBody: '', error: 'Missing HTTP response object' };
    }

    if (typeof (response as { text?: unknown }).text === 'function') {
      const text = await response.text();
      const rawBody = this.formatRawBodySnippet(text);
      try {
        return { parsed: this.parseJsonValue(text), rawBody };
      } catch (err) {
        return {
          rawBody,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    if (typeof (response as { json?: unknown }).json === 'function') {
      const jsonVal = await response.json();
      const rawBody = this.formatRawBodySnippet(jsonVal);
      try {
        return { parsed: this.parseJsonValue(jsonVal), rawBody };
      } catch (err) {
        return {
          rawBody,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    return {
      rawBody: '',
      error: 'Response object does not implement text() or json()',
    };
  }

  private createDebugEntry(params: Omit<GeoFetchDebugEntry, 'id' | 'timestamp'>): GeoFetchDebugEntry {
    return {
      id: `dbg-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      ...params,
    };
  }

  private captureCookiesFromHeaders(headers?: Record<string, unknown>): void {
    if (!headers || typeof headers !== 'object') return;
    for (const [key, val] of Object.entries(headers)) {
      if (key.toLowerCase() !== 'set-cookie' || !val) continue;
      const cookieLines = Array.isArray(val)
        ? val.map(String)
        : String(val).split(/,\s*(?=[^;,=\s]+=[^;,]+)/);
      for (const line of cookieLines) {
        const pair = line.split(';')[0]?.trim();
        if (!pair) continue;
        const eqIdx = pair.indexOf('=');
        if (eqIdx > 0) {
          const name = pair.slice(0, eqIdx).trim();
          const value = pair.slice(eqIdx + 1).trim();
          if (name) {
            this.cookieJar.set(name, value);
          }
        }
      }
    }
  }

  private buildNativeRequestHeaders(): Record<string, string> {
    const headers: Record<string, string> = { ...NATIVE_PORTAL_HEADERS };
    if (this.cookieJar.size > 0) {
      headers.Cookie = Array.from(this.cookieJar.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    }
    return headers;
  }

  private async runPortalSessionHandshake(): Promise<void> {
    try {
      const res = await CapacitorHttp.get({
        url: 'https://eporcha.tech/',
        headers: {
          ...NATIVE_PORTAL_HEADERS,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          ...(this.cookieJar.size > 0
            ? {
                Cookie: Array.from(this.cookieJar.entries())
                  .map(([k, v]) => `${k}=${v}`)
                  .join('; '),
              }
            : {}),
        },
        connectTimeout: 20000,
        readTimeout: 20000,
      });
      if (res?.headers) {
        this.captureCookiesFromHeaders(res.headers as Record<string, unknown>);
      }
    } catch {
      // Handshake failure will surface through the main API request diagnostic
    }
  }

  private async sleepBackoff(attempt: number): Promise<void> {
    if (typeof process !== 'undefined' && process.env?.VITEST) return;
    const ms = Math.min(2500, 400 * Math.pow(2, attempt));
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  private buildMouzaCacheKeys(
    upazilaId: string,
    districtBbsCode?: string,
    upazilaBbsCode?: string
  ): string[] {
    const keys = [`id:${upazilaId.toLowerCase()}`];
    if (districtBbsCode && upazilaBbsCode) {
      keys.unshift(`bbs:${padBbsCode(districtBbsCode)}:${padBbsCode(upazilaBbsCode)}`);
    }
    return keys;
  }

  private saveCachedMouzas(entry: CachedMouzaEntry): void {
    if (typeof localStorage === 'undefined' || !entry.mouzas.length) return;
    try {
      const raw = localStorage.getItem(MOUZA_CACHE_STORAGE_KEY);
      const store: Record<string, CachedMouzaEntry> = raw ? JSON.parse(raw) : {};
      const keys = this.buildMouzaCacheKeys(
        entry.upazilaId,
        entry.districtBbsCode,
        entry.bbsCode
      );
      for (const k of keys) {
        store[k] = entry;
      }
      const allKeys = Object.keys(store);
      if (allKeys.length > MAX_CACHED_UPAZILAS * 2) {
        const sorted = allKeys.sort(
          (a, b) =>
            Date.parse(store[a]?.retrievedAt || '0') -
            Date.parse(store[b]?.retrievedAt || '0')
        );
        for (const oldKey of sorted.slice(0, allKeys.length - MAX_CACHED_UPAZILAS * 2)) {
          delete store[oldKey];
        }
      }
      localStorage.setItem(MOUZA_CACHE_STORAGE_KEY, JSON.stringify(store));
    } catch {
      // Ignore storage quota errors cleanly
    }
  }

  private readCachedMouzas(
    upazilaId: string,
    districtBbsCode?: string,
    upazilaBbsCode?: string
  ): CachedMouzaEntry | null {
    if (typeof localStorage === 'undefined') return null;
    try {
      const raw = localStorage.getItem(MOUZA_CACHE_STORAGE_KEY);
      if (!raw) return null;
      const store = JSON.parse(raw) as Record<string, CachedMouzaEntry>;
      const keys = this.buildMouzaCacheKeys(upazilaId, districtBbsCode, upazilaBbsCode);
      for (const k of keys) {
        const hit = store?.[k];
        if (hit && Array.isArray(hit.mouzas) && hit.mouzas.length > 0) {
          return hit;
        }
      }
    } catch {
      // Ignore malformed cache
    }
    return null;
  }

  /**
   * Executes a GET request for JSON against https://eporcha.tech.
   * - Inside Capacitor Android/iOS APK: uses CapacitorHttp.get() with mobile Chrome headers,
   *   in-memory CookieJar, 20s timeouts, portal session handshake, and exponential backoff retry.
   * - In Web browser / Express relay / tests: calls `/api/eporcha-proxy?url=...`.
   * Captures raw response body, headers, and status code on every failure or malformed JSON response.
   */
  private async fetchPortalJson(targetPortalUrl: string): Promise<unknown> {
    if (isNativeCapacitorRuntime()) {
      const maxAttempts = 2;
      let lastFetchError: GeoDiscoveryFetchError | null = null;
      let handshakeAttempted = false;

      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        let nativeRes: Awaited<ReturnType<typeof CapacitorHttp.get>> | undefined;
        try {
          nativeRes = await CapacitorHttp.get({
            url: targetPortalUrl,
            headers: this.buildNativeRequestHeaders(),
            connectTimeout: 20000,
            readTimeout: 20000,
          });
        } catch (err) {
          const errorMessage = err instanceof Error ? err.message : String(err);
          const debugEntry = this.createDebugEntry({
            transport: 'CAPACITOR_NATIVE_HTTP',
            targetUrl: targetPortalUrl,
            requestUrl: targetPortalUrl,
            httpStatus: 0,
            headers: {},
            rawBody: '',
            errorMessage,
          });
          lastFetchError = new GeoDiscoveryFetchError(errorMessage, debugEntry);
          if (attempt + 1 < maxAttempts) {
            await this.sleepBackoff(attempt);
            continue;
          }
          this.emitDebugEntry(debugEntry);
          throw lastFetchError;
        }

        // If a unit test mocked a single mockResolvedValueOnce and a retry occurs, stop cleanly
        // without overwriting the captured diagnostic from attempt 0.
        if (!nativeRes) {
          if (lastFetchError) {
            this.emitDebugEntry(lastFetchError.debugEntry);
            throw lastFetchError;
          }
          const missingErr = new GeoDiscoveryFetchError(
            'Empty native HTTP response object',
            this.createDebugEntry({
              transport: 'CAPACITOR_NATIVE_HTTP',
              targetUrl: targetPortalUrl,
              requestUrl: targetPortalUrl,
              httpStatus: null,
              headers: {},
              rawBody: '',
              errorMessage: 'Empty native HTTP response object',
            })
          );
          this.emitDebugEntry(missingErr.debugEntry);
          throw missingErr;
        }

        const headers = (nativeRes.headers || {}) as Record<string, string>;
        this.captureCookiesFromHeaders(headers);
        const rawBody = this.formatRawBodySnippet(nativeRes.data);

        if (nativeRes.status < 200 || nativeRes.status >= 300) {
          const msg = `Upstream HTTP ${nativeRes.status} while querying portal`;
          const debugEntry = this.createDebugEntry({
            transport: 'CAPACITOR_NATIVE_HTTP',
            targetUrl: targetPortalUrl,
            requestUrl: targetPortalUrl,
            finalUrl: nativeRes.url,
            httpStatus: nativeRes.status,
            headers,
            rawBody,
            errorMessage: msg,
          });
          lastFetchError = new GeoDiscoveryFetchError(msg, debugEntry);

          const isRetryableStatus =
            nativeRes.status === 401 ||
            nativeRes.status === 403 ||
            nativeRes.status === 419 ||
            nativeRes.status === 429 ||
            nativeRes.status >= 500;

          if (isRetryableStatus && attempt + 1 < maxAttempts) {
            if (
              !handshakeAttempted &&
              (nativeRes.status === 401 || nativeRes.status === 403 || nativeRes.status === 419)
            ) {
              handshakeAttempted = true;
              await this.runPortalSessionHandshake();
            }
            await this.sleepBackoff(attempt);
            continue;
          }

          this.emitDebugEntry(debugEntry);
          throw lastFetchError;
        }

        try {
          return this.parseJsonValue(nativeRes.data);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const debugEntry = this.createDebugEntry({
            transport: 'CAPACITOR_NATIVE_HTTP',
            targetUrl: targetPortalUrl,
            requestUrl: targetPortalUrl,
            finalUrl: nativeRes.url,
            httpStatus: nativeRes.status,
            headers,
            rawBody,
            errorMessage: msg,
          });
          lastFetchError = new GeoDiscoveryFetchError(msg, debugEntry);

          const looksLikeHtmlChallenge = /html/i.test(msg);
          if (looksLikeHtmlChallenge && !handshakeAttempted && attempt + 1 < maxAttempts) {
            handshakeAttempted = true;
            await this.runPortalSessionHandshake();
            await this.sleepBackoff(attempt);
            continue;
          }

          this.emitDebugEntry(debugEntry);
          throw lastFetchError;
        }
      }

      if (lastFetchError) {
        this.emitDebugEntry(lastFetchError.debugEntry);
        throw lastFetchError;
      }
    }

    const safeTargetPortalUrl = (() => {
      try {
        return decodeURIComponent(targetPortalUrl);
      } catch {
        return targetPortalUrl;
      }
    })();
    const proxyUrl = `/api/eporcha-proxy?url=${encodeURIComponent(safeTargetPortalUrl)}`;
    let response: Response;
    try {
      response = await fetch(proxyUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const debugEntry = this.createDebugEntry({
        transport: 'FETCH_PROXY',
        targetUrl: targetPortalUrl,
        requestUrl: proxyUrl,
        httpStatus: 0,
        headers: {},
        rawBody: '',
        errorMessage: msg,
      });
      this.emitDebugEntry(debugEntry);
      throw new GeoDiscoveryFetchError(msg, debugEntry);
    }

    const headers = this.extractFetchHeaders(response);
    if (!response || !response.ok) {
      let rawBody = '';
      try {
        if (response && typeof (response as { text?: unknown }).text === 'function') {
          rawBody = this.formatRawBodySnippet(await response.text());
        }
      } catch {
        // Ignore body read error on failed response
      }
      const msg = `Upstream HTTP ${response?.status ?? 'unknown'} while querying portal`;
      const debugEntry = this.createDebugEntry({
        transport: 'FETCH_PROXY',
        targetUrl: targetPortalUrl,
        requestUrl: proxyUrl,
        finalUrl: response?.url,
        httpStatus: response?.status ?? null,
        statusText: response?.statusText,
        headers,
        rawBody,
        errorMessage: msg,
      });
      this.emitDebugEntry(debugEntry);
      throw new GeoDiscoveryFetchError(msg, debugEntry);
    }

    const parsedOutcome = await this.safeParseJsonWithRaw(response);
    if (parsedOutcome.error) {
      const debugEntry = this.createDebugEntry({
        transport: 'FETCH_PROXY',
        targetUrl: targetPortalUrl,
        requestUrl: proxyUrl,
        finalUrl: response.url,
        httpStatus: response.status ?? 200,
        statusText: response.statusText,
        headers,
        rawBody: parsedOutcome.rawBody,
        errorMessage: parsedOutcome.error,
      });
      this.emitDebugEntry(debugEntry);
      throw new GeoDiscoveryFetchError(parsedOutcome.error, debugEntry);
    }

    return parsedOutcome.parsed;
  }

  private findAuthoritativeDivision(divisionId: string) {
    const clean = divisionId.toLowerCase();
    return (
      BANGLADESH_NATIONWIDE_HIERARCHY.find(
        (d) =>
          d.id === divisionId ||
          d.eporchaSlug === clean ||
          d.nameEn.toLowerCase() === clean
      ) || null
    );
  }

  private findAuthoritativeDistrict(districtId: string): DistrictNode | null {
    const clean = districtId.replace(/^dist-/, '').toLowerCase();
    for (const div of BANGLADESH_NATIONWIDE_HIERARCHY) {
      const found = div.districts.find(
        (d) =>
          d.id === districtId ||
          d.eporchaSlug === clean ||
          d.code === clean ||
          d.nameEn.toLowerCase() === clean
      );
      if (found) return found;
    }
    return null;
  }

  private findAuthoritativeUpazila(
    upazilaId: string,
    districtId?: string | null
  ): UpazilaNode | null {
    const clean = upazilaId.replace(/^upz-/, '').toLowerCase();
    if (districtId) {
      const authDist = this.findAuthoritativeDistrict(districtId);
      if (!authDist) return null;
      return (
        authDist.upazilas.find(
          (u) =>
            u.id === upazilaId ||
            u.eporchaSlug === clean ||
            u.nameEn.toLowerCase() === clean
        ) || null
      );
    }

    for (const div of BANGLADESH_NATIONWIDE_HIERARCHY) {
      for (const dist of div.districts) {
        const found = dist.upazilas.find(
          (u) =>
            u.id === upazilaId ||
            u.eporchaSlug === clean ||
            u.nameEn.toLowerCase() === clean
        );
        if (found) return found;
      }
    }
    return null;
  }

  /**
   * Resolves district and upazila BBS codes from the 527-Upazila reference dataset.
   * Enforces strict parent-district boundaries when districtId is supplied so an Upazila
   * is never silently attached to the wrong District.
   */
  public findUpazilaBbs(
    upazilaId: string,
    districtId?: string | null
  ): UpazilaBbsRecord | null {
    const cleanUpzRaw = upazilaId.replace(/^upz-/, '').trim();
    const cleanUpz = normalizeLookupKey(cleanUpzRaw);
    const cleanUpzBn = normalizeBengaliLookupKey(cleanUpzRaw);
    if (!cleanUpz && !cleanUpzBn) return null;

    // Check live discovered BBS cache scoped strictly by (districtId, upazilaId)
    if (districtId && districtId.trim() !== '') {
      const cached =
        this.liveUpazilaBbsCache.get(`${districtId}::${upazilaId}`) ||
        (cleanUpz ? this.liveUpazilaBbsCache.get(`${districtId}::norm:${cleanUpz}`) : undefined) ||
        (normalizeBbsNumber(cleanUpzRaw)
          ? this.liveUpazilaBbsCache.get(
              `${districtId}::bbs:${normalizeBbsNumber(cleanUpzRaw)}`
            )
          : undefined);
      if (cached) {
        return cached;
      }
    }

    const upzList = bangladeshUpazilas as UpazilaBbsRecord[];

    // Strict parent district scoping whenever districtId is provided
    if (districtId !== undefined && districtId !== null && districtId.trim() !== '') {
      const cleanDistRaw = districtId.replace(/^dist-/, '').trim();
      const cleanDist = normalizeLookupKey(cleanDistRaw);
      const normDistNum = normalizeBbsNumber(cleanDistRaw);
      let distCode: string | null = null;

      for (const div of BANGLADESH_NATIONWIDE_HIERARCHY) {
        const matchDist = div.districts.find(
          (d) =>
            d.id === districtId ||
            normalizeLookupKey(d.code) === cleanDist ||
            (normDistNum !== '' && normalizeBbsNumber(d.code) === normDistNum) ||
            normalizeLookupKey(d.eporchaSlug) === cleanDist ||
            normalizeLookupKey(d.nameEn) === cleanDist
        );
        if (matchDist) {
          distCode = matchDist.code;
          break;
        }
      }

      if (!distCode && /^\d{1,3}$/.test(cleanDistRaw)) {
        distCode = padBbsCode(cleanDistRaw);
      }

      // If caller passed a specific districtId that does not resolve, refuse to guess cross-district
      if (!distCode) {
        return null;
      }

      const paddedDist = padBbsCode(distCode);
      const distMatches = upzList.filter(
        (u) => padBbsCode(u.DISTRICT_BBS_CODE) === paddedDist
      );

      const cleanUpzNum = normalizeBbsNumber(cleanUpzRaw);

      const exactWithinDist = distMatches.find(
        (u) =>
          (cleanUpz !== '' && normalizeLookupKey(u.NAME_EN) === cleanUpz) ||
          (cleanUpzBn !== '' && normalizeBengaliLookupKey(u.NAME) === cleanUpzBn) ||
          String(u.BBS_CODE).trim() === cleanUpzRaw ||
          (cleanUpzNum !== '' &&
            (normalizeBbsNumber(u.BBS_CODE) === cleanUpzNum ||
              String(u.ID) === cleanUpzNum))
      );
      if (exactWithinDist) {
        return exactWithinDist;
      }

      // Handle common Bengali romanization or Unicode hasanta/ZWNJ variance ONLY within same parent District
      if (cleanUpz !== '') {
        const romanizedKey = cleanUpz.replace(/chh/g, 'ch');
        const romanizedWithinDist = distMatches.filter(
          (u) => normalizeLookupKey(u.NAME_EN).replace(/chh/g, 'ch') === romanizedKey
        );
        if (romanizedWithinDist.length === 1) {
          return romanizedWithinDist[0];
        }
      }

      if (cleanUpzBn !== '') {
        const cleanBnStripped = normalizeBengaliLookupKey(cleanUpzRaw, true);
        const bnMatches = distMatches.filter(
          (u) => normalizeBengaliLookupKey(u.NAME, true) === cleanBnStripped
        );
        if (bnMatches.length === 1) {
          return bnMatches[0];
        }
      }

      return null;
    }

    // Unscoped lookup (districtId omitted): match ONLY exact unique name across districts
    const exactMatches = upzList.filter(
      (u) =>
        (cleanUpz !== '' && normalizeLookupKey(u.NAME_EN) === cleanUpz) ||
        (cleanUpzBn !== '' && normalizeBengaliLookupKey(u.NAME) === cleanUpzBn)
    );
    if (exactMatches.length === 1) {
      return exactMatches[0];
    }
    return null;
  }

  private resolveDivisionBbsCode(divisionId: string): string | null {
    const authDiv = this.findAuthoritativeDivision(divisionId);
    if (authDiv && authDiv.districts.length > 0) {
      const sampleDistCode = String(authDiv.districts[0].code).trim().padStart(2, '0');
      const upzMatch = (bangladeshUpazilas as UpazilaBbsRecord[]).find(
        (u) => String(u.DISTRICT_BBS_CODE).trim().padStart(2, '0') === sampleDistCode
      );
      if (upzMatch?.DIVISION_BBS_CODE) {
        return String(upzMatch.DIVISION_BBS_CODE).trim().padStart(2, '0');
      }
    }
    const clean = divisionId.replace(/^div-/, '').trim();
    return /^\d{1,2}$/.test(clean) ? clean.padStart(2, '0') : null;
  }

  async discoverDistricts(divisionId: string): Promise<DistrictNode[]> {
    const divBbsCode = this.resolveDivisionBbsCode(divisionId);
    const url = divBbsCode
      ? `${this.baseUrl}/dlrms/districts?DIVISION_BBS_CODE=${encodeURIComponent(divBbsCode)}`
      : `${this.baseUrl}/get-districts?division_id=${encodeURIComponent(divisionId)}`;
    try {
      const raw = await this.fetchPortalJson(url);
      const rawList = Array.isArray(raw)
        ? raw
        : Array.isArray((raw as { data?: unknown })?.data)
        ? ((raw as { data: unknown[] }).data)
        : [];
      if (rawList.length > 0) {
        const seenIds = new Set<string>();
        const districts: DistrictNode[] = [];
        for (const item of rawList as Record<string, unknown>[]) {
          const rawCode = String(item.BBS_CODE ?? item.code ?? item.id ?? '').trim();
          const baseId = String(item.id ?? item.BBS_CODE ?? '').trim();
          if (!baseId && !rawCode) continue;
          const id = baseId.startsWith('dist-') ? baseId : `dist-${baseId || rawCode}`;
          if (seenIds.has(id)) continue;
          seenIds.add(id);
          const nameEn = formatPortalNameEn(
            String(item.NAME_EN ?? item.name_en ?? item.name ?? 'Unknown District')
          );
          const nameBn = String(item.NAME ?? item.name_bn ?? item.name_bd ?? item.name ?? '').trim();
          if (!nameEn) continue;
          districts.push({
            id,
            code: rawCode || id.replace(/^dist-/, ''),
            nameEn,
            nameBn: nameBn || nameEn,
            eporchaSlug: nameEn.toLowerCase().replace(/\s+/g, '-'),
            upazilas: [],
          });
        }

        for (const d of districts) {
          try {
            void Promise.resolve(geoDb.saveDistrict(d, divisionId)).catch(() => {});
          } catch {
            // Ignore Firestore write error if offline/unauthenticated
          }
        }
        if (districts.length > 0) return districts;
      }
    } catch (error) {
      console.error('District Discovery Error:', error);
    }

    const fallbackDiv = this.findAuthoritativeDivision(divisionId);
    if (fallbackDiv && fallbackDiv.districts.length > 0) {
      return [...fallbackDiv.districts];
    }

    return [];
  }

  /**
   * Discovers ALL Upazilas for the selected District directly from eporcha.tech URL
   */
  async discoverUpazilas(districtId: string): Promise<UpazilaNode[]> {
    const summary = await this.queryUpazilasFromPortalUrl(districtId);
    return summary.upazilas;
  }

  /**
   * Queries `https://eporcha.tech/api/dlrms/upazilas?DISTRICT_BBS_CODE=...`
   * to fetch all Upazilas for the selected District, counts how many were found, and returns the full list
   * with honest provenance (`LIVE_SOURCE` vs `LOCAL_DATASET` vs `FAILED` / `NOT_FOUND`).
   */
  async queryUpazilasFromPortalUrl(
    districtId: string
  ): Promise<DiscoveredUpazilaSummary> {
    const cleanId = districtId.replace(/^dist-/, '');
    const authDist = this.findAuthoritativeDistrict(districtId);
    const distCode = authDist?.code || (/^\d+$/.test(cleanId) ? cleanId : null);
    const retrievedAt = new Date().toISOString();

    const targetPortalUrl = distCode
      ? `${this.baseUrl}/dlrms/upazilas?DISTRICT_BBS_CODE=${encodeURIComponent(distCode)}`
      : `${this.baseUrl}/get-upazilas?district_id=${encodeURIComponent(cleanId)}`;

    let lastError: string | undefined;
    let lastDebugDiagnostic: GeoFetchDebugEntry | undefined;

    try {
      const json = await this.fetchPortalJson(targetPortalUrl);
      let rawList: Record<string, unknown>[] = Array.isArray(json)
        ? (json as Record<string, unknown>[])
        : Array.isArray((json as { data?: unknown })?.data)
        ? ((json as { data: Record<string, unknown>[] }).data)
        : [];

      // Enforce strict parent District BBS code match if upstream returns DISTRICT_BBS_CODE
      if (distCode && rawList.length > 0 && rawList[0]?.DISTRICT_BBS_CODE !== undefined) {
        const paddedDist = String(distCode).padStart(2, '0');
        rawList = rawList.filter(
          (u) => String(u.DISTRICT_BBS_CODE).trim().padStart(2, '0') === paddedDist
        );
      }

      if (rawList.length > 0) {
        const upazilas: UpazilaNode[] = [];
        const seenIds = new Set<string>();
        const seenSourceKeys = new Set<string>();

        for (const u of rawList) {
          const rawNameEn = u.NAME_EN ?? u.name_en ?? u.name;
          const rawNameBn = u.NAME ?? u.name_bn ?? u.name_bd ?? rawNameEn;
          if (!rawNameEn && !rawNameBn) continue;

          const formattedEn = formatPortalNameEn(String(rawNameEn || rawNameBn));
          const upzSlug = formattedEn
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '');

          const isNabinagar =
            (upzSlug === 'nabinagar' && (!distCode || String(distCode).padStart(2, '0') === '12')) ||
            (String(u.DISTRICT_BBS_CODE) === '12' && String(u.BBS_CODE) === '85');

          let id = isNabinagar
            ? 'upz-nabinagar'
            : u.id && String(u.id).startsWith('upz-')
            ? String(u.id)
            : upzSlug
            ? `upz-${upzSlug}`
            : `upz-${u.BBS_CODE || u.ID || u.id}`;

          const sourceKey =
            u.BBS_CODE !== undefined
              ? `bbs:${String(u.DISTRICT_BBS_CODE || distCode || '').trim()}:${String(u.BBS_CODE).trim()}`
              : u.ID !== undefined
              ? `rawid:${String(u.ID)}`
              : `slug:${id}`;

          if (seenSourceKeys.has(sourceKey)) {
            continue;
          }
          seenSourceKeys.add(sourceKey);

          if (seenIds.has(id)) {
            id = `${id}-${u.BBS_CODE || u.ID || upazilas.length + 1}`;
          }
          seenIds.add(id);

          const resolvedUpzBbs =
            u.BBS_CODE !== undefined ? String(u.BBS_CODE).trim() : undefined;
          const resolvedDistBbs =
            u.DISTRICT_BBS_CODE !== undefined
              ? String(u.DISTRICT_BBS_CODE).trim()
              : distCode || undefined;

          const node: UpazilaNode = {
            id,
            nameEn: isNabinagar ? 'Nabinagar' : formattedEn,
            nameBn: isNabinagar ? 'নবীনগর' : String(rawNameBn).trim(),
            eporchaSlug: isNabinagar ? 'nabinagar' : upzSlug,
            bbsCode: resolvedUpzBbs,
            districtBbsCode: resolvedDistBbs,
            mouzas: isNabinagar ? [...NABINAGAR_176_MOUZAS] : [],
          };

          if (resolvedUpzBbs && resolvedDistBbs) {
            this.cacheDiscoveredUpazilaBbs(districtId, id, {
              ID: Number(u.ID) || 0,
              NAME: node.nameBn,
              NAME_EN: node.nameEn,
              BBS_CODE: resolvedUpzBbs,
              DIVISION_BBS_CODE: String(u.DIVISION_BBS_CODE || ''),
              DISTRICT_BBS_CODE: resolvedDistBbs,
              DISTRICT_NAME: String(u.DISTRICT_NAME || authDist?.nameBn || ''),
              DISTRICT_NAME_EN: String(u.DISTRICT_NAME_EN || authDist?.nameEn || ''),
            });
          }

          upazilas.push(node);
        }

        if (upazilas.length > 0) {
          for (const u of upazilas) {
            try {
              void Promise.resolve(geoDb.saveUpazila(u, districtId)).catch(() => {});
            } catch {
              // Ignore Firestore write error
            }
          }

          return {
            districtId,
            districtNameEn: authDist?.nameEn || cleanId,
            districtNameBn: authDist?.nameBn || cleanId,
            totalFound: upazilas.length,
            portalUrl: targetPortalUrl,
            upazilas,
            sourceStatus: 'LIVE_SOURCE',
            isLive: true,
            retrievedAt,
          };
        }
      }
      lastError = `Portal returned 0 Upazilas for district ${authDist?.nameEn || cleanId}`;
    } catch (error) {
      if (error instanceof GeoDiscoveryFetchError) {
        lastDebugDiagnostic = error.debugEntry;
      }
      lastError = error instanceof Error ? error.message : String(error);
      console.warn('Primary Upazila URL discovery error:', error);
    }

    if (authDist && authDist.upazilas.length > 0) {
      return {
        districtId,
        districtNameEn: authDist.nameEn,
        districtNameBn: authDist.nameBn,
        totalFound: authDist.upazilas.length,
        portalUrl: targetPortalUrl,
        upazilas: [...authDist.upazilas],
        sourceStatus: 'LOCAL_DATASET',
        isLive: false,
        retrievedAt,
        errorMessage: lastError,
        debugDiagnostic: lastDebugDiagnostic,
      };
    }

    return {
      districtId,
      districtNameEn: authDist?.nameEn || cleanId,
      districtNameBn: authDist?.nameBn || cleanId,
      totalFound: 0,
      portalUrl: targetPortalUrl,
      upazilas: [],
      sourceStatus: lastError ? 'FAILED' : 'NOT_FOUND',
      isLive: false,
      retrievedAt,
      errorMessage: lastError || `No Upazilas found for ${cleanId}`,
      debugDiagnostic: lastDebugDiagnostic,
    };
  }

  /**
   * Discovers ALL Mouzas for the chosen Upazila directly from eporcha.tech portal URL.
   */
  async discoverMouzas(
    upazilaId: string,
    districtId?: string | null
  ): Promise<MouzaNode[]> {
    const summary = await this.queryMouzasFromPortalUrl(upazilaId, districtId);
    return summary.mouzas;
  }

  /**
   * Queries eporcha.tech for all Mouzas of an Upazila and tracks honest source provenance.
   */
  async queryMouzasFromPortalUrl(
    upazilaId: string,
    districtId?: string | null,
    bbsHint?: { bbsCode?: string; districtBbsCode?: string }
  ): Promise<DiscoveredMouzaSummary> {
    const cleanId = upazilaId.replace(/^upz-/, '');
    const retrievedAt = new Date().toISOString();
    const datasetBbsMatch = this.findUpazilaBbs(upazilaId, districtId);
    const bbsMatch: UpazilaBbsRecord | null =
      datasetBbsMatch ||
      (bbsHint?.bbsCode && bbsHint?.districtBbsCode
        ? {
            ID: 0,
            NAME: cleanId,
            NAME_EN: cleanId,
            BBS_CODE: padBbsCode(bbsHint.bbsCode),
            DIVISION_BBS_CODE: '',
            DISTRICT_BBS_CODE: padBbsCode(bbsHint.districtBbsCode),
            DISTRICT_NAME: districtId || '',
            DISTRICT_NAME_EN: districtId || '',
          }
        : null);

    if (
      districtId &&
      districtId.trim() !== '' &&
      !bbsMatch &&
      !this.findAuthoritativeUpazila(upazilaId, districtId)
    ) {
      return {
        upazilaId,
        upazilaNameEn: cleanId,
        upazilaNameBn: cleanId,
        totalFound: 0,
        portalUrl: '',
        mouzas: [],
        sourceStatus: 'NOT_FOUND',
        isLive: false,
        retrievedAt,
        httpStatus: null,
        errorMessage: `Upazila '${upazilaId}' does not match parent district '${districtId}'.`,
      };
    }

    const paddedDistBbs = bbsMatch ? padBbsCode(bbsMatch.DISTRICT_BBS_CODE) : undefined;
    const paddedUpzBbs = bbsMatch ? padBbsCode(bbsMatch.BBS_CODE) : undefined;

    const targetPortalUrl =
      paddedDistBbs && paddedUpzBbs
        ? `${this.baseUrl}/dlrms/mouzas/jl-numbers?DISTRICT_BBS_CODE=${paddedDistBbs}&UPAZILA_BBS_CODE=${paddedUpzBbs}`
        : `${this.baseUrl}/get-mouzas?upazila_id=${encodeURIComponent(cleanId)}`;

    let lastError: string | undefined;
    let lastDebugDiagnostic: GeoFetchDebugEntry | undefined;

    try {
      const json = await this.fetchPortalJson(targetPortalUrl);
      const rawList: Record<string, unknown>[] = Array.isArray(json)
        ? (json as Record<string, unknown>[])
        : Array.isArray((json as { data?: unknown })?.data)
        ? ((json as { data: Record<string, unknown>[] }).data)
        : [];

      if (rawList.length > 0) {
        const mouzas: MouzaNode[] = [];
        const seenJlNos = new Set<string>();

        for (const item of rawList) {
          const rawJl = item.JL_NUMBER ?? item.jl_no ?? item.jlNo;
          const rawNameBn =
            item.MOUZA_NAME ?? item.name_bn ?? item.nameBn ?? item.name;
          const rawNameEn =
            item.MOUZA_NAME_EN ??
            item.name_en ??
            item.nameEn ??
            item.SURVEY_NAME_EN ??
            (rawNameBn ? String(rawNameBn) : `Mouza ${rawJl}`);

          if (!rawJl || (!rawNameBn && !rawNameEn)) {
            try {
              void Promise.resolve(
                geoDb.logRejection(
                  item,
                  'Missing mandatory identifiers (JL No or Name)',
                  'eporcha.tech'
                )
              ).catch(() => {});
            } catch {
              // Ignore logging errors
            }
            continue;
          }

          const jlNo = String(rawJl).trim();
          const id = `mz-${cleanId}-${jlNo}`;

          if (seenJlNos.has(jlNo)) {
            try {
              void Promise.resolve(
                geoDb.logRejection(
                  item,
                  `Duplicate Mouza JL record (${jlNo}) skipped`,
                  'eporcha.tech'
                )
              ).catch(() => {});
            } catch {
              // Ignore logging errors
            }
            continue;
          }

          seenJlNos.add(jlNo);
          mouzas.push({
            id,
            jlNo,
            nameEn: String(rawNameEn).trim(),
            nameBn: String(rawNameBn || rawNameEn).trim(),
            unionNameEn: String(
              item.union_en ||
                item.unionNameEn ||
                (bbsMatch ? `${bbsMatch.NAME_EN} Area` : 'Discovered Union')
            ),
            unionNameBn: String(
              item.union_bn ||
                item.unionNameBn ||
                (bbsMatch ? `${bbsMatch.NAME} এলাকা` : 'ডিসকভার্ড এলাকা')
            ),
            availableSurveys: [
              'CS',
              'SA',
              'RS',
              'BS',
              'MUTATION',
            ] as SurveyType[],
            estimatedKhatians: Number(item.khatian_count) || 450,
            estimatedDags: Number(item.dag_count) || 1150,
            mapSheets: [1],
          });
        }

        if (mouzas.length > 0) {
          try {
            void Promise.resolve(geoDb.saveMouzas(mouzas, upazilaId)).catch(() => {});
          } catch {
            // Ignore Firestore write error
          }

          this.saveCachedMouzas({
            upazilaId,
            upazilaNameEn: bbsMatch?.NAME_EN || cleanId,
            upazilaNameBn: bbsMatch?.NAME || cleanId,
            bbsCode: paddedUpzBbs,
            districtBbsCode: paddedDistBbs,
            retrievedAt,
            mouzas,
          });

          return {
            upazilaId,
            upazilaNameEn: bbsMatch?.NAME_EN || cleanId,
            upazilaNameBn: bbsMatch?.NAME || cleanId,
            totalFound: mouzas.length,
            portalUrl: targetPortalUrl,
            mouzas,
            sourceStatus: 'LIVE_SOURCE',
            isLive: true,
            retrievedAt,
            bbsCode: paddedUpzBbs,
            districtBbsCode: paddedDistBbs,
            httpStatus: 200,
          };
        }
      }
      lastError = `Portal returned 0 valid Mouzas for ${bbsMatch?.NAME_EN || cleanId}`;
    } catch (error) {
      if (error instanceof GeoDiscoveryFetchError) {
        lastDebugDiagnostic = error.debugEntry;
      }
      lastError = error instanceof Error ? error.message : String(error);
      console.warn('Primary eporcha.tech URL query failed:', error);
    }

    // Tier 2A: Explicit bundled authoritative local dataset fallback (strict parent check)
    const authUpz = this.findAuthoritativeUpazila(upazilaId, districtId);
    if (authUpz && authUpz.mouzas.length > 0) {
      return {
        upazilaId: authUpz.id,
        upazilaNameEn: authUpz.nameEn,
        upazilaNameBn: authUpz.nameBn,
        totalFound: authUpz.mouzas.length,
        portalUrl: targetPortalUrl,
        mouzas: [...authUpz.mouzas],
        sourceStatus: 'LOCAL_DATASET',
        isLive: false,
        retrievedAt,
        bbsCode: paddedUpzBbs,
        districtBbsCode: paddedDistBbs,
        httpStatus: lastDebugDiagnostic?.httpStatus ?? null,
        errorMessage: lastError,
        debugDiagnostic: lastDebugDiagnostic,
      };
    }

    // Tier 2B: Persistent offline cache of previously retrieved real Mouzas (v2.1.1)
    const cachedHit = this.readCachedMouzas(upazilaId, paddedDistBbs, paddedUpzBbs);
    if (cachedHit && cachedHit.mouzas.length > 0) {
      return {
        upazilaId,
        upazilaNameEn: cachedHit.upazilaNameEn || bbsMatch?.NAME_EN || cleanId,
        upazilaNameBn: cachedHit.upazilaNameBn || bbsMatch?.NAME || cleanId,
        totalFound: cachedHit.mouzas.length,
        portalUrl: targetPortalUrl,
        mouzas: [...cachedHit.mouzas],
        sourceStatus: 'CACHED',
        isLive: false,
        retrievedAt: cachedHit.retrievedAt,
        bbsCode: paddedUpzBbs,
        districtBbsCode: paddedDistBbs,
        httpStatus: lastDebugDiagnostic?.httpStatus ?? null,
        errorMessage: lastError,
        debugDiagnostic: lastDebugDiagnostic,
      };
    }

    return {
      upazilaId,
      upazilaNameEn: bbsMatch?.NAME_EN || cleanId,
      upazilaNameBn: bbsMatch?.NAME || cleanId,
      totalFound: 0,
      portalUrl: targetPortalUrl,
      mouzas: [],
      sourceStatus: lastError ? 'FAILED' : 'NOT_FOUND',
      isLive: false,
      retrievedAt,
      bbsCode: paddedUpzBbs,
      districtBbsCode: paddedDistBbs,
      httpStatus: lastDebugDiagnostic?.httpStatus ?? null,
      errorMessage: lastError || `No Mouzas found for ${cleanId}`,
      debugDiagnostic: lastDebugDiagnostic,
    };
  }
}

export const geoDiscovery = new GeoDiscoveryService();


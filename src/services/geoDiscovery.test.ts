import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { geoDiscovery } from './geoDiscoveryService';
import { geoDb } from './geographicDbService';
import { batchMouzasForQueue, evaluateWorkWindowStatus, createInitialConcurrencyTelemetry, evaluateAutoConcurrencyStep, computeLatencyTrendWindow, createInitialSmartPauseState, evaluateSmartPauseStep, applyTaskRetryBudgetPolicy, retryFailedTasks } from './queueEngine';
import { installEporchaFetchInterceptor } from '../hooks/useCascadingGeo';
import { GeoFetchDebugEntry, MouzaNode, SmartSchedulerConfig, ProxyConfig, QueueTask, SmartPauseConfig } from '../types/land';
import { buildEporchaTargetUrl } from '../data/geoHierarchy';

// Mock the global fetch
global.fetch = vi.fn();

// Mock @capacitor/core (default to web runtime; Scenario 15 flips to native Android runtime)
vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: vi.fn(() => false),
  },
  CapacitorHttp: {
    get: vi.fn(),
    request: vi.fn(),
  },
}));

// Mock geographicDbService
vi.mock('./geographicDbService', () => ({
  geoDb: {
    saveDistrict: vi.fn(),
    saveUpazila: vi.fn(),
    saveMouzas: vi.fn(),
    getDistricts: vi.fn().mockResolvedValue([]),
    getUpazilas: vi.fn().mockResolvedValue([]),
    getMouzas: vi.fn().mockResolvedValue([]),
    logRejection: vi.fn().mockResolvedValue(undefined),
  }
}));

describe('Phase 4-7: Nationwide Geographic Discovery & Batching', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Scenario 1: Should discover districts from eporcha.tech and persist to Firestore', async () => {
    (fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([
        { id: '1', name_en: 'Dhaka', name_bn: 'ঢাকা' },
        { id: '2', name_en: 'Gazipur', name_bn: 'গাজীপুর' }
      ])
    });

    const districts = await geoDiscovery.discoverDistricts('div-dhaka');
    
    expect(districts).toHaveLength(2);
    expect(districts[0].nameEn).toBe('Dhaka');
    expect(geoDb.saveDistrict).toHaveBeenCalledTimes(2);
  });

  it('Scenario 4: Should discover ALL Mouzas for Nabinagar (176 expected) without truncation', async () => {
    // Simulate a large response for Nabinagar
    const mockMouzas = Array.from({ length: 176 }, (_, i) => ({
      jl_no: String(i + 1),
      name_en: `Mouza ${i + 1}`,
      name_bn: `মৌজা ${i + 1}`,
      union_en: 'Union A',
      union_bn: 'ইউনিয়ন এ'
    }));

    (fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockMouzas)
    });

    const mouzas = await geoDiscovery.discoverMouzas('upz-nabinagar');
    
    expect(mouzas).toHaveLength(176);
    expect(mouzas[175].jlNo).toBe('176');
    expect(geoDb.saveMouzas).toHaveBeenCalledWith(expect.arrayContaining([expect.anything()]), 'upz-nabinagar');
  });

  it('Scenario 6: Should implement exactly seven-mouza batching for the download queue', () => {
    const mockMouzas: MouzaNode[] = Array.from({ length: 15 }, (_, i) => ({
      id: `mz-${i}`,
      jlNo: String(i + 1),
      nameEn: `Mouza ${i}`,
      nameBn: `মৌজা ${i}`,
      unionNameEn: 'Union',
      unionNameBn: 'ইউনিয়ন',
      availableSurveys: ['RS'],
      estimatedKhatians: 100,
      estimatedDags: 200,
      mapSheets: [1]
    }));

    const batches = batchMouzasForQueue(mockMouzas, 7);
    
    expect(batches).toHaveLength(3); // 7 + 7 + 1
    expect(batches[0]).toHaveLength(7);
    expect(batches[1]).toHaveLength(7);
    expect(batches[2]).toHaveLength(1);
    expect(batches[0][0].id).toBe('mz-0');
    expect(batches[1][0].id).toBe('mz-7');
  });

  it('Scenario 7: Should handle duplicate Mouza records gracefully during discovery', async () => {
    const duplicateData = [
      { jl_no: '10', name_en: 'Duplicate', name_bn: 'ডুপ্লিকেট' },
      { jl_no: '10', name_en: 'Duplicate', name_bn: 'ডুপ্লিকেট' }
    ];

    (fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(duplicateData)
    });

    const mouzas = await geoDiscovery.discoverMouzas('upz-test');
    
    expect(mouzas).toHaveLength(1);
  });

  it('Scenario 8: Should evaluate Smart Batch Scheduler 2 AM - 6 AM work window accurately', () => {
    const config: SmartSchedulerConfig = {
      enabled: true,
      startTime: '02:00',
      endTime: '06:00',
      timezoneMode: 'BD_STANDARD',
      autoPauseOutsideWindow: true,
      autoRetryFailedOnWindowStart: true,
    };

    // 03:30 AM BST (which is 21:30 UTC the previous day)
    const insideBstDate = new Date('2026-11-04T21:30:00Z');
    const insideEval = evaluateWorkWindowStatus(config, insideBstDate);
    expect(insideEval.isWithinWindow).toBe(true);
    expect(insideEval.minutesUntilEnd).toBe(150); // 2h 30m left until 06:00
    expect(insideEval.portalTrafficEstimate).toBe('OFF_PEAK_OPTIMAL');

    // 14:00 PM BST (which is 08:00 UTC)
    const outsideBstDate = new Date('2026-11-05T08:00:00Z');
    const outsideEval = evaluateWorkWindowStatus(config, outsideBstDate);
    expect(outsideEval.isWithinWindow).toBe(false);
    expect(outsideEval.minutesUntilStart).toBe(12 * 60); // 12 hours until 2:00 AM next day
    expect(outsideEval.portalTrafficEstimate).toBe('PEAK_PORTAL_LOAD');
  });

  it('Scenario 9: Should dynamically tune concurrency up on fast latency and back off on timeouts', () => {
    let config: ProxyConfig = {
      preferredMode: 'SERVER_EXPRESS_RELAY',
      termuxProxyUrl: 'http://127.0.0.1:8080/proxy',
      customCloudflareProxyUrl: '',
      concurrency: 3,
      minDelayMs: 120,
      maxDelayMs: 280,
      autoTuneConcurrency: true,
    };
    let telemetry = createInitialConcurrencyTelemetry(config);

    // 2 consecutive fast responses (240ms and 210ms) should scale concurrency from 3 -> 7 (TURBO_7X)
    const step1 = evaluateAutoConcurrencyStep({
      currentConfig: config,
      telemetry,
      sample: { latencyMs: 240, httpStatus: 200, timedOut: false },
    });
    config = step1.nextConfig;
    telemetry = step1.nextTelemetry;
    expect(config.concurrency).toBe(3);

    const step2 = evaluateAutoConcurrencyStep({
      currentConfig: config,
      telemetry,
      sample: { latencyMs: 210, httpStatus: 200, timedOut: false },
    });
    config = step2.nextConfig;
    telemetry = step2.nextTelemetry;
    expect(step2.changed).toBe(true);
    expect(config.concurrency).toBe(7);
    expect(telemetry.regime).toBe('TURBO_7X');
    expect(telemetry.totalScaleUps).toBe(1);

    // Hard timeout (timedOut: true, HTTP 0) should immediately back off from 7 -> 2
    const step3 = evaluateAutoConcurrencyStep({
      currentConfig: config,
      telemetry,
      sample: { latencyMs: 8005, httpStatus: 0, timedOut: true },
    });
    config = step3.nextConfig;
    telemetry = step3.nextTelemetry;
    expect(step3.changed).toBe(true);
    expect(config.concurrency).toBe(2);
    expect(telemetry.regime).toBe('BALANCED_2X');
    expect(telemetry.totalBackoffs).toBe(1);
  });

  it('Scenario 10: Should compute Average Fetch Latency (ms) window over the last 50 tasks for D3 chart', () => {
    const mockTasks: QueueTask[] = Array.from({ length: 65 }, (_, idx) => ({
      id: `task-${idx + 1}`,
      endpointType: 'mouza-vittik-khatian',
      docType: 'MOUZA_KHATIAN_BOOK',
      divisionNameEn: 'Chattogram',
      districtNameEn: 'Brahmanbaria',
      districtNameBn: 'ব্রাহ্মণবাড়িয়া',
      upazilaNameEn: 'Nabinagar',
      upazilaNameBn: 'নবীনগর',
      unionNameEn: 'Nabinagar',
      unionNameBn: 'নবীনগর',
      mouzaId: `mz-${idx + 1}`,
      mouzaJlNo: String(idx + 1),
      mouzaNameEn: `Mouza ${idx + 1}`,
      mouzaNameBn: `মৌজা ${idx + 1}`,
      surveyType: 'RS',
      fileName: `mouza_${idx + 1}.pdf`,
      targetUrl: `https://eporcha.tech/mouza/${idx + 1}`,
      status: 'CACHED_INDEXEDDB',
      httpStatus: 200,
      // Latency improves from 900ms down to 300ms across the 65 tasks
      latencyMs: Math.max(250, 900 - idx * 8),
      pdfVerified: true,
      createdAt: new Date(1700000000000 + idx * 1000).toISOString(),
      updatedAt: new Date(1700000000000 + idx * 1000).toISOString(),
      retryCount: 0,
    }));

    const window50 = computeLatencyTrendWindow(mockTasks, 50);
    expect(window50.points).toHaveLength(50);
    expect(window50.points[0].taskId).toBe('task-16'); // Last 50 of 65 (tasks 16..65)
    expect(window50.points[49].taskId).toBe('task-65');
    expect(window50.points[49].sequenceIndex).toBe(50);
    expect(window50.overallAverageMs).toBeGreaterThan(0);
    expect(window50.trendDirection).toBe('IMPROVING');
  });

  it('Scenario 11: Should trigger Smart Pause on 3 consecutive timeouts or >3000ms spike exceeding 5 minutes', () => {
    const config: SmartPauseConfig = {
      enabled: true,
      actionMode: 'AUTO_SUSPEND_AND_NOTIFY',
      consecutiveTimeoutsThreshold: 3,
      sustainedLatencyThresholdMs: 3000,
      sustainedDurationMinutes: 5,
      maxTaskRetryBudget: 3,
    };

    // Part A: 3 consecutive timeouts trigger CONSECUTIVE_TIMEOUTS
    let stateA = createInitialSmartPauseState();
    stateA = evaluateSmartPauseStep({
      config,
      currentState: stateA,
      sample: { latencyMs: 8000, httpStatus: 0, timedOut: true, timestampMs: 1000 },
    }).nextState;
    expect(stateA.consecutiveTimeouts).toBe(1);
    expect(stateA.isTriggered).toBe(false);

    stateA = evaluateSmartPauseStep({
      config,
      currentState: stateA,
      sample: { latencyMs: 8000, httpStatus: 504, timedOut: true, timestampMs: 2000 },
    }).nextState;
    expect(stateA.consecutiveTimeouts).toBe(2);
    expect(stateA.isTriggered).toBe(false);

    const stepA3 = evaluateSmartPauseStep({
      config,
      currentState: stateA,
      sample: { latencyMs: 8000, httpStatus: 0, timedOut: true, timestampMs: 3000 },
    });
    expect(stepA3.newlyTriggered).toBe(true);
    expect(stepA3.shouldSuspendQueue).toBe(true);
    expect(stepA3.nextState.isTriggered).toBe(true);
    expect(stepA3.nextState.triggerReason).toBe('CONSECUTIVE_TIMEOUTS');

    // Part B: Sustained latency spike > 3000ms for more than 5 minutes (> 300,000ms)
    let stateB = createInitialSmartPauseState();
    const startTs = 1_700_000_000_000;
    stateB = evaluateSmartPauseStep({
      config,
      currentState: stateB,
      sample: { latencyMs: 3450, httpStatus: 200, timedOut: false, timestampMs: startTs },
    }).nextState;
    expect(stateB.isTriggered).toBe(false);

    // At +4m 30s (270,000ms): still under 5 minutes
    stateB = evaluateSmartPauseStep({
      config,
      currentState: stateB,
      sample: { latencyMs: 3600, httpStatus: 200, timedOut: false, timestampMs: startTs + 270_000 },
    }).nextState;
    expect(stateB.isTriggered).toBe(false);

    // At +5m 05s (305,000ms): exceeds 5 minutes -> triggers SUSTAINED_LATENCY_SPIKE
    const stepB3 = evaluateSmartPauseStep({
      config,
      currentState: stateB,
      sample: { latencyMs: 3800, httpStatus: 200, timedOut: false, timestampMs: startTs + 305_000 },
    });
    expect(stepB3.newlyTriggered).toBe(true);
    expect(stepB3.shouldSuspendQueue).toBe(true);
    expect(stepB3.nextState.isTriggered).toBe(true);
    expect(stepB3.nextState.triggerReason).toBe('SUSTAINED_LATENCY_SPIKE');
  });

  it('Scenario 12: Should enforce per-task retry budget for transient 5xx failures and flag permanent 4xx immediately', () => {
    const transientFailedTask: QueueTask = {
      id: 'task-transient-503',
      endpointType: 'mouza-vittik-khatian',
      docType: 'MOUZA_KHATIAN_BOOK',
      divisionNameEn: 'Chattogram',
      districtNameEn: 'Brahmanbaria',
      districtNameBn: 'ব্রাহ্মণবাড়িয়া',
      upazilaNameEn: 'Nabinagar',
      upazilaNameBn: 'নবীনগর',
      unionNameEn: 'Nabinagar',
      unionNameBn: 'নবীনগর',
      mouzaId: 'mz-1',
      mouzaJlNo: '1',
      mouzaNameEn: 'Nabinagar',
      mouzaNameBn: 'নবীনগর',
      surveyType: 'RS',
      fileName: 'transient_503.pdf',
      targetUrl: 'https://eporcha.tech/transient-503',
      status: 'FAILED_RETRY',
      httpStatus: 503,
      pdfVerified: false,
      errorMessage: 'HTTP 503 Service Unavailable from eporcha.tech',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      retryCount: 0,
    };

    // Failure #1 (retryCount 0 -> 1 of 3): auto-requeued as QUEUED
    const attempt1 = applyTaskRetryBudgetPolicy(transientFailedTask, 3);
    expect(attempt1.autoRequeued).toBe(true);
    expect(attempt1.flaggedPermanentFailure).toBe(false);
    expect(attempt1.nextTask.status).toBe('QUEUED');
    expect(attempt1.nextTask.retryCount).toBe(1);

    // Failure #2 (retryCount 1 -> 2 of 3): auto-requeued as QUEUED
    const attempt2 = applyTaskRetryBudgetPolicy(
      { ...attempt1.nextTask, status: 'FAILED_RETRY', httpStatus: 503 },
      3
    );
    expect(attempt2.autoRequeued).toBe(true);
    expect(attempt2.flaggedPermanentFailure).toBe(false);
    expect(attempt2.nextTask.status).toBe('QUEUED');
    expect(attempt2.nextTask.retryCount).toBe(2);

    // Failure #3 (retryCount 2 -> 3 of 3): budget exhausted -> flagged PERMANENT_FAILURE
    const attempt3 = applyTaskRetryBudgetPolicy(
      { ...attempt2.nextTask, status: 'FAILED_RETRY', httpStatus: 503 },
      3
    );
    expect(attempt3.autoRequeued).toBe(false);
    expect(attempt3.flaggedPermanentFailure).toBe(true);
    expect(attempt3.nextTask.status).toBe('PERMANENT_FAILURE');
    expect(attempt3.nextTask.retryCount).toBe(3);

    // Permanent HTTP 404/403 should fail immediately on first attempt without exhausting retry cycles
    const permanent404Task: QueueTask = {
      ...transientFailedTask,
      id: 'task-dead-link',
      status: 'NOT_AVAILABLE_ON_EPORCHA_TECH',
      httpStatus: 404,
      errorMessage: 'HTTP 404 Not Found',
    };
    const permOutcome = applyTaskRetryBudgetPolicy(permanent404Task, 3);
    expect(permOutcome.autoRequeued).toBe(false);
    expect(permOutcome.flaggedPermanentFailure).toBe(true);
    expect(permOutcome.nextTask.status).toBe('PERMANENT_FAILURE');

    // Calling retryFailedTasks must NOT re-queue PERMANENT_FAILURE tasks
    const retryBatch = retryFailedTasks([attempt3.nextTask, permOutcome.nextTask], 3);
    expect(retryBatch.retriedCount).toBe(0);
    expect(retryBatch.updatedTasks[0].status).toBe('PERMANENT_FAILURE');
    expect(retryBatch.updatedTasks[1].status).toBe('PERMANENT_FAILURE');
  });

  it('Scenario 11: Should query eporcha.tech URL for Upazila Mouzas, report the found count, and auto-select all discovered Mouzas', async () => {
    const mockKasbaData = {
      success: true,
      status_code: 200,
      message: 'Fetch Successfully',
      data: Array.from({ length: 150 }, (_, i) => ({
        ID: 300000 + i,
        MOUZA_ID: 50000 + i,
        MOUZA_NAME: `মৌজা ${i + 1}`,
        UUID: `uuid-${i + 1}`,
        JL_NUMBER: String(i + 1),
        SURVEY_NAME_EN: `Mouza ${i + 1}`,
        UPAZILA_NAME: 'কসবা',
      })),
    };

    (fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockKasbaData),
    });

    const summary = await geoDiscovery.queryMouzasFromPortalUrl('upz-kasba', 'dist-brahmanbaria');

    expect(summary.totalFound).toBe(150);
    expect(summary.mouzas).toHaveLength(150);
    expect(summary.portalUrl).toContain('DISTRICT_BBS_CODE=12');
    expect(summary.portalUrl).toContain('UPAZILA_BBS_CODE=63');

    // Verify all 150 Mouzas have proper structure and zero capping
    expect(summary.mouzas[0].jlNo).toBe('1');
    expect(summary.mouzas[149].jlNo).toBe('150');
  });

  it('Scenario 12: Should query eporcha.tech URL for District Upazilas, report total found Upazilas, and return all of them for the cascading menu', async () => {
    const mockCumillaUpazilas = {
      success: true,
      status_code: 200,
      message: 'Fetch Successfully',
      data: Array.from({ length: 17 }, (_, i) => ({
        ID: 120000 + i,
        NAME: `উপজেলা ${i + 1}`,
        NAME_EN: `UPAZILA ${i + 1}`,
        BBS_CODE: String(i + 1).padStart(2, '0'),
        DISTRICT_BBS_CODE: '19',
      })),
    };

    (fetch as any).mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(mockCumillaUpazilas),
    });

    const summary = await geoDiscovery.queryUpazilasFromPortalUrl('dist-cumilla');

    expect(summary.totalFound).toBe(17);
    expect(summary.upazilas).toHaveLength(17);
    expect(summary.upazilas[0].nameEn).toBe('Upazila 1');
    expect(summary.upazilas[16].nameEn).toBe('Upazila 17');
    expect(summary.sourceStatus).toBe('LIVE_SOURCE');
    expect(summary.isLive).toBe(true);
  });

  it('Scenario 13: Rejects HTML login pages, empty bodies, and HTTP failures cleanly without faking live success', async () => {
    (fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.resolve('<!DOCTYPE html><html><body>Login Required</body></html>'),
    });

    const htmlSummary = await geoDiscovery.queryMouzasFromPortalUrl('upz-kasba', 'dist-brahmanbaria');
    expect(htmlSummary.isLive).toBe(false);
    expect(htmlSummary.sourceStatus).toBe('FAILED');
    expect(htmlSummary.totalFound).toBe(0);
    expect(htmlSummary.errorMessage).toMatch(/HTML/i);

    (fetch as any).mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.resolve('   '),
    });

    const emptySummary = await geoDiscovery.queryMouzasFromPortalUrl('upz-kasba', 'dist-brahmanbaria');
    expect(emptySummary.isLive).toBe(false);
    expect(emptySummary.sourceStatus).toBe('FAILED');
    expect(emptySummary.errorMessage).toMatch(/Empty/i);

    (fetch as any).mockResolvedValue({
      ok: false,
      status: 500,
      text: () => Promise.resolve('Internal Server Error'),
    });

    const httpErrSummary = await geoDiscovery.queryMouzasFromPortalUrl('upz-kasba', 'dist-brahmanbaria');
    expect(httpErrSummary.isLive).toBe(false);
    expect(httpErrSummary.sourceStatus).toBe('FAILED');
    expect(httpErrSummary.errorMessage).toMatch(/500/);
  });

  it('Scenario 14: Enforces strict parent-district match and handles duplicate/colliding codes safely', async () => {
    // Attempt to query a Dhaka Upazila while constrained to Brahmanbaria district must NOT return wrong district data
    const wrongParentSummary = await geoDiscovery.queryMouzasFromPortalUrl(
      'upz-savar',
      'dist-brahmanbaria'
    );
    expect(wrongParentSummary.isLive).toBe(false);
    expect(wrongParentSummary.totalFound).toBe(0);
    expect(wrongParentSummary.sourceStatus).toBe('NOT_FOUND');

    // Duplicate Upazila codes returned by upstream JSON are deduplicated cleanly
    (fetch as any).mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          data: [
            { ID: 101, NAME: 'কসবা', NAME_EN: 'KASBA', BBS_CODE: '63', DISTRICT_BBS_CODE: '12' },
            { ID: 101, NAME: 'কসবা', NAME_EN: 'KASBA', BBS_CODE: '63', DISTRICT_BBS_CODE: '12' },
          ],
        }),
    });

    const dedupedUpazilas = await geoDiscovery.queryUpazilasFromPortalUrl('dist-brahmanbaria');
    expect(dedupedUpazilas.upazilas).toHaveLength(1);
    expect(dedupedUpazilas.sourceStatus).toBe('LIVE_SOURCE');
  });

  it('Scenario 15: Uses CapacitorHttp directly on native Android APK without hitting /api/eporcha-proxy', async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);

    try {
      vi.mocked(CapacitorHttp.get).mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'application/json' },
        url: 'https://eporcha.tech/api/dlrms/upazilas?DISTRICT_BBS_CODE=12',
        data: {
          success: true,
          status_code: 200,
          data: [
            { ID: 123623, NAME: 'কসবা', NAME_EN: 'KASBA', BBS_CODE: '63', DISTRICT_BBS_CODE: '12' },
          ],
        },
      });

      const upzSummary = await geoDiscovery.queryUpazilasFromPortalUrl('dist-brahmanbaria');
      expect(upzSummary.isLive).toBe(true);
      expect(upzSummary.sourceStatus).toBe('LIVE_SOURCE');
      expect(upzSummary.upazilas[0].nameEn).toBe('Kasba');
      expect(CapacitorHttp.get).toHaveBeenCalledWith(
        expect.objectContaining({
          url: 'https://eporcha.tech/api/dlrms/upazilas?DISTRICT_BBS_CODE=12',
        })
      );
      expect(fetch).not.toHaveBeenCalled();

      vi.mocked(CapacitorHttp.get).mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'application/json' },
        url: 'https://eporcha.tech/api/dlrms/mouzas/jl-numbers?DISTRICT_BBS_CODE=12&UPAZILA_BBS_CODE=63',
        data: {
          success: true,
          status_code: 200,
          data: [
            { ID: 360057, MOUZA_ID: 52473, MOUZA_NAME: 'আমখার', JL_NUMBER: '1' },
            { ID: 360012, MOUZA_ID: 48822, MOUZA_NAME: 'ডাবইঘর', JL_NUMBER: '2' },
          ],
        },
      });

      const mouzaSummary = await geoDiscovery.queryMouzasFromPortalUrl('upz-kasba', 'dist-brahmanbaria');
      expect(mouzaSummary.isLive).toBe(true);
      expect(mouzaSummary.sourceStatus).toBe('LIVE_SOURCE');
      expect(mouzaSummary.totalFound).toBe(2);
      expect(mouzaSummary.mouzas[0].nameBn).toBe('আমখার');
      expect(fetch).not.toHaveBeenCalled();

      // Upstream HTML returned natively must still be rejected cleanly
      vi.mocked(CapacitorHttp.get).mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'text/html' },
        url: 'https://eporcha.tech/api/dlrms/mouzas/jl-numbers',
        data: '<!DOCTYPE html><html><body>Cloudflare Challenge</body></html>',
      });

      const htmlFail = await geoDiscovery.queryMouzasFromPortalUrl('upz-kasba', 'dist-brahmanbaria');
      expect(htmlFail.isLive).toBe(false);
      expect(htmlFail.sourceStatus).toBe('FAILED');
      expect(htmlFail.errorMessage).toMatch(/HTML/i);
    } finally {
      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    }
  });

  it('Scenario 16: Resolves romanization variance (Bancharampur -> BANCHHARAMPUR) and carries live BBS codes into Mouza lookup', async () => {
    const bbs = geoDiscovery.findUpazilaBbs('upz-bancharampur', 'dist-brahmanbaria');
    expect(bbs).not.toBeNull();
    expect(bbs?.DISTRICT_BBS_CODE).toBe('12');
    expect(bbs?.BBS_CODE).toBe('04');

    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    try {
      vi.mocked(CapacitorHttp.get).mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'application/json' },
        url: 'https://eporcha.tech/api/dlrms/upazilas?DISTRICT_BBS_CODE=12',
        data: {
          success: true,
          data: [
            { ID: 999999, NAME: 'বিজয়নগর', NAME_EN: 'BIJOYNAGAR NEW', BBS_CODE: '91', DISTRICT_BBS_CODE: '12' },
          ],
        },
      });

      const upzRes = await geoDiscovery.queryUpazilasFromPortalUrl('dist-brahmanbaria');
      expect(upzRes.upazilas[0].bbsCode).toBe('91');
      expect(upzRes.upazilas[0].districtBbsCode).toBe('12');

      vi.mocked(CapacitorHttp.get).mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'application/json' },
        url: 'https://eporcha.tech/api/dlrms/mouzas/jl-numbers?DISTRICT_BBS_CODE=12&UPAZILA_BBS_CODE=91',
        data: {
          success: true,
          data: [{ ID: 1, MOUZA_NAME: 'নতুন মৌজা', JL_NUMBER: '7' }],
        },
      });

      const mzRes = await geoDiscovery.queryMouzasFromPortalUrl(
        upzRes.upazilas[0].id,
        'dist-brahmanbaria',
        {
          bbsCode: upzRes.upazilas[0].bbsCode,
          districtBbsCode: upzRes.upazilas[0].districtBbsCode,
        }
      );
      expect(mzRes.isLive).toBe(true);
      expect(mzRes.portalUrl).toContain('DISTRICT_BBS_CODE=12&UPAZILA_BBS_CODE=91');
      expect(mzRes.totalFound).toBe(1);
    } finally {
      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    }
  });

  it('Scenario 17: Intercepts eporcha.tech HTML, malformed JSON, HTTP/network errors and captures headers/status/rawBody cleanly', async () => {
    const captured: GeoFetchDebugEntry[] = [];
    const savedFetch = globalThis.fetch;

    // 1. Non-eporcha URL must pass through silently even on HTTP 500 HTML
    const nonEporchaResp = new Response('<html>500</html>', {
      status: 500,
      statusText: 'Internal Server Error',
      headers: { 'content-type': 'text/html' },
    });
    const proxyHtmlResp = new Response('<!DOCTYPE html><html><body>WAF Challenge</body></html>', {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'text/html; charset=utf-8', server: 'cloudflare' },
    });
    const malformedJsonResp = new Response('{"broken":', {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
    });

    const baseFetch = vi
      .fn()
      .mockResolvedValueOnce(nonEporchaResp)
      .mockResolvedValueOnce(proxyHtmlResp)
      .mockResolvedValueOnce(malformedJsonResp)
      .mockRejectedValueOnce(new Error('ECONNRESET'));

    globalThis.fetch = baseFetch as unknown as typeof fetch;

    const uninstall = installEporchaFetchInterceptor((entry) => {
      captured.push(entry);
    });

    try {
      // Non-eporcha ignored
      const resOther = await globalThis.fetch('/api/github-release-check');
      expect(resOther.status).toBe(500);
      expect(captured).toHaveLength(0);

      // /api/eporcha-proxy HTML 200 captured AND caller response remains readable
      const targetUrl = 'https://eporcha.tech/api/dlrms/mouzas/jl-numbers?DISTRICT_BBS_CODE=19&UPAZILA_BBS_CODE=81';
      const resProxy = await globalThis.fetch(`/api/eporcha-proxy?url=${encodeURIComponent(targetUrl)}`);
      expect(await resProxy.text()).toContain('WAF Challenge');
      expect(captured).toHaveLength(1);
      expect(captured[0]).toMatchObject({
        transport: 'FETCH_PROXY',
        targetUrl,
        httpStatus: 200,
        statusText: 'OK',
      });
      expect(captured[0].headers['content-type']).toContain('text/html');
      expect(captured[0].headers.server).toBe('cloudflare');
      expect(captured[0].rawBody).toContain('WAF Challenge');
      expect(captured[0].errorMessage).toMatch(/HTML/i);

      // Direct eporcha.tech malformed JSON captured
      const directUrl = 'https://eporcha.tech/api/dlrms/upazilas?DISTRICT_BBS_CODE=19';
      const resMalformed = await globalThis.fetch(directUrl);
      expect(await resMalformed.text()).toBe('{"broken":');
      expect(captured).toHaveLength(2);
      expect(captured[1]).toMatchObject({
        transport: 'FETCH_DIRECT',
        targetUrl: directUrl,
        httpStatus: 200,
        rawBody: '{"broken":',
      });
      expect(captured[1].errorMessage).toMatch(/Malformed JSON/i);

      // Network failure captured & rethrown
      await expect(globalThis.fetch(directUrl)).rejects.toThrow('ECONNRESET');
      expect(captured).toHaveLength(3);
      expect(captured[2]).toMatchObject({
        transport: 'FETCH_DIRECT',
        httpStatus: 0,
        errorMessage: 'ECONNRESET',
      });
    } finally {
      uninstall();
      expect(globalThis.fetch).toBe(baseFetch);
      globalThis.fetch = savedFetch;
    }

    // 2. Native CapacitorHttp HTTP 403 HTML failure emits via geoDiscovery.onDebugError and debugDiagnostic
    const serviceCaptured: GeoFetchDebugEntry[] = [];
    const unsubscribe = geoDiscovery.onDebugError((entry) => {
      serviceCaptured.push(entry);
    });
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);

    try {
      vi.mocked(CapacitorHttp.get).mockResolvedValueOnce({
        status: 403,
        headers: { server: 'cloudflare', 'content-type': 'text/html', 'cf-ray': 'abc123-DAC' },
        url: 'https://eporcha.tech/api/dlrms/mouzas/jl-numbers?DISTRICT_BBS_CODE=19&UPAZILA_BBS_CODE=81',
        data: '<!DOCTYPE html><html><title>Just a moment...</title></html>',
      });

      const failSummary = await geoDiscovery.queryMouzasFromPortalUrl('upz-muradnagar', 'dist-cumilla');
      expect(failSummary.isLive).toBe(false);
      expect(failSummary.sourceStatus).toBe('FAILED');
      expect(failSummary.debugDiagnostic).toBeDefined();
      expect(failSummary.debugDiagnostic).toMatchObject({
        transport: 'CAPACITOR_NATIVE_HTTP',
        httpStatus: 403,
      });
      expect(failSummary.debugDiagnostic?.headers['cf-ray']).toBe('abc123-DAC');
      expect(failSummary.debugDiagnostic?.rawBody).toContain('Just a moment...');
      expect(serviceCaptured).toHaveLength(1);
      expect(serviceCaptured[0].id).toBe(failSummary.debugDiagnostic?.id);
    } finally {
      unsubscribe();
      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    }
  });

  it('Scenario 18: Handles getter-only Window/globalThis fetch descriptor without throwing TypeError', async () => {
    const originalDesc = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
    const getterCaptured: GeoFetchDebugEntry[] = [];
    const getterFetchImpl = vi.fn().mockResolvedValue(
      new Response('<html>Blocked</html>', {
        status: 403,
        statusText: 'Forbidden',
        headers: { 'content-type': 'text/html' },
      })
    );

    // Simulate browser/iframe Window where `fetch` has only a getter (no setter)
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      enumerable: true,
      get: () => getterFetchImpl as unknown as typeof fetch,
    });

    const uninstall = installEporchaFetchInterceptor((entry) => {
      getterCaptured.push(entry);
    });

    try {
      const res = await globalThis.fetch('https://eporcha.tech/api/dlrms/upazilas?DISTRICT_BBS_CODE=19');
      expect(res.status).toBe(403);
      expect(getterCaptured).toHaveLength(1);
      expect(getterCaptured[0].httpStatus).toBe(403);
      expect(getterCaptured[0].rawBody).toContain('Blocked');
    } finally {
      uninstall();
      const restoredDesc = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
      expect(typeof restoredDesc?.get).toBe('function');
      if (originalDesc) {
        Object.defineProperty(globalThis, 'fetch', originalDesc);
      }
    }
  });

  it('Scenario 19: Normalizes leading-zero BBS codes (4 vs 04) and Bengali names, and retries native 403 via portal CookieJar handshake', async () => {
    // 1. Leading-zero numeric BBS lookup ("4" -> "04" Banchharampur) & Bengali name ("কসবা" -> "63")
    const leadingZeroBbs = geoDiscovery.findUpazilaBbs('4', 'dist-brahmanbaria');
    expect(leadingZeroBbs).not.toBeNull();
    expect(leadingZeroBbs?.BBS_CODE).toBe('04');
    expect(leadingZeroBbs?.DISTRICT_BBS_CODE).toBe('12');

    const bengaliMatch = geoDiscovery.findUpazilaBbs('কসবা', '12');
    expect(bengaliMatch).not.toBeNull();
    expect(bengaliMatch?.BBS_CODE).toBe('63');

    // 2. Native CapacitorHttp 403 -> Handshake sets session cookie -> Retry includes Cookie header & succeeds
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    try {
      vi.mocked(CapacitorHttp.get)
        .mockResolvedValueOnce({
          status: 403,
          headers: { 'content-type': 'text/html' },
          url: 'https://eporcha.tech/api/dlrms/mouzas/jl-numbers?DISTRICT_BBS_CODE=12&UPAZILA_BBS_CODE=04',
          data: '<html>Session Required</html>',
        })
        .mockResolvedValueOnce({
          status: 200,
          headers: {
            'set-cookie': 'eporcha_session=abc123; Path=/; HttpOnly, XSRF-TOKEN=tok999; Path=/',
          },
          url: 'https://eporcha.tech/',
          data: '<html>Portal Home</html>',
        })
        .mockResolvedValueOnce({
          status: 200,
          headers: { 'content-type': 'application/json' },
          url: 'https://eporcha.tech/api/dlrms/mouzas/jl-numbers?DISTRICT_BBS_CODE=12&UPAZILA_BBS_CODE=04',
          data: {
            success: true,
            data: [{ ID: 501, MOUZA_NAME: 'বাঞ্ছারামপুর', JL_NUMBER: '12' }],
          },
        });

      const summary = await geoDiscovery.queryMouzasFromPortalUrl('upz-4', 'dist-brahmanbaria');
      expect(summary.isLive).toBe(true);
      expect(summary.sourceStatus).toBe('LIVE_SOURCE');
      expect(summary.portalUrl).toContain('DISTRICT_BBS_CODE=12&UPAZILA_BBS_CODE=04');
      expect(summary.totalFound).toBe(1);
      expect(summary.mouzas[0].nameBn).toBe('বাঞ্ছারামপুর');

      // Verify 3rd call (retry) carried Cookie header from handshake
      const retryCallArgs = vi.mocked(CapacitorHttp.get).mock.calls[2][0];
      expect(retryCallArgs.connectTimeout).toBe(20000);
      expect(retryCallArgs.readTimeout).toBe(20000);
      expect(retryCallArgs.headers?.Cookie).toContain('eporcha_session=abc123');
      expect(retryCallArgs.headers?.Cookie).toContain('XSRF-TOKEN=tok999');
    } finally {
      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    }
  });

  it('Scenario 20: Falls back to persistent CACHED Mouzas when live portal fails after a prior successful retrieval', async () => {
    const storageMap = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => storageMap.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storageMap.set(k, v);
        },
        removeItem: (k: string) => {
          storageMap.delete(k);
        },
        clear: () => {
          storageMap.clear();
        },
      },
    });

    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(true);
    try {
      // 1. Live fetch populates persistent cache
      vi.mocked(CapacitorHttp.get).mockResolvedValueOnce({
        status: 200,
        headers: { 'content-type': 'application/json' },
        url: 'https://eporcha.tech/api/dlrms/mouzas/jl-numbers?DISTRICT_BBS_CODE=19&UPAZILA_BBS_CODE=81',
        data: {
          success: true,
          data: [
            { ID: 329333, MOUZA_NAME: 'ভাঙ্গানগর', JL_NUMBER: '1' },
            { ID: 329361, MOUZA_NAME: 'চন্দনাইল', JL_NUMBER: '2' },
          ],
        },
      });

      const liveRes = await geoDiscovery.queryMouzasFromPortalUrl('upz-muradnagar', 'dist-cumilla');
      expect(liveRes.sourceStatus).toBe('LIVE_SOURCE');
      expect(liveRes.totalFound).toBe(2);

      // 2. Subsequent offline / HTTP 503 failure falls back to CACHED Mouzas without losing diagnostics
      vi.mocked(CapacitorHttp.get)
        .mockResolvedValueOnce({
          status: 503,
          headers: { 'content-type': 'text/html' },
          url: 'https://eporcha.tech/api/dlrms/mouzas/jl-numbers?DISTRICT_BBS_CODE=19&UPAZILA_BBS_CODE=81',
          data: 'Service Unavailable',
        })
        .mockResolvedValueOnce({
          status: 503,
          headers: { 'content-type': 'text/html' },
          url: 'https://eporcha.tech/api/dlrms/mouzas/jl-numbers?DISTRICT_BBS_CODE=19&UPAZILA_BBS_CODE=81',
          data: 'Service Unavailable',
        });

      const cachedRes = await geoDiscovery.queryMouzasFromPortalUrl('upz-muradnagar', 'dist-cumilla');
      expect(cachedRes.isLive).toBe(false);
      expect(cachedRes.sourceStatus).toBe('CACHED');
      expect(cachedRes.totalFound).toBe(2);
      expect(cachedRes.mouzas[0].nameBn).toBe('ভাঙ্গানগর');
      expect(cachedRes.httpStatus).toBe(503);
      expect(cachedRes.errorMessage).toMatch(/503/);
    } finally {
      vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
      if (prevStorage === undefined) {
        delete (globalThis as { localStorage?: Storage }).localStorage;
      } else {
        Object.defineProperty(globalThis, 'localStorage', {
          configurable: true,
          value: prevStorage,
        });
      }
    }
  });

  it('Scenario 21: Ensures Bengali mouza names and query parameters are single-encoded without double-encoding (%25)', () => {
    const mouza: MouzaNode = {
      id: 'mz-dhon',
      jlNo: '45',
      nameEn: 'Dhonpatikhola',
      nameBn: 'ধনপতিখোলা',
      unionNameEn: 'Union',
      unionNameBn: 'ইউনিয়ন',
      availableSurveys: ['RS'],
      estimatedKhatians: 50,
      estimatedDags: 100,
      mapSheets: [1],
    };
    const targetUrl = buildEporchaTargetUrl({
      endpointType: 'mouza-vittik-khatian',
      divisionSlug: 'chattogram',
      districtSlug: 'cumilla',
      upazilaSlug: 'muradnagar',
      mouza,
      surveyType: 'RS',
      bookStyle: { layout: 'new', colorMode: 'color' },
    });
    expect(targetUrl).not.toContain('%25');
    expect(targetUrl).toContain('mouza=dhonpatikhola');
  });

  it('Scenario 22: Parses __NEXT_DATA__ embedded JSON from HTML fallback response gracefully', async () => {
    vi.mocked(Capacitor.isNativePlatform).mockReturnValue(false);
    const htmlWithNextData = `
      <!DOCTYPE html>
      <html>
        <head><title>Next.js Page</title></head>
        <body>
          <script id="__NEXT_DATA__" type="application/json">
            {"props":{"pageProps":{"mouzas":[{"jl_no":"12","name_en":"Test","name_bn":"টেস্ট"}]}}}
          </script>
        </body>
      </html>
    `;
    (fetch as any).mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-type': 'text/html' }),
      text: () => Promise.resolve(htmlWithNextData),
    });

    const res = await (geoDiscovery as any).fetchPortalJson('https://eporcha.tech/api/test');
    expect(res).toBeDefined();
    expect(res.mouzas).toHaveLength(1);
    expect(res.mouzas[0].name_en).toBe('Test');
  });
});

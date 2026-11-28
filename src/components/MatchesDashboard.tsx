import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCheck,
  CheckCircle2,
  Download,
  ExternalLink,
  FileCheck2,
  FileText,
  Flag,
  GitCompareArrows,
  HelpCircle,
  Layers,
  List,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  CategorizedInheritanceResults,
  InheritanceMatchResult,
  MatchDiscrepancyReport,
  MatchExportColumnConfig,
  MatchExportColumnKey,
  MatchExportOptions,
  NameDiffSegment,
  PotentialMatchGroup,
  UnresolvedInheritanceItem,
} from '../types/land';
import {
  cloneDefaultMatchExportColumns,
  computeMatchDiscrepancyReport,
  DEFAULT_MATCH_EXPORT_OPTIONS,
  generateConfirmedMatchesReportPdfBlob,
  generateMatchedResultsCsv,
  generateMatchedResultsPdfBlob,
  loadMatchExportColumns,
  loadMatchExportOptions,
  resolveActiveExportColumns,
  saveMatchExportColumns,
  saveMatchExportOptions,
  triggerMatchExportDownload,
} from '../services/inheritanceMatchService';

export type DashboardCategoryTab = 'CONFIRMED' | 'PARTIAL' | 'UNRESOLVED';

const NameDiffTokens: React.FC<{
  segments: NameDiffSegment[];
  baseClassName?: string;
}> = ({ segments, baseClassName = 'text-white' }) => {
  if (!segments || segments.length === 0) {
    return <span className={baseClassName}>—</span>;
  }

  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1 gap-y-0.5">
      {segments.map((seg, idx) => {
        if (seg.status === 'VARIATION') {
          return (
            <span
              key={`${seg.text}_${idx}`}
              title="Spelling variation between certificate and land record"
              className="bg-amber-500/20 text-amber-200 underline decoration-amber-400 decoration-2 underline-offset-2 rounded px-1 font-semibold"
            >
              {seg.text}
            </span>
          );
        }
        if (seg.status === 'EXTRA' || seg.status === 'MISSING') {
          return (
            <span
              key={`${seg.text}_${idx}`}
              title="Name token missing or extra on the other side"
              className="bg-rose-500/20 text-rose-200 underline decoration-rose-400 decoration-2 underline-offset-2 rounded px-1 font-semibold"
            >
              {seg.text}
            </span>
          );
        }
        if (seg.status === 'HONORIFIC') {
          return (
            <span
              key={`${seg.text}_${idx}`}
              title="Honorific prefix ignored during matching"
              className="text-slate-400"
            >
              {seg.text}
            </span>
          );
        }
        return (
          <span key={`${seg.text}_${idx}`} className={baseClassName}>
            {seg.text}
          </span>
        );
      })}
    </span>
  );
};

export function resolveMatchDiffReport(
  m: InheritanceMatchResult
): MatchDiscrepancyReport {
  return (
    m.diffReport ||
    computeMatchDiscrepancyReport({
      recordOwnerName: m.recordOwnerName,
      recordFatherName: m.recordFatherName,
      matchedPersonName: m.matchedPersonName,
      matchedFatherName: m.matchedFatherName,
    })
  );
}

export interface MatchesDashboardProps {
  categorizedResults: CategorizedInheritanceResults;
  flaggedIds: string[];
  removedCount: number;
  initialTab?: DashboardCategoryTab;
  onToggleFlagRecord: (id: string, label: string) => string;
  onRemoveRecord: (id: string, label: string) => string;
  onRestoreRemovedRecords: () => number;
  onOpenLibrary: () => void;
  onOpenUpload: () => void;
  onRunAutoMatch?: () => void;
  isAutoMatchActive?: boolean;
}

export const MatchesDashboard: React.FC<MatchesDashboardProps> = ({
  categorizedResults,
  flaggedIds,
  removedCount,
  initialTab,
  onToggleFlagRecord,
  onRemoveRecord,
  onRestoreRemovedRecords,
  onOpenLibrary,
  onOpenUpload,
  onRunAutoMatch,
  isAutoMatchActive = true,
}) => {
  const [activeTab, setActiveTab] = useState<DashboardCategoryTab>(
    initialTab || 'CONFIRMED'
  );

  useEffect(() => {
    if (initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab]);
  const [resultsDisplayMode, setResultsDisplayMode] = useState<
    'TABLE' | 'GROUPED'
  >('TABLE');
  const [unresolvedSourceFilter, setUnresolvedSourceFilter] = useState<
    'ALL' | 'CERTIFICATE_SUBJECT' | 'KHATIAN_RECORD'
  >('ALL');
  const [matchSearch, setMatchSearch] = useState('');
  const [matchGeoFilter, setMatchGeoFilter] = useState('ALL');
  const [matchTypeFilter, setMatchTypeFilter] = useState('ALL');
  const [matchDiffFilter, setMatchDiffFilter] = useState<
    'ALL' | 'FLAGGED_ONLY' | 'REVIEW_ONLY' | 'HONORIFIC_OR_EXACT'
  >('ALL');
  const [exportCustomizerOpen, setExportCustomizerOpen] = useState(false);
  const [exportColumns, setExportColumns] = useState<
    MatchExportColumnConfig[]
  >(() => loadMatchExportColumns());
  const [exportOptions, setExportOptions] = useState<MatchExportOptions>(() =>
    loadMatchExportOptions()
  );
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const [isDownloadingConfirmedReport, setIsDownloadingConfirmedReport] =
    useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const flaggedIdSet = useMemo(() => new Set(flaggedIds), [flaggedIds]);

  const allMatches = categorizedResults.allMatches;

  const uniqueMatchedGeoNames = useMemo(
    () => Array.from(new Set(allMatches.map((m) => m.geographicalName))),
    [allMatches]
  );

  const reviewDiscrepancyCount = useMemo(
    () =>
      allMatches.filter(
        (m) => resolveMatchDiffReport(m).overallSeverity === 'REVIEW'
      ).length,
    [allMatches]
  );

  const flaggedActiveCount = useMemo(() => {
    let count = 0;
    for (const m of allMatches) {
      if (flaggedIdSet.has(m.matchId)) count++;
    }
    for (const u of categorizedResults.unresolvedItems) {
      if (flaggedIdSet.has(u.unresolvedId)) count++;
    }
    return count;
  }, [allMatches, categorizedResults.unresolvedItems, flaggedIdSet]);

  const tabMatches = useMemo(() => {
    if (activeTab === 'CONFIRMED') return categorizedResults.confirmedMatches;
    if (activeTab === 'PARTIAL') return categorizedResults.partialMatches;
    return [];
  }, [categorizedResults, activeTab]);

  const matchesFilterPredicate = useMemo(() => {
    const q = matchSearch.trim().toLowerCase();
    return (m: InheritanceMatchResult) => {
      if (matchGeoFilter !== 'ALL' && m.geographicalName !== matchGeoFilter) {
        return false;
      }
      if (matchTypeFilter !== 'ALL' && m.matchType !== matchTypeFilter) {
        return false;
      }
      if (matchDiffFilter === 'FLAGGED_ONLY' && !flaggedIdSet.has(m.matchId)) {
        return false;
      }
      const diff = resolveMatchDiffReport(m);
      if (matchDiffFilter === 'REVIEW_ONLY' && diff.overallSeverity !== 'REVIEW') {
        return false;
      }
      if (
        matchDiffFilter === 'HONORIFIC_OR_EXACT' &&
        diff.overallSeverity === 'REVIEW'
      ) {
        return false;
      }
      if (!q) return true;
      return (
        m.recordId.toLowerCase().includes(q) ||
        m.geographicalName.toLowerCase().includes(q) ||
        m.khatianNo.toLowerCase().includes(q) ||
        m.dagNo.toLowerCase().includes(q) ||
        m.recordOwnerName.toLowerCase().includes(q) ||
        m.recordFatherName.toLowerCase().includes(q) ||
        m.matchedPersonName.toLowerCase().includes(q) ||
        m.matchedFatherName.toLowerCase().includes(q) ||
        m.certificateTitle.toLowerCase().includes(q) ||
        m.deceasedName.toLowerCase().includes(q) ||
        diff.summaryLabel.toLowerCase().includes(q)
      );
    };
  }, [matchGeoFilter, matchTypeFilter, matchDiffFilter, matchSearch, flaggedIdSet]);

  const filteredMatches = useMemo(
    () => tabMatches.filter(matchesFilterPredicate),
    [tabMatches, matchesFilterPredicate]
  );

  const confirmedReportMatches = useMemo(() => {
    const q = matchSearch.trim().toLowerCase();
    return categorizedResults.confirmedMatches.filter((m) => {
      if (matchGeoFilter !== 'ALL' && m.geographicalName !== matchGeoFilter) {
        return false;
      }
      if (matchDiffFilter === 'FLAGGED_ONLY' && !flaggedIdSet.has(m.matchId)) {
        return false;
      }
      if (!q) return true;
      const diff = resolveMatchDiffReport(m);
      return (
        m.recordId.toLowerCase().includes(q) ||
        m.geographicalName.toLowerCase().includes(q) ||
        m.khatianNo.toLowerCase().includes(q) ||
        m.dagNo.toLowerCase().includes(q) ||
        m.recordOwnerName.toLowerCase().includes(q) ||
        m.recordFatherName.toLowerCase().includes(q) ||
        m.matchedPersonName.toLowerCase().includes(q) ||
        m.matchedFatherName.toLowerCase().includes(q) ||
        m.certificateTitle.toLowerCase().includes(q) ||
        m.deceasedName.toLowerCase().includes(q) ||
        diff.summaryLabel.toLowerCase().includes(q)
      );
    });
  }, [
    categorizedResults.confirmedMatches,
    matchGeoFilter,
    matchDiffFilter,
    matchSearch,
    flaggedIdSet,
  ]);

  const filteredPotentialGroups: PotentialMatchGroup[] = useMemo(() => {
    if (activeTab === 'UNRESOLVED') return [];
    const groups: PotentialMatchGroup[] = [];
    for (const grp of categorizedResults.groupedPotentialMatches) {
      const scopedRows = grp.matches.filter((m) => {
        if (activeTab === 'CONFIRMED' && m.matchCategory !== 'CONFIRMED') {
          return false;
        }
        if (activeTab === 'PARTIAL' && m.matchCategory === 'CONFIRMED') {
          return false;
        }
        return matchesFilterPredicate(m);
      });
      if (scopedRows.length === 0) continue;
      groups.push({
        ...grp,
        category: activeTab === 'PARTIAL' ? 'PARTIAL' : 'CONFIRMED',
        matchedRecordCount: scopedRows.length,
        matches: scopedRows,
      });
    }
    return groups;
  }, [categorizedResults.groupedPotentialMatches, activeTab, matchesFilterPredicate]);

  const filteredUnresolvedItems: UnresolvedInheritanceItem[] = useMemo(() => {
    const q = matchSearch.trim().toLowerCase();
    return categorizedResults.unresolvedItems.filter((item) => {
      if (
        unresolvedSourceFilter !== 'ALL' &&
        item.itemSource !== unresolvedSourceFilter
      ) {
        return false;
      }
      if (
        matchGeoFilter !== 'ALL' &&
        item.geographicalName &&
        item.geographicalName !== matchGeoFilter
      ) {
        return false;
      }
      if (
        matchDiffFilter === 'FLAGGED_ONLY' &&
        !flaggedIdSet.has(item.unresolvedId)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.unresolvedId.toLowerCase().includes(q) ||
        item.subjectName.toLowerCase().includes(q) ||
        item.subjectFatherName.toLowerCase().includes(q) ||
        item.reasonLabel.toLowerCase().includes(q) ||
        (item.certificateTitle || '').toLowerCase().includes(q) ||
        (item.geographicalName || '').toLowerCase().includes(q) ||
        (item.khatianNo || '').toLowerCase().includes(q) ||
        (item.bestCandidateName || '').toLowerCase().includes(q) ||
        (item.bestCandidateFather || '').toLowerCase().includes(q)
      );
    });
  }, [
    categorizedResults.unresolvedItems,
    unresolvedSourceFilter,
    matchGeoFilter,
    matchDiffFilter,
    matchSearch,
    flaggedIdSet,
  ]);

  const activeExportColumns = useMemo(
    () => resolveActiveExportColumns(exportColumns),
    [exportColumns]
  );

  const handleToggleExportColumn = (key: MatchExportColumnKey) => {
    setExportColumns((prev) => {
      const enabledCount = prev.filter((c) => c.enabled).length;
      const target = prev.find((c) => c.key === key);
      if (target?.enabled && enabledCount <= 1) {
        setFeedback('At least 1 column must remain enabled for export.');
        return prev;
      }
      const next = prev.map((c) =>
        c.key === key ? { ...c, enabled: !c.enabled } : c
      );
      saveMatchExportColumns(next);
      return next;
    });
  };

  const handleUpdateCustomHeader = (
    key: MatchExportColumnKey,
    customHeader: string
  ) => {
    setExportColumns((prev) => {
      const next = prev.map((c) =>
        c.key === key ? { ...c, customHeader } : c
      );
      saveMatchExportColumns(next);
      return next;
    });
  };

  const handleMoveExportColumn = (index: number, direction: 'UP' | 'DOWN') => {
    setExportColumns((prev) => {
      const targetIdx = direction === 'UP' ? index - 1 : index + 1;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(targetIdx, 0, item);
      saveMatchExportColumns(next);
      return next;
    });
  };

  const handleResetExportColumns = () => {
    const defaults = cloneDefaultMatchExportColumns();
    const defaultOpts = { ...DEFAULT_MATCH_EXPORT_OPTIONS };
    setExportColumns(defaults);
    setExportOptions(defaultOpts);
    saveMatchExportColumns(defaults);
    saveMatchExportOptions(defaultOpts);
    setFeedback('Reset export columns and report title to default headers.');
  };

  const handleSelectAllExportColumns = (enabled: boolean) => {
    setExportColumns((prev) => {
      const next = prev.map((c, idx) => ({
        ...c,
        enabled: enabled ? true : idx < 6,
      }));
      saveMatchExportColumns(next);
      return next;
    });
  };

  const handleUpdateExportOptions = (patch: Partial<MatchExportOptions>) => {
    setExportOptions((prev) => {
      const next = { ...prev, ...patch };
      saveMatchExportOptions(next);
      return next;
    });
  };

  const handleExportMatchedCsv = () => {
    if (filteredMatches.length === 0) return;
    const csv = generateMatchedResultsCsv(filteredMatches, exportColumns);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const fileName = `LRgetBD_Inheritance_Matches_${filteredMatches.length}rows_${new Date()
      .toISOString()
      .slice(0, 10)}.csv`;
    triggerMatchExportDownload(blob, fileName);
    setFeedback(
      `Exported ${filteredMatches.length} matched rows across ${activeExportColumns.length} customized columns to CSV.`
    );
  };

  const handleExportMatchedPdf = async () => {
    if (filteredMatches.length === 0 || isExportingPdf) return;
    setIsExportingPdf(true);
    setFeedback(null);
    try {
      const pdfBlob = await generateMatchedResultsPdfBlob(
        filteredMatches,
        exportColumns,
        exportOptions
      );
      const fileName = `LRgetBD_Inheritance_Matches_${filteredMatches.length}rows_${new Date()
        .toISOString()
        .slice(0, 10)}.pdf`;
      triggerMatchExportDownload(pdfBlob, fileName);
      setFeedback(
        `Exported formatted ${exportOptions.orientation.toUpperCase()} PDF (${filteredMatches.length} matched rows, ${activeExportColumns.length} customized columns).`
      );
    } catch (error) {
      setFeedback(
        `PDF export error: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setIsExportingPdf(false);
    }
  };

  const handleDownloadConfirmedReport = async () => {
    if (confirmedReportMatches.length === 0 || isDownloadingConfirmedReport) {
      return;
    }
    setIsDownloadingConfirmedReport(true);
    setFeedback(null);
    try {
      const pdfBlob = await generateConfirmedMatchesReportPdfBlob(
        confirmedReportMatches,
        exportColumns,
        exportOptions
      );
      const fileName = `LRgetBD_Confirmed_Matches_Report_${confirmedReportMatches.length}rows_${new Date()
        .toISOString()
        .slice(0, 10)}.pdf`;
      triggerMatchExportDownload(pdfBlob, fileName);
      setFeedback(
        `Downloaded Confirmed Matches PDF report (${confirmedReportMatches.length} Confirmed rows, ${activeExportColumns.length} customized columns, ${exportOptions.orientation.toUpperCase()} A4).`
      );
    } catch (error) {
      setFeedback(
        `Report download error: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setIsDownloadingConfirmedReport(false);
    }
  };

  return (
    <section
      aria-label="Matches Dashboard"
      className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-5"
    >
      {/* Header & Export Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-800">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-semibold text-white">
              Matches Dashboard
            </h3>
            <span className="text-xs font-mono-tabular text-slate-400">
              Flagged: {flaggedActiveCount}
            </span>
            {removedCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  const restored = onRestoreRemovedRecords();
                  setFeedback(
                    `Restored ${restored} removed record(s) to Matches.`
                  );
                }}
                className="text-xs text-emerald-400 hover:underline flex items-center gap-1 whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Restore Removed ({removedCount})</span>
              </button>
            )}
          </div>
          <p className="text-xs text-slate-400">
            Review Confirmed Matches, Partial Matches, and Unresolved items with
            Record ID, Inheritor Name, Father Name, Similarity Score, and manual
            Flag / Remove actions.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onRunAutoMatch && (
            <button
              type="button"
              onClick={onRunAutoMatch}
              title="Run heuristic Auto-Match comparing Inheritor Name and Father Name against tabular records, moving matches with >90% similarity to Confirmed"
              className="px-3.5 py-2 rounded-lg bg-emerald-950/60 hover:bg-emerald-900/60 border border-emerald-500/40 text-emerald-300 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
              <span>Auto-Match (&gt;90%)</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setExportCustomizerOpen((prev) => !prev)}
            className={`px-3.5 py-2 rounded-lg border text-xs font-medium flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors ${
              exportCustomizerOpen
                ? 'bg-slate-800 border-emerald-500/60 text-emerald-300'
                : 'bg-slate-950 border-slate-800 hover:bg-slate-800 text-slate-200'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-emerald-400" />
            <span>Customize Headers ({activeExportColumns.length})</span>
          </button>

          <button
            type="button"
            onClick={handleExportMatchedCsv}
            disabled={filteredMatches.length === 0}
            className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
          >
            <Download className="w-3.5 h-3.5 text-emerald-400" />
            <span>Export CSV ({filteredMatches.length})</span>
          </button>

          <button
            type="button"
            onClick={handleExportMatchedPdf}
            disabled={filteredMatches.length === 0 || isExportingPdf}
            className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
          >
            <FileText className="w-3.5 h-3.5 text-emerald-400" />
            <span>
              {isExportingPdf
                ? 'Generating PDF...'
                : `Export PDF (${filteredMatches.length})`}
            </span>
          </button>

          <button
            type="button"
            onClick={handleDownloadConfirmedReport}
            disabled={
              confirmedReportMatches.length === 0 ||
              isDownloadingConfirmedReport
            }
            title="Generate a jsPDF table report containing only Confirmed Matches using your customized column headers"
            className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
          >
            <FileCheck2 className="w-3.5 h-3.5" />
            <span>
              {isDownloadingConfirmedReport
                ? 'Building Report...'
                : `Download Report (${confirmedReportMatches.length})`}
            </span>
          </button>
        </div>
      </div>

      {feedback && <div className="text-xs text-emerald-400">{feedback}</div>}

      {/* Customized Column Headers & Report Formatting Panel */}
      {exportCustomizerOpen && (
        <div className="pt-4 border-t border-slate-800 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h4 className="text-sm font-semibold text-white">
                Customize CSV &amp; PDF Column Headers
              </h4>
              <p className="text-xs text-slate-400">
                Toggle columns, rename headers in English or Bengali, reorder
                export sequence, and set PDF page layout.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleSelectAllExportColumns(true)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium whitespace-nowrap shrink-0"
              >
                Enable All
              </button>
              <button
                type="button"
                onClick={() => handleSelectAllExportColumns(false)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium whitespace-nowrap shrink-0"
              >
                Core 6 Only
              </button>
              <button
                type="button"
                onClick={handleResetExportColumns}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-400 text-xs font-medium flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset Defaults</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pb-3 border-b border-slate-800">
            <div className="md:col-span-6">
              <label
                htmlFor="pdf-report-title-input"
                className="block text-xs text-slate-400 mb-1"
              >
                PDF Document Title
              </label>
              <input
                id="pdf-report-title-input"
                type="text"
                value={exportOptions.reportTitle}
                onChange={(e) =>
                  handleUpdateExportOptions({ reportTitle: e.target.value })
                }
                className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs font-bn text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div className="md:col-span-3">
              <label
                htmlFor="pdf-orientation-select"
                className="block text-xs text-slate-400 mb-1"
              >
                PDF Page Orientation
              </label>
              <select
                id="pdf-orientation-select"
                value={exportOptions.orientation}
                onChange={(e) =>
                  handleUpdateExportOptions({
                    orientation:
                      e.target.value === 'portrait' ? 'portrait' : 'landscape',
                  })
                }
                className="w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
              >
                <option value="landscape">Landscape A4 (Wide Table)</option>
                <option value="portrait">Portrait A4</option>
              </select>
            </div>
            <div className="md:col-span-3 flex items-end pb-1.5">
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={exportOptions.includeSummaryHeader}
                  onChange={(e) =>
                    handleUpdateExportOptions({
                      includeSummaryHeader: e.target.checked,
                    })
                  }
                  className="accent-emerald-500 w-3.5 h-3.5"
                />
                <span>Include PDF Summary Banner</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-80 overflow-y-auto pr-1">
            {exportColumns.map((col, idx) => (
              <div
                key={col.key}
                className={`flex items-center gap-2.5 p-2 rounded-lg border transition-colors ${
                  col.enabled
                    ? 'bg-slate-950 border-slate-800'
                    : 'bg-slate-950/40 border-slate-800/50 opacity-60'
                }`}
              >
                <input
                  type="checkbox"
                  aria-label={`Include column ${col.defaultHeader}`}
                  checked={col.enabled}
                  onChange={() => handleToggleExportColumn(col.key)}
                  className="accent-emerald-500 w-3.5 h-3.5 shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <div className="text-[11px] text-slate-400 truncate mb-0.5">
                    Field: {col.defaultHeader}
                  </div>
                  <input
                    type="text"
                    aria-label={`Custom header for ${col.defaultHeader}`}
                    value={col.customHeader}
                    onChange={(e) =>
                      handleUpdateCustomHeader(col.key, e.target.value)
                    }
                    placeholder={col.defaultHeader}
                    className="w-full px-2.5 py-1 rounded bg-slate-900 border border-slate-800 text-xs font-bn text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div className="flex flex-col gap-1 shrink-0">
                  <button
                    type="button"
                    aria-label={`Move ${col.defaultHeader} up`}
                    disabled={idx === 0}
                    onClick={() => handleMoveExportColumn(idx, 'UP')}
                    className="p-1 rounded bg-slate-900 hover:bg-slate-800 disabled:opacity-30 text-slate-300"
                  >
                    <ArrowUp className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${col.defaultHeader} down`}
                    disabled={idx === exportColumns.length - 1}
                    onClick={() => handleMoveExportColumn(idx, 'DOWN')}
                    className="p-1 rounded bg-slate-900 hover:bg-slate-800 disabled:opacity-30 text-slate-300"
                  >
                    <ArrowDown className="w-3 h-3" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Three-Tab Triage Bar & Table/Grouped Toggle */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Matches Dashboard Categories"
          className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-950 rounded-xl border border-slate-800"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'CONFIRMED'}
            onClick={() => setActiveTab('CONFIRMED')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              activeTab === 'CONFIRMED'
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                : 'text-slate-400 hover:text-emerald-300'
            }`}
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>
              Confirmed Matches ({categorizedResults.summary.confirmedCount})
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'PARTIAL'}
            onClick={() => setActiveTab('PARTIAL')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              activeTab === 'PARTIAL'
                ? 'bg-amber-500/20 text-amber-200 border border-amber-500/40'
                : 'text-slate-400 hover:text-amber-200'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>
              Partial Matches ({categorizedResults.summary.partialCount})
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'UNRESOLVED'}
            onClick={() => setActiveTab('UNRESOLVED')}
            className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
              activeTab === 'UNRESOLVED'
                ? 'bg-rose-500/20 text-rose-200 border border-rose-500/40'
                : 'text-slate-400 hover:text-rose-200'
            }`}
          >
            <HelpCircle className="w-3.5 h-3.5" />
            <span>
              Unresolved ({categorizedResults.summary.unresolvedCount})
            </span>
          </button>
        </div>

        {activeTab !== 'UNRESOLVED' && (
          <div className="flex items-center gap-1.5 p-1 bg-slate-950 rounded-xl border border-slate-800 self-start">
            <button
              type="button"
              onClick={() => setResultsDisplayMode('TABLE')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                resultsDisplayMode === 'TABLE'
                  ? 'bg-slate-800 text-emerald-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <List className="w-3.5 h-3.5" />
              <span>Table ({filteredMatches.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setResultsDisplayMode('GROUPED')}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors ${
                resultsDisplayMode === 'GROUPED'
                  ? 'bg-slate-800 text-emerald-300'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>Grouped ({filteredPotentialGroups.length})</span>
            </button>
          </div>
        )}
      </div>

      {/* Search & Filters */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
        <div className="md:col-span-5 relative flex items-center">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
          <input
            type="text"
            aria-label="Search matched inheritance records"
            value={matchSearch}
            onChange={(e) => setMatchSearch(e.target.value)}
            placeholder="Search Record ID, inheritor, father's name, Khatian, Dag, Mouza..."
            className="w-full pl-9 pr-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
          />
        </div>

        <select
          aria-label="Filter matches by geographical list"
          value={matchGeoFilter}
          onChange={(e) => setMatchGeoFilter(e.target.value)}
          className="md:col-span-3 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
        >
          <option value="ALL">
            All Geographical Lists ({uniqueMatchedGeoNames.length})
          </option>
          {uniqueMatchedGeoNames.map((geoName) => (
            <option key={geoName} value={geoName}>
              {geoName}
            </option>
          ))}
        </select>

        {activeTab === 'UNRESOLVED' ? (
          <>
            <select
              aria-label="Filter unresolved items by source"
              value={unresolvedSourceFilter}
              onChange={(e) =>
                setUnresolvedSourceFilter(
                  e.target.value as
                    | 'ALL'
                    | 'CERTIFICATE_SUBJECT'
                    | 'KHATIAN_RECORD'
                )
              }
              className="md:col-span-2 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
            >
              <option value="ALL">
                All Sources ({categorizedResults.summary.unresolvedCount})
              </option>
              <option value="CERTIFICATE_SUBJECT">Certificate Heirs</option>
              <option value="KHATIAN_RECORD">Khatian Records</option>
            </select>
            <button
              type="button"
              onClick={() =>
                setMatchDiffFilter((prev) =>
                  prev === 'FLAGGED_ONLY' ? 'ALL' : 'FLAGGED_ONLY'
                )
              }
              className={`md:col-span-2 px-3 py-2 rounded-lg border text-xs font-medium flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors ${
                matchDiffFilter === 'FLAGGED_ONLY'
                  ? 'bg-amber-500/20 border-amber-500/40 text-amber-200'
                  : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
              }`}
            >
              <Flag className="w-3.5 h-3.5" />
              <span>Flagged Only ({flaggedActiveCount})</span>
            </button>
          </>
        ) : (
          <>
            <select
              aria-label="Filter matches by match type"
              value={matchTypeFilter}
              onChange={(e) => setMatchTypeFilter(e.target.value)}
              className="md:col-span-2 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
            >
              <option value="ALL">
                All Match Types ({tabMatches.length})
              </option>
              <option value="EXACT_NAME_AND_FATHER">Exact Name + Father</option>
              <option value="FUZZY_NAME_AND_FATHER">
                Levenshtein Fuzzy Match
              </option>
              <option value="PARTIAL_NAME_ONLY">Partial (Missing Father)</option>
              <option value="DECEASED_AND_FATHER">Deceased Estate Owner</option>
            </select>

            <select
              aria-label="Filter matches by name diff status"
              value={matchDiffFilter}
              onChange={(e) =>
                setMatchDiffFilter(
                  e.target.value as
                    | 'ALL'
                    | 'FLAGGED_ONLY'
                    | 'REVIEW_ONLY'
                    | 'HONORIFIC_OR_EXACT'
                )
              }
              className="md:col-span-2 px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
            >
              <option value="ALL">
                All Review Status ({tabMatches.length})
              </option>
              <option value="FLAGGED_ONLY">
                Flagged Only ({flaggedActiveCount})
              </option>
              <option value="REVIEW_ONLY">
                Has Discrepancy ({reviewDiscrepancyCount})
              </option>
              <option value="HONORIFIC_OR_EXACT">
                Exact / Honorific Only (
                {allMatches.length - reviewDiscrepancyCount})
              </option>
            </select>
          </>
        )}
      </div>

      {activeTab !== 'UNRESOLVED' && allMatches.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-400">
          <span className="font-semibold text-slate-300">Visual Diff Legend:</span>
          <span>
            <span className="bg-amber-500/20 text-amber-200 underline decoration-amber-400 rounded px-1 font-medium">
              Token
            </span>{' '}
            = Spelling variation
          </span>
          <span>
            <span className="bg-rose-500/20 text-rose-200 underline decoration-rose-400 rounded px-1 font-medium">
              Token
            </span>{' '}
            = Omitted / extra middle or name token
          </span>
          <span>
            <span className="text-slate-400 font-medium">Muted prefix</span> = Honorific only
          </span>
        </div>
      )}

      {/* Tab Content */}
      {activeTab === 'UNRESOLVED' ? (
        filteredUnresolvedItems.length === 0 ? (
          <div className="py-12 text-center space-y-2 border-t border-slate-800">
            <CheckCircle2 className="w-8 h-8 text-emerald-400 mx-auto" />
            <div className="text-sm font-medium text-slate-200">
              No unresolved items in this view
            </div>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Every scoped certificate heir and Khatian record either resolved
              cleanly or is filtered out above.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto border-t border-slate-800">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-[11px] font-semibold text-slate-400">
                  <th className="py-3 px-3">Record ID</th>
                  <th className="py-3 px-3">Inheritor Name</th>
                  <th className="py-3 px-3">Father Name</th>
                  <th className="py-3 px-3 text-right">Similarity Score</th>
                  <th className="py-3 px-3">Area / Certificate &amp; Reason</th>
                  <th className="py-3 px-3">Closest Candidate</th>
                  <th className="py-3 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-xs">
                {filteredUnresolvedItems.map((item) => {
                  const isFlagged = flaggedIdSet.has(item.unresolvedId);
                  return (
                    <tr
                      key={item.unresolvedId}
                      className={`transition-colors ${
                        isFlagged
                          ? 'bg-amber-950/20 hover:bg-amber-950/30'
                          : 'hover:bg-slate-800/35'
                      }`}
                    >
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="font-mono-tabular text-[11px] font-semibold text-slate-200">
                          {item.unresolvedId}
                        </div>
                        <div
                          className={`text-[11px] font-medium ${
                            item.itemSource === 'CERTIFICATE_SUBJECT'
                              ? 'text-rose-300'
                              : 'text-slate-400'
                          }`}
                        >
                          {item.itemSource === 'CERTIFICATE_SUBJECT'
                            ? 'Certificate Heir'
                            : 'Khatian Record'}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-bn text-white font-medium min-w-[140px]">
                        {item.subjectName}
                      </td>
                      <td className="py-3 px-3 font-bn text-slate-300 min-w-[140px]">
                        {item.subjectFatherName || '—'}
                      </td>
                      <td className="py-3 px-3 text-right font-mono-tabular whitespace-nowrap">
                        {item.bestScore !== undefined ? (
                          <div>
                            <div className="text-amber-300 font-semibold">
                              {item.bestScore}%
                            </div>
                            <div className="text-[11px] text-slate-400">
                              Edit dist: {item.levenshteinDistance ?? '—'}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-slate-300 max-w-[260px]">
                        {item.certificateTitle ? (
                          <>
                            <div className="truncate font-medium text-slate-200">
                              {item.certificateTitle}
                            </div>
                            <div className="text-[11px] text-slate-400 font-bn">
                              {item.relation || 'Heir'} · মৃত: {item.deceasedName}
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="font-bn text-slate-200">
                              {item.geographicalName}
                            </div>
                            <div className="text-[11px] text-slate-400 font-mono-tabular">
                              {item.surveyType} #{item.khatianNo} · Dag{' '}
                              {item.dagNo} · {item.totalLandAcres} ac
                            </div>
                          </>
                        )}
                        <div
                          className={`font-medium text-[11px] mt-1 ${
                            item.reason === 'FATHER_NAME_CONFLICT'
                              ? 'text-rose-300'
                              : item.reason === 'LOW_FUZZY_SCORE'
                              ? 'text-amber-300'
                              : 'text-slate-400'
                          }`}
                        >
                          {item.reasonLabel}
                        </div>
                      </td>
                      <td className="py-3 px-3 font-bn text-slate-300 min-w-[155px]">
                        {item.bestCandidateName ? (
                          <div>
                            <div className="text-slate-200">
                              {item.bestCandidateName}{' '}
                              <span className="font-mono-tabular text-[11px] text-emerald-400">
                                ({item.bestCandidateKhatian})
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-400">
                              পিতা: {item.bestCandidateFather || '—'}
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setFeedback(
                                onToggleFlagRecord(
                                  item.unresolvedId,
                                  item.subjectName
                                )
                              )
                            }
                            title={
                              isFlagged
                                ? 'Remove review flag'
                                : 'Flag record for manual review'
                            }
                            className={`px-2 py-1 rounded border text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                              isFlagged
                                ? 'bg-amber-500/20 border-amber-500/50 text-amber-200'
                                : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-amber-500/40 hover:text-amber-200'
                            }`}
                          >
                            <Flag className="w-3 h-3" />
                            <span>{isFlagged ? 'Flagged' : 'Flag'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setFeedback(
                                onRemoveRecord(
                                  item.unresolvedId,
                                  item.subjectName
                                )
                              )
                            }
                            title="Remove record from Matches dashboard"
                            className="px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:border-rose-500/50 hover:text-rose-300 text-slate-300 text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
                          >
                            <Trash2 className="w-3 h-3" />
                            <span>Remove</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : filteredMatches.length === 0 ? (
        <div className="py-12 text-center space-y-3 border-t border-slate-800">
          <GitCompareArrows className="w-8 h-8 text-slate-500 mx-auto" />
          <div className="text-sm font-medium text-slate-200">
            No matching records in this category
          </div>
          <p className="text-xs text-slate-400 max-w-lg mx-auto">
            Verify that your Geographical Library contains Khatian owner &amp;
            father&apos;s names and that you have uploaded one or more Inheritance
            Certificates with Heir Names and corresponding Father&apos;s Names.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={onOpenLibrary}
              className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-white"
            >
              Open Geographical Library
            </button>
            <button
              type="button"
              onClick={onOpenUpload}
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white"
            >
              Upload Inheritance Certificate
            </button>
          </div>
        </div>
      ) : resultsDisplayMode === 'GROUPED' ? (
        <div className="space-y-4 border-t border-slate-800 pt-4">
          {filteredPotentialGroups.map((grp) => (
            <div
              key={grp.groupId}
              className="rounded-xl border border-slate-800 bg-slate-950/60 overflow-hidden"
            >
              <div className="px-4 py-3 bg-slate-950 border-b border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`text-[11px] font-semibold ${
                        grp.category === 'CONFIRMED'
                          ? 'text-emerald-400'
                          : 'text-amber-300'
                      }`}
                    >
                      {grp.category === 'CONFIRMED'
                        ? 'Confirmed Match Group'
                        : 'Partial Match Group'}
                    </span>
                    <span className="text-slate-600" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-sm font-semibold font-bn text-white">
                      {grp.subjectName}
                    </span>
                    <span className="text-xs font-bn text-slate-400">
                      (পিতা: {grp.subjectFatherName})
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    {grp.certificateTitle} · {grp.relation} ({grp.sharePortion}) ·
                    মৃত:{' '}
                    <span className="font-bn text-slate-300">
                      {grp.deceasedName}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs font-mono-tabular shrink-0">
                  <span className="text-slate-300">
                    {grp.matchedRecordCount} Khatian
                    {grp.matchedRecordCount === 1 ? '' : 's'}
                  </span>
                  <span className="text-amber-300">{grp.totalLandAcresSum} ac</span>
                  <span className="text-emerald-400 font-semibold">
                    Best: {grp.bestScore}% (edit {grp.minLevenshteinDistance})
                  </span>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-800/80 text-[11px] font-semibold text-slate-400">
                      <th className="py-2.5 px-3">Record ID</th>
                      <th className="py-2.5 px-3">Inheritor Name</th>
                      <th className="py-2.5 px-3">Father Name</th>
                      <th className="py-2.5 px-3 text-right">Similarity Score</th>
                      <th className="py-2.5 px-3">Geographical List</th>
                      <th className="py-2.5 px-3">Visual Diff</th>
                      <th className="py-2.5 px-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60 text-xs">
                    {grp.matches.map((m) => {
                      const diff = resolveMatchDiffReport(m);
                      const hasOmission =
                        diff.personDiff.tag === 'MIDDLE_NAME_OMISSION' ||
                        diff.fatherDiff.tag === 'MIDDLE_NAME_OMISSION' ||
                        diff.personDiff.tag === 'TOKEN_MISMATCH' ||
                        diff.fatherDiff.tag === 'TOKEN_MISMATCH';
                      const isReview = diff.overallSeverity === 'REVIEW';
                      const isLow = diff.overallSeverity === 'LOW';
                      const isFlagged = flaggedIdSet.has(m.matchId);

                      return (
                        <tr
                          key={m.matchId}
                          className={
                            isFlagged
                              ? 'bg-amber-950/25 hover:bg-amber-950/35'
                              : isReview
                              ? 'bg-amber-950/15 hover:bg-amber-950/25'
                              : 'hover:bg-slate-800/35'
                          }
                        >
                          <td className="py-2.5 px-3 font-mono-tabular whitespace-nowrap">
                            <div className="text-slate-200 font-semibold text-[11px]">
                              {m.recordId}
                            </div>
                            <div className="text-[11px] text-slate-400">
                              <span className="text-emerald-400">
                                {m.surveyType}
                              </span>{' '}
                              · #{m.khatianNo}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-bn min-w-[170px]">
                            <div className="font-medium">
                              <NameDiffTokens
                                segments={diff.personDiff.certificateTokens}
                                baseClassName="text-emerald-300"
                              />
                            </div>
                            <div className="text-slate-400 text-[11px] mt-0.5">
                              Record:{' '}
                              <NameDiffTokens
                                segments={diff.personDiff.recordTokens}
                                baseClassName="text-slate-200"
                              />
                            </div>
                          </td>
                          <td className="py-2.5 px-3 font-bn min-w-[170px]">
                            <div className="font-medium">
                              <NameDiffTokens
                                segments={diff.fatherDiff.certificateTokens}
                                baseClassName="text-white"
                              />
                            </div>
                            <div className="text-slate-400 text-[11px] mt-0.5">
                              Record:{' '}
                              <NameDiffTokens
                                segments={diff.fatherDiff.recordTokens}
                                baseClassName="text-slate-300"
                              />
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono-tabular whitespace-nowrap">
                            <div
                              className={`font-semibold ${
                                m.matchCategory === 'CONFIRMED'
                                  ? 'text-emerald-400'
                                  : 'text-amber-300'
                              }`}
                            >
                              {m.matchScore}%
                            </div>
                            <div className="text-[11px] text-slate-400">
                              Edit dist: {m.levenshteinEditDistance ?? 0}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 max-w-[205px]">
                            <div className="font-bn text-white">
                              {m.geographicalName}
                            </div>
                            <div className="font-mono-tabular text-[11px] text-slate-400">
                              Dag {m.dagNo} ·{' '}
                              <span className="text-amber-300">
                                {m.totalLandAcres} ac
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 min-w-[185px] max-w-[230px]">
                            {isReview ? (
                              <div className="space-y-0.5">
                                <div
                                  className={`inline-flex items-center gap-1 font-semibold text-[11px] ${
                                    hasOmission
                                      ? 'text-rose-300'
                                      : 'text-amber-300'
                                  }`}
                                >
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  <span>
                                    {hasOmission
                                      ? 'Review: Token / Middle Omission'
                                      : 'Review: Spelling Variation'}
                                  </span>
                                </div>
                                <div className="text-[11px] text-slate-300 font-bn leading-snug">
                                  {diff.summaryLabel}
                                </div>
                              </div>
                            ) : isLow ? (
                              <div className="text-[11px] text-slate-300">
                                Honorific Diff Only
                              </div>
                            ) : (
                              <div className="inline-flex items-center gap-1 text-emerald-400 font-medium text-[11px]">
                                <Check className="w-3.5 h-3.5 shrink-0" />
                                <span>Exact Match</span>
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setFeedback(
                                    onToggleFlagRecord(
                                      m.matchId,
                                      `${m.matchedPersonName} (#${m.khatianNo})`
                                    )
                                  )
                                }
                                title={
                                  isFlagged
                                    ? 'Remove review flag'
                                    : 'Flag record for manual review'
                                }
                                className={`px-2 py-1 rounded border text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                                  isFlagged
                                    ? 'bg-amber-500/20 border-amber-500/50 text-amber-200'
                                    : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-amber-500/40 hover:text-amber-200'
                                }`}
                              >
                                <Flag className="w-3 h-3" />
                                <span>{isFlagged ? 'Flagged' : 'Flag'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setFeedback(
                                    onRemoveRecord(
                                      m.matchId,
                                      `${m.matchedPersonName} (#${m.khatianNo})`
                                    )
                                  )
                                }
                                title="Remove record from Matches dashboard"
                                className="px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:border-rose-500/50 hover:text-rose-300 text-slate-300 text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Remove</span>
                              </button>
                              <a
                                href={m.sourceUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-emerald-400 hover:underline font-mono-tabular text-[11px] ml-1"
                              >
                                <span>View</span>
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="overflow-x-auto border-t border-slate-800">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-950/60 text-[11px] font-semibold text-slate-400">
                <th className="py-3 px-3">Record ID</th>
                <th className="py-3 px-3">Inheritor Name</th>
                <th className="py-3 px-3">Father Name</th>
                <th className="py-3 px-3 text-right">Similarity Score</th>
                <th className="py-3 px-3">Geographical List</th>
                <th className="py-3 px-3">Certificate &amp; Relation</th>
                <th className="py-3 px-3">Visual Diff</th>
                <th className="py-3 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80 text-xs">
              {filteredMatches.map((m) => {
                const diff = resolveMatchDiffReport(m);
                const hasOmission =
                  diff.personDiff.tag === 'MIDDLE_NAME_OMISSION' ||
                  diff.fatherDiff.tag === 'MIDDLE_NAME_OMISSION' ||
                  diff.personDiff.tag === 'TOKEN_MISMATCH' ||
                  diff.fatherDiff.tag === 'TOKEN_MISMATCH';
                const isReview = diff.overallSeverity === 'REVIEW';
                const isLow = diff.overallSeverity === 'LOW';
                const isFlagged = flaggedIdSet.has(m.matchId);

                return (
                  <tr
                    key={m.matchId}
                    className={`transition-colors ${
                      isFlagged
                        ? 'bg-amber-950/25 hover:bg-amber-950/35'
                        : isReview
                        ? 'bg-amber-950/15 hover:bg-amber-950/25'
                        : 'hover:bg-slate-800/35'
                    }`}
                  >
                    <td className="py-3 px-3 font-mono-tabular whitespace-nowrap">
                      <div className="font-semibold text-slate-200 text-[11px]">
                        {m.recordId}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        <span className="text-emerald-400">{m.surveyType}</span>{' '}
                        · #{m.khatianNo}
                      </div>
                    </td>
                    <td className="py-3 px-3 font-bn min-w-[175px]">
                      <div className="font-medium">
                        <NameDiffTokens
                          segments={diff.personDiff.certificateTokens}
                          baseClassName="text-emerald-300"
                        />
                      </div>
                      <div className="text-slate-400 text-[11px] mt-0.5">
                        Record:{' '}
                        <NameDiffTokens
                          segments={diff.personDiff.recordTokens}
                          baseClassName="text-slate-200"
                        />
                      </div>
                    </td>
                    <td className="py-3 px-3 font-bn min-w-[175px]">
                      <div className="font-medium">
                        <NameDiffTokens
                          segments={diff.fatherDiff.certificateTokens}
                          baseClassName="text-white"
                        />
                      </div>
                      <div className="text-slate-400 text-[11px] mt-0.5">
                        Record:{' '}
                        <NameDiffTokens
                          segments={diff.fatherDiff.recordTokens}
                          baseClassName="text-slate-300"
                        />
                      </div>
                    </td>
                    <td className="py-3 px-3 text-right font-mono-tabular whitespace-nowrap">
                      <div
                        className={`font-semibold ${
                          m.matchCategory === 'CONFIRMED'
                            ? 'text-emerald-400'
                            : 'text-amber-300'
                        }`}
                      >
                        {m.matchScore}%
                      </div>
                      <div className="text-[11px] text-slate-400">
                        Edit dist: {m.levenshteinEditDistance ?? 0}
                      </div>
                    </td>
                    <td className="py-3 px-3 max-w-[205px]">
                      <div className="font-bn text-white">
                        {m.geographicalName}
                      </div>
                      <div className="font-mono-tabular text-[11px] text-slate-400">
                        Dag: {m.dagNo} ·{' '}
                        <span className="text-amber-300">
                          {m.totalLandAcres} ac
                        </span>
                      </div>
                    </td>
                    <td className="py-3 px-3">
                      <div className="text-slate-200 truncate max-w-[165px]">
                        {m.certificateTitle}
                      </div>
                      <div className="text-slate-400 font-bn text-[11px]">
                        {m.relation} ({m.sharePortion}) · মৃত: {m.deceasedName}
                      </div>
                    </td>
                    <td className="py-3 px-3 min-w-[190px] max-w-[235px]">
                      {isReview ? (
                        <div className="space-y-0.5">
                          <div
                            className={`inline-flex items-center gap-1 font-semibold text-[11px] ${
                              hasOmission ? 'text-rose-300' : 'text-amber-300'
                            }`}
                          >
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              {hasOmission
                                ? 'Review: Token / Middle Omission'
                                : 'Review: Spelling Variation'}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-300 font-bn leading-snug">
                            {diff.summaryLabel}
                          </div>
                        </div>
                      ) : isLow ? (
                        <div className="space-y-0.5">
                          <div className="inline-flex items-center gap-1 text-slate-300 font-medium text-[11px]">
                            <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            <span>Honorific Diff Only</span>
                          </div>
                          <div className="text-[11px] text-slate-400">
                            Core tokens identical
                          </div>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1 text-emerald-400 font-medium text-[11px]">
                          <Check className="w-3.5 h-3.5 shrink-0" />
                          <span>Exact Match</span>
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setFeedback(
                              onToggleFlagRecord(
                                m.matchId,
                                `${m.matchedPersonName} (#${m.khatianNo})`
                              )
                            )
                          }
                          title={
                            isFlagged
                              ? 'Remove review flag'
                              : 'Flag record for manual review'
                          }
                          className={`px-2 py-1 rounded border text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                            isFlagged
                              ? 'bg-amber-500/20 border-amber-500/50 text-amber-200'
                              : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-amber-500/40 hover:text-amber-200'
                          }`}
                        >
                          <Flag className="w-3 h-3" />
                          <span>{isFlagged ? 'Flagged' : 'Flag'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setFeedback(
                              onRemoveRecord(
                                m.matchId,
                                `${m.matchedPersonName} (#${m.khatianNo})`
                              )
                            )
                          }
                          title="Remove record from Matches dashboard"
                          className="px-2 py-1 rounded border border-slate-700 bg-slate-900 hover:border-rose-500/50 hover:text-rose-300 text-slate-300 text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Remove</span>
                        </button>
                        <a
                          href={m.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-emerald-400 hover:underline font-mono-tabular text-[11px] ml-1"
                        >
                          <span>View</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
};

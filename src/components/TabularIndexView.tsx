import React, { useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Filter,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { KhatianRecord } from '../types/land';
import { extractStructuredRecordsFromText } from '../services/binaryValidator';
import {
  filterTabularIndexRecords,
  TabularIndexSearchField,
} from '../services/tabularIndexFilter';

interface TabularIndexViewProps {
  records: KhatianRecord[];
  onImportRecords: (newRecords: KhatianRecord[]) => Promise<void>;
  onClearRecords: () => Promise<void>;
}

export const TabularIndexView: React.FC<TabularIndexViewProps> = ({
  records,
  onImportRecords,
  onClearRecords,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchField, setSearchField] = useState<TabularIndexSearchField>('ALL');
  const [surveyFilter, setSurveyFilter] = useState<string>('ALL');
  const [copiedRecordId, setCopiedRecordId] = useState<string | null>(null);
  const [rawPasteOpen, setRawPasteOpen] = useState(false);
  const [rawPayloadText, setRawPayloadText] = useState('');
  const [pasteMouzaJl, setPasteMouzaJl] = useState('114');
  const [pasteMouzaBn, setPasteMouzaBn] = useState('গোয়ালী');
  const [pasteMouzaEn, setPasteMouzaEn] = useState('Goalai');
  const [importFeedback, setImportFeedback] = useState<string | null>(null);

  const filtered = useMemo(
    () =>
      filterTabularIndexRecords(records, {
        searchQuery,
        searchField,
        surveyFilter,
      }),
    [records, searchQuery, searchField, surveyFilter]
  );

  const hasActiveFilters =
    searchQuery.trim().length > 0 ||
    searchField !== 'ALL' ||
    surveyFilter !== 'ALL';

  const handleResetFilters = () => {
    setSearchQuery('');
    setSearchField('ALL');
    setSurveyFilter('ALL');
  };

  const handleCopyRecordId = async (recordId: string) => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(recordId);
      }
      setCopiedRecordId(recordId);
      setTimeout(() => {
        setCopiedRecordId((prev) => (prev === recordId ? null : prev));
      }, 1500);
    } catch {
      // Ignore clipboard failures in restricted contexts
    }
  };

  const handleParsePayload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawPayloadText.trim()) {
      setImportFeedback('Paste a valid HTML <table> or JSON array from eporcha.tech first.');
      return;
    }

    const extracted = extractStructuredRecordsFromText(rawPayloadText, {
      districtName: 'Brahmanbaria',
      upazilaName: 'Nabinagar',
      unionName: '20-No Kaitala South Union',
      mouzaNameEn: pasteMouzaEn || 'Goalai',
      mouzaNameBn: pasteMouzaBn || 'গোয়ালী',
      mouzaJlNo: pasteMouzaJl || '114',
      surveyType: 'RS',
      sourceUrl: `https://eporcha.tech/survey-khatian?mouza_jl=${pasteMouzaJl}`,
    });

    if (extracted.length === 0) {
      setImportFeedback(
        'No valid Khatian/Dag rows detected. Provide JSON with khatian_no/owner_name/dag_no or an HTML <table>.'
      );
      return;
    }

    await onImportRecords(extracted);
    setImportFeedback(
      `Indexed ${extracted.length} Khatian/Dag records into IndexedDB (lr_eporcha_records_v2).`
    );
    setRawPayloadText('');
  };

  const handleExportCsv = () => {
    const headers = [
      'Record_ID',
      'District',
      'Upazila',
      'Union',
      'Mouza_JL',
      'Mouza_BN',
      'Mouza_EN',
      'Survey',
      'Khatian_No',
      'Owner_Name',
      'Father_Name',
      'Dag_No',
      'Total_Land_Acres',
      'Source_URL',
    ];
    const rows = filtered.map((r) =>
      [
        r.recordId,
        r.districtName,
        r.upazilaName,
        r.unionName,
        r.mouzaJlNo,
        r.mouzaNameBn,
        r.mouzaNameEn,
        r.surveyType,
        r.khatianNo,
        `"${r.ownerName.replace(/"/g, '""')}"`,
        `"${(r.fatherName || '').replace(/"/g, '""')}"`,
        `"${r.dagNo.replace(/"/g, '""')}"`,
        r.totalLandAcres,
        r.sourceUrl,
      ].join(',')
    );
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LRgetBD_Khatian_Dag_Index_${filtered.length}rows.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-white">
              Offline Khatian & Dag Tabular Index (খতিয়ান ও দাগ সূচি)
            </h2>
            <p className="text-xs text-slate-400 font-bn mt-0.5">
              IndexedDB Store: <code>lr_eporcha_records_v2</code> · Searchable by Record ID, Inheritor Name (মালিক / ওয়ারিশ), খতিয়ান নম্বর, দাগ নম্বর, or JL No.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setRawPasteOpen(!rawPasteOpen)}
              className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5 text-emerald-400" />
              <span>
                {rawPasteOpen
                  ? 'Hide HTML/JSON Table Parser'
                  : 'Parse eporcha.tech HTML/JSON Table'}
              </span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filtered.length === 0}
              className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export Index CSV ({filtered.length})</span>
            </button>

            <button
              type="button"
              onClick={onClearRecords}
              disabled={records.length === 0}
              className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-red-950/60 hover:text-red-300 disabled:opacity-40 text-slate-400 text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear Index</span>
            </button>
          </div>
        </div>

        {/* Optional HTML/JSON Parser Drawer */}
        {rawPasteOpen && (
          <form
            onSubmit={handleParsePayload}
            className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3"
          >
            <div className="text-xs font-semibold text-slate-200">
              Import & Validate eporcha.tech Structured Table Payload (JSON or HTML &lt;table&gt;)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label
                  htmlFor="paste-jl"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Mouza JL No
                </label>
                <input
                  id="paste-jl"
                  type="text"
                  value={pasteMouzaJl}
                  onChange={(e) => setPasteMouzaJl(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono-tabular text-white"
                />
              </div>
              <div>
                <label
                  htmlFor="paste-bn"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Mouza Name (Bengali)
                </label>
                <input
                  id="paste-bn"
                  type="text"
                  value={pasteMouzaBn}
                  onChange={(e) => setPasteMouzaBn(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-bn text-white"
                />
              </div>
              <div>
                <label
                  htmlFor="paste-en"
                  className="block text-[11px] text-slate-400 mb-1"
                >
                  Mouza Name (English)
                </label>
                <input
                  id="paste-en"
                  type="text"
                  value={pasteMouzaEn}
                  onChange={(e) => setPasteMouzaEn(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs text-white"
                />
              </div>
            </div>
            <div>
              <label
                htmlFor="raw-payload-textarea"
                className="block text-[11px] text-slate-400 mb-1"
              >
                Raw HTML &lt;table&gt; or JSON Array from eporcha.tech
              </label>
              <textarea
                id="raw-payload-textarea"
                rows={4}
                value={rawPayloadText}
                onChange={(e) => setRawPayloadText(e.target.value)}
                placeholder='[{"khatian_no":"101","owner_name":"আব্দুল করিম","dag_no":"1420, 1421","total_land":"1.45"}]'
                className="w-full p-3 rounded-lg bg-slate-900 border border-slate-800 text-xs font-mono-tabular text-slate-200 focus:outline-none focus:border-emerald-500"
              />
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-emerald-400">
                {importFeedback || ''}
              </span>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors"
              >
                Validate & Index Rows
              </button>
            </div>
          </form>
        )}

        {/* Search & Filter Bar (Filter by Inheritor Name, Record ID, All Fields, & Survey Type) */}
        <div className="pt-3 border-t border-slate-800/80 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-slate-400 font-medium flex items-center gap-1 mr-1">
                <Filter className="w-3.5 h-3.5 text-emerald-400" />
                <span>Filter By:</span>
              </span>
              {(
                [
                  { id: 'ALL', label: 'All Fields' },
                  { id: 'INHERITOR_NAME', label: 'Inheritor Name' },
                  { id: 'RECORD_ID', label: 'Record ID' },
                ] as const
              ).map((option) => {
                const isActive = searchField === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={isActive}
                    onClick={() => setSearchField(option.id)}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                      isActive
                        ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                        : 'bg-slate-950 text-slate-400 border border-slate-800 hover:text-slate-200 hover:border-slate-700'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 text-[11px] font-mono-tabular">
              <span className="text-slate-400">
                Showing <span className="text-white font-semibold">{filtered.length}</span> of{' '}
                <span className="text-slate-300">{records.length}</span> records
              </span>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors flex items-center gap-1"
                >
                  <X className="w-3 h-3" />
                  <span>Reset</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="md:col-span-3 relative flex items-center">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
              <input
                type="text"
                aria-label="Filter Tabular Index by Inheritor Name, Record ID, or land record fields"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  searchField === 'INHERITOR_NAME'
                    ? 'Filter by Inheritor Name (e.g. Tarek Hasan or আব্দুল করিম)...'
                    : searchField === 'RECORD_ID'
                    ? 'Filter by Record ID (e.g. REC-...)...'
                    : 'Search by Record ID, Inheritor Name, খতিয়ান নম্বর, দাগ নম্বর, or Mouza...'
                }
                className="w-full pl-9 pr-9 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear search query"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 p-0.5 rounded text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <div>
              <select
                aria-label="Filter index by survey type"
                value={surveyFilter}
                onChange={(e) => setSurveyFilter(e.target.value)}
                className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200 focus:outline-none focus:border-emerald-500"
              >
                <option value="ALL">All Surveys ({records.length})</option>
                <option value="CS">CS (সিএস)</option>
                <option value="SA">SA (এসএ)</option>
                <option value="RS">RS (আরএস)</option>
                <option value="BS">BS (বিএস)</option>
                <option value="MUTATION">Mutation (নামজারি)</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {records.length === 0 ? (
        <div className="p-12 rounded-2xl bg-slate-900 border border-slate-800 text-center space-y-2">
          <FileText className="w-8 h-8 text-slate-500 mx-auto" />
          <div className="text-sm font-semibold text-slate-200">
            No tabular Khatian or Dag records indexed yet
          </div>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            When the Queue Engine receives structured Khatian/Dag tables from <code>eporcha.tech/survey-khatian</code> or <code>/namjari-khatian</code>, or when you parse an HTML/JSON table above, rows appear here for offline search.
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="p-10 rounded-2xl bg-slate-900 border border-slate-800 text-center space-y-3">
          <Search className="w-8 h-8 text-slate-500 mx-auto" />
          <div className="text-sm font-semibold text-slate-200">
            No matching records found
          </div>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            No indexed entries matched{' '}
            {searchQuery.trim() ? (
              <>
                <span className="text-white font-mono-tabular">"{searchQuery.trim()}"</span> in{' '}
                <span className="text-emerald-300 font-medium">
                  {searchField === 'INHERITOR_NAME'
                    ? 'Inheritor Name'
                    : searchField === 'RECORD_ID'
                    ? 'Record ID'
                    : 'All Fields'}
                </span>
              </>
            ) : (
              'the selected survey filter'
            )}
            .
          </p>
          <button
            type="button"
            onClick={handleResetFilters}
            className="px-3.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 transition-colors"
          >
            <X className="w-3.5 h-3.5" />
            <span>Clear Search &amp; Filters</span>
          </button>
        </div>
      ) : (
        <div className="rounded-2xl bg-slate-900 border border-slate-800 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-[11px] font-semibold text-slate-400">
                  <th className="py-3 px-4">Record ID</th>
                  <th className="py-3 px-4">Mouza & JL</th>
                  <th className="py-3 px-4">Survey</th>
                  <th className="py-3 px-4">খতিয়ান নম্বর (Khatian)</th>
                  <th className="py-3 px-4">Inheritor / Owner Name (মালিক / ওয়ারিশ)</th>
                  <th className="py-3 px-4">পিতা / স্বামী (Father)</th>
                  <th className="py-3 px-4">দাগ নম্বর (Dag List)</th>
                  <th className="py-3 px-4 text-right">মোট জমি (Acres)</th>
                  <th className="py-3 px-4 text-right">Source</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70 text-xs">
                {filtered.map((rec) => {
                  const isCopied = copiedRecordId === rec.recordId;
                  return (
                    <tr
                      key={rec.recordId}
                      className="hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <span className="font-mono-tabular text-[11px] font-medium text-emerald-300">
                            {rec.recordId}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleCopyRecordId(rec.recordId)}
                            title="Copy Record ID for matching"
                            aria-label={`Copy Record ID ${rec.recordId}`}
                            className="p-1 rounded text-slate-500 hover:text-emerald-300 hover:bg-slate-800 transition-colors"
                          >
                            {isCopied ? (
                              <Check className="w-3 h-3 text-emerald-400" />
                            ) : (
                              <Copy className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-4 font-bn text-white">
                        JL-{rec.mouzaJlNo} · {rec.mouzaNameBn} ({rec.mouzaNameEn})
                      </td>
                      <td className="py-3 px-4 font-mono-tabular text-emerald-400">
                        {rec.surveyType}
                      </td>
                      <td className="py-3 px-4 font-mono-tabular font-semibold text-white">
                        {rec.khatianNo}
                      </td>
                      <td className="py-3 px-4 font-bn text-slate-200 font-medium">
                        {rec.ownerName}
                      </td>
                      <td className="py-3 px-4 font-bn text-slate-300">
                        {rec.fatherName || '—'}
                      </td>
                      <td className="py-3 px-4 font-mono-tabular text-slate-300">
                        {rec.dagNo}
                      </td>
                      <td className="py-3 px-4 text-right font-mono-tabular text-amber-300">
                        {rec.totalLandAcres}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <a
                          href={rec.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-emerald-400 hover:underline font-mono-tabular text-[11px]"
                        >
                          <span>eporcha.tech</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};

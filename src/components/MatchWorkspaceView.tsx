import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  FileCheck2,
  FilePlus2,
  FileSpreadsheet,
  FolderOpen,
  GitCompareArrows,
  HelpCircle,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import {
  BulkInheritanceImportWarning,
  CategorizedInheritanceResults,
  GeoRecordInventoryGroup,
  InheritanceCertificate,
  KhatianRecord,
  QueueTask,
  SurveyType,
} from '../types/land';
import {
  applyMatchReviewRemoval,
  autoMatchInheritanceRecords,
  buildGeographicalRecordInventory,
  categorizeInheritanceResults,
  extractReadableTextFromBuffer,
  generateBulkInheritanceTemplateCsv,
  generateBulkInheritanceTemplateWorkbookBlob,
  loadMatchReviewTriageState,
  MatchReviewTriageState,
  parseBulkInheritanceFromText,
  parseInheritanceCertificateInput,
  parseInheritanceWorkbookBuffer,
  parseLandRecordsForAreaText,
  saveMatchReviewTriageState,
  syncStoredDownloadBlobsToRecords,
  triggerMatchExportDownload,
} from '../services/inheritanceMatchService';
import {
  DashboardCategoryTab,
  MatchesDashboard,
  resolveMatchDiffReport,
} from './MatchesDashboard';

type MatchSubTab = 'library' | 'upload' | 'results';

interface MatchWorkspaceViewProps {
  tasks: QueueTask[];
  tabularRecords: KhatianRecord[];
  verifiedBlobTaskIds: Set<string>;
  certificates: InheritanceCertificate[];
  onImportRecords: (newRecords: KhatianRecord[]) => Promise<void>;
  onSaveCertificate: (cert: InheritanceCertificate) => Promise<void>;
  onSaveCertificatesBulk?: (certs: InheritanceCertificate[]) => Promise<void>;
  onDeleteCertificate: (certificateId: string) => Promise<void>;
  onDeleteCertificatesBulk?: (certificateIds: string[]) => Promise<void>;
  onClearCertificates: () => Promise<void>;
  onRefreshRecordsFromDb: () => Promise<void>;
}

export const MatchWorkspaceView: React.FC<MatchWorkspaceViewProps> = ({
  tasks,
  tabularRecords,
  verifiedBlobTaskIds,
  certificates,
  onImportRecords,
  onSaveCertificate,
  onSaveCertificatesBulk,
  onDeleteCertificate,
  onDeleteCertificatesBulk,
  onClearCertificates,
  onRefreshRecordsFromDb,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<MatchSubTab>('library');
  const [dashboardTargetTab, setDashboardTargetTab] =
    useState<DashboardCategoryTab>('CONFIRMED');
  const [selectedGeoKeys, setSelectedGeoKeys] = useState<string[]>([]);
  const [inspectedGeoKey, setInspectedGeoKey] = useState<string | null>(null);
  const [geoSearch, setGeoSearch] = useState('');
  const [isSyncingBlobs, setIsSyncingBlobs] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState<string | null>(null);
  const [isAutoMatchActive, setIsAutoMatchActive] = useState(true);
  const [autoMatchFeedback, setAutoMatchFeedback] = useState<string | null>(null);

  // Land record text/file import inside a geographical folder
  const [areaImportOpen, setAreaImportOpen] = useState(false);
  const [areaImportText, setAreaImportText] = useState('');
  const [areaImportSurvey, setAreaImportSurvey] = useState<SurveyType>('RS');
  const areaFileInputRef = useRef<HTMLInputElement | null>(null);

  // Upload Inheritance Certificate & Bulk Spreadsheet sub-menu state
  const certFileInputRef = useRef<HTMLInputElement | null>(null);
  const bulkFileInputRef = useRef<HTMLInputElement | null>(null);
  const [certTitleInput, setCertTitleInput] = useState('');
  const [deceasedNameInput, setDeceasedNameInput] = useState('');
  const [deceasedFatherInput, setDeceasedFatherInput] = useState('');
  const [authorityInput, setAuthorityInput] = useState('');
  const [certRawText, setCertRawText] = useState('');
  const [bulkCarryForward, setBulkCarryForward] = useState(true);
  const [isImportingBulk, setIsImportingBulk] = useState(false);
  const [lastBulkImportSummary, setLastBulkImportSummary] = useState<{
    fileNames: string[];
    certificateIds: string[];
    certificateCount: number;
    sheetCount: number;
    totalRowsScanned: number;
    importedHeirCount: number;
    skippedRowCount: number;
    missingFatherWarningCount: number;
    warnings: BulkInheritanceImportWarning[];
  } | null>(null);
  const [uploadFeedback, setUploadFeedback] = useState<string | null>(null);

  // Manual heir row entry builder
  const [manualHeirs, setManualHeirs] = useState<
    Array<{
      heirName: string;
      fatherOrHusbandName: string;
      relation: string;
      sharePortion: string;
    }>
  >([{ heirName: '', fatherOrHusbandName: '', relation: 'পুত্র / Son', sharePortion: '' }]);

  // Review triage persistence (Flag / Remove actions inside MatchesDashboard)
  const [reviewTriage, setReviewTriage] = useState<MatchReviewTriageState>(() =>
    loadMatchReviewTriageState()
  );

  const inventoryGroups: GeoRecordInventoryGroup[] = useMemo(
    () =>
      buildGeographicalRecordInventory(tasks, tabularRecords, verifiedBlobTaskIds),
    [tasks, tabularRecords, verifiedBlobTaskIds]
  );

  const filteredInventoryGroups = useMemo(() => {
    if (!geoSearch.trim()) return inventoryGroups;
    const q = geoSearch.toLowerCase();
    return inventoryGroups.filter(
      (g) =>
        g.geographicalName.toLowerCase().includes(q) ||
        g.districtName.toLowerCase().includes(q) ||
        g.upazilaName.toLowerCase().includes(q) ||
        g.mouzaNameBn.includes(geoSearch) ||
        g.mouzaNameEn.toLowerCase().includes(q) ||
        g.mouzaJlNo.toLowerCase().includes(q)
    );
  }, [inventoryGroups, geoSearch]);

  const activeInspectedGroup = useMemo(() => {
    if (inventoryGroups.length === 0) return null;
    if (inspectedGeoKey) {
      const found = inventoryGroups.find((g) => g.groupKey === inspectedGeoKey);
      if (found) return found;
    }
    return inventoryGroups[0];
  }, [inventoryGroups, inspectedGeoKey]);

  const removedIdSet = useMemo(
    () => new Set(reviewTriage.removedIds),
    [reviewTriage.removedIds]
  );

  const rawCategorizedResults: CategorizedInheritanceResults = useMemo(
    () =>
      categorizeInheritanceResults(
        certificates,
        inventoryGroups,
        selectedGeoKeys.length > 0 ? selectedGeoKeys : undefined,
        {
          enableAutoMatch: isAutoMatchActive,
          similarityThreshold: 90,
        }
      ),
    [certificates, inventoryGroups, selectedGeoKeys, isAutoMatchActive]
  );

  const categorizedResults: CategorizedInheritanceResults = useMemo(
    () => applyMatchReviewRemoval(rawCategorizedResults, removedIdSet),
    [rawCategorizedResults, removedIdSet]
  );

  const handleTriggerAutoMatch = () => {
    setIsAutoMatchActive(true);
    const res = autoMatchInheritanceRecords(certificates, inventoryGroups, {
      similarityThreshold: 90,
      selectedGroupKeys:
        selectedGeoKeys.length > 0 ? selectedGeoKeys : undefined,
    });
    setAutoMatchFeedback(res.feedbackMessage);
  };

  const matchedResults = categorizedResults.allMatches;

  const reviewDiscrepancyCount = useMemo(
    () =>
      matchedResults.filter(
        (m) => resolveMatchDiffReport(m).overallSeverity === 'REVIEW'
      ).length,
    [matchedResults]
  );

  const handleToggleFlagRecord = (id: string, label: string): string => {
    const exists = reviewTriage.flaggedIds.includes(id);
    setReviewTriage((prev) => {
      const next: MatchReviewTriageState = {
        ...prev,
        flaggedIds: prev.flaggedIds.includes(id)
          ? prev.flaggedIds.filter((x) => x !== id)
          : [...prev.flaggedIds, id],
      };
      saveMatchReviewTriageState(next);
      return next;
    });
    return exists
      ? `Unflagged "${label}".`
      : `Flagged "${label}" for manual review.`;
  };

  const handleRemoveDashboardRecord = (id: string, label: string): string => {
    setReviewTriage((prev) => {
      if (prev.removedIds.includes(id)) return prev;
      const next: MatchReviewTriageState = {
        flaggedIds: prev.flaggedIds.filter((x) => x !== id),
        removedIds: [...prev.removedIds, id],
      };
      saveMatchReviewTriageState(next);
      return next;
    });
    return `Removed "${label}" from Matches dashboard. Use "Restore Removed" to undo.`;
  };

  const handleRestoreRemovedRecords = (): number => {
    const restoredCount = reviewTriage.removedIds.length;
    setReviewTriage((prev) => {
      const next: MatchReviewTriageState = {
        ...prev,
        removedIds: [],
      };
      saveMatchReviewTriageState(next);
      return next;
    });
    return restoredCount;
  };

  const totalHeirsUploaded = useMemo(
    () => certificates.reduce((acc, c) => acc + c.heirs.length, 0),
    [certificates]
  );

  const totalIndexedRecords = useMemo(
    () => inventoryGroups.reduce((acc, g) => acc + g.khatianRecordCount, 0),
    [inventoryGroups]
  );

  const totalTriaged = useMemo(
    () =>
      categorizedResults.summary.confirmedCount +
      categorizedResults.summary.partialCount +
      categorizedResults.summary.unresolvedCount,
    [categorizedResults.summary]
  );

  const confirmedRatePercent = useMemo(
    () =>
      totalTriaged > 0
        ? Math.round(
            (categorizedResults.summary.confirmedCount / totalTriaged) * 100
          )
        : 0,
    [categorizedResults.summary.confirmedCount, totalTriaged]
  );

  const partialRatePercent = useMemo(
    () =>
      totalTriaged > 0
        ? Math.round(
            (categorizedResults.summary.partialCount / totalTriaged) * 100
          )
        : 0,
    [categorizedResults.summary.partialCount, totalTriaged]
  );

  const unresolvedRatePercent = useMemo(
    () =>
      totalTriaged > 0
        ? Math.max(0, 100 - confirmedRatePercent - partialRatePercent)
        : 0,
    [totalTriaged, confirmedRatePercent, partialRatePercent]
  );

  const handleToggleGeoScope = (groupKey: string) => {
    setSelectedGeoKeys((prev) =>
      prev.includes(groupKey)
        ? prev.filter((k) => k !== groupKey)
        : [...prev, groupKey]
    );
  };

  const handleSyncStoredBlobs = async () => {
    setIsSyncingBlobs(true);
    setSyncFeedback(null);
    try {
      const res = await syncStoredDownloadBlobsToRecords(tasks);
      await onRefreshRecordsFromDb();
      setSyncFeedback(
        `Scanned ${res.scannedBlobs} stored files in LandArchiveBD_v2 · Indexed ${res.newlyIndexedRecords.length} structured Khatian/Owner rows into the geographical library.`
      );
    } catch (error) {
      setSyncFeedback(
        `Library sync error: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setIsSyncingBlobs(false);
    }
  };

  const handleImportAreaText = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeInspectedGroup || !areaImportText.trim()) return;

    const parsed = parseLandRecordsForAreaText(areaImportText, {
      districtName: activeInspectedGroup.districtName,
      upazilaName: activeInspectedGroup.upazilaName,
      unionName: activeInspectedGroup.unionName,
      mouzaNameEn: activeInspectedGroup.mouzaNameEn,
      mouzaNameBn: activeInspectedGroup.mouzaNameBn,
      mouzaJlNo: activeInspectedGroup.mouzaJlNo,
      surveyType: areaImportSurvey,
      sourceUrl:
        activeInspectedGroup.downloadedFiles[0]?.targetUrl ||
        `https://eporcha.tech/survey-khatian?mouza_jl=${activeInspectedGroup.mouzaJlNo}`,
    });

    if (parsed.length === 0) {
      setSyncFeedback(
        'No rows parsed. Use JSON, HTML <table>, or CSV lines (KhatianNo, OwnerName, FatherName, DagNo, LandAcres).'
      );
      return;
    }

    await onImportRecords(parsed);
    setAreaImportText('');
    setAreaImportOpen(false);
    setSyncFeedback(
      `Added ${parsed.length} Khatian/Father records to "${activeInspectedGroup.geographicalName}".`
    );
  };

  const handleAreaFileUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const files = e.target.files;
    if (!files || files.length === 0 || !activeInspectedGroup) return;

    let totalAdded = 0;
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const buffer = await file.arrayBuffer();
      const text = extractReadableTextFromBuffer(buffer, file.name);
      const parsed = parseLandRecordsForAreaText(text, {
        districtName: activeInspectedGroup.districtName,
        upazilaName: activeInspectedGroup.upazilaName,
        unionName: activeInspectedGroup.unionName,
        mouzaNameEn: activeInspectedGroup.mouzaNameEn,
        mouzaNameBn: activeInspectedGroup.mouzaNameBn,
        mouzaJlNo: activeInspectedGroup.mouzaJlNo,
        surveyType: areaImportSurvey,
        sourceUrl:
          activeInspectedGroup.downloadedFiles[0]?.targetUrl ||
          `local://library/${file.name}`,
      });
      if (parsed.length > 0) {
        await onImportRecords(parsed);
        totalAdded += parsed.length;
      }
    }

    e.target.value = '';
    setSyncFeedback(
      totalAdded > 0
        ? `Imported ${totalAdded} records into "${activeInspectedGroup.geographicalName}".`
        : 'No structured owner/khatian rows detected inside uploaded file(s).'
    );
  };

  const saveCertificatesBatch = async (certs: InheritanceCertificate[]) => {
    if (certs.length === 0) return;
    if (onSaveCertificatesBulk) {
      await onSaveCertificatesBulk(certs);
      return;
    }
    for (const c of certs) {
      await onSaveCertificate(c);
    }
  };

  const handleCertFilesUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    setIsImportingBulk(true);
    setUploadFeedback(null);

    const collectedCerts: InheritanceCertificate[] = [];
    const spreadsheetFiles: string[] = [];
    let sheetCount = 0;
    let totalRowsScanned = 0;
    let importedHeirCount = 0;
    let skippedRowCount = 0;
    let missingFatherWarningCount = 0;
    const warnings: BulkInheritanceImportWarning[] = [];

    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const buffer = await file.arrayBuffer();
        const lowerName = file.name.toLowerCase();
        const isSpreadsheet =
          lowerName.endsWith('.xlsx') ||
          lowerName.endsWith('.xls') ||
          lowerName.endsWith('.xlsm') ||
          lowerName.endsWith('.ods') ||
          lowerName.endsWith('.csv') ||
          lowerName.endsWith('.tsv');

        if (isSpreadsheet) {
          spreadsheetFiles.push(file.name);
          const bulkRes = parseInheritanceWorkbookBuffer(buffer, {
            fileName: file.name,
            certificateTitle: certTitleInput.trim() || undefined,
            deceasedName: deceasedNameInput.trim() || undefined,
            deceasedFatherName: deceasedFatherInput.trim() || undefined,
            issuingAuthority: authorityInput.trim() || undefined,
            carryForwardFamilyCells: bulkCarryForward,
          });
          collectedCerts.push(...bulkRes.certificates);
          sheetCount += bulkRes.sheetCount;
          totalRowsScanned += bulkRes.totalRowsScanned;
          importedHeirCount += bulkRes.importedHeirCount;
          skippedRowCount += bulkRes.skippedRowCount;
          missingFatherWarningCount += bulkRes.missingFatherWarningCount;
          if (warnings.length < 50) {
            warnings.push(...bulkRes.warnings.slice(0, 50 - warnings.length));
          }
          continue;
        }

        const text = extractReadableTextFromBuffer(buffer, file.name);
        const fileType: InheritanceCertificate['fileType'] = lowerName.endsWith(
          '.json'
        )
          ? 'JSON'
          : lowerName.endsWith('.html') || lowerName.endsWith('.htm')
          ? 'HTML'
          : lowerName.endsWith('.pdf')
          ? 'PDF_TEXT'
          : 'TEXT';

        const parsedCert = parseInheritanceCertificateInput(text, {
          certificateTitle:
            certTitleInput.trim() || file.name.replace(/\.[^.]+$/, ''),
          fileName: file.name,
          fileType,
          deceasedName: deceasedNameInput.trim() || undefined,
          deceasedFatherName: deceasedFatherInput.trim() || undefined,
          issuingAuthority: authorityInput.trim() || undefined,
        });

        if (parsedCert) {
          collectedCerts.push(parsedCert);
          importedHeirCount += parsedCert.heirs.length;
        }
      }

      if (collectedCerts.length > 0) {
        await saveCertificatesBatch(collectedCerts);
        if (spreadsheetFiles.length > 0) {
          setLastBulkImportSummary({
            fileNames: spreadsheetFiles,
            certificateIds: collectedCerts.map((c) => c.certificateId),
            certificateCount: collectedCerts.length,
            sheetCount: Math.max(1, sheetCount),
            totalRowsScanned,
            importedHeirCount,
            skippedRowCount,
            missingFatherWarningCount,
            warnings,
          });
        }
        setUploadFeedback(
          `Saved ${collectedCerts.length} inheritance certificate(s) with ${importedHeirCount} inheritor record(s) to IndexedDB.`
        );
      } else {
        setUploadFeedback(
          'Could not parse inheritor rows from selected file(s). Ensure columns include Heir Name and Father/Husband Name (Excel .xlsx/.xls, CSV, JSON, HTML table, or labeled text lines).'
        );
      }
    } catch (error) {
      setUploadFeedback(
        `Upload error: ${error instanceof Error ? error.message : String(error)}`
      );
    } finally {
      setIsImportingBulk(false);
      e.target.value = '';
    }
  };

  const handleUndoLastBulkImport = async () => {
    if (!lastBulkImportSummary || lastBulkImportSummary.certificateIds.length === 0) {
      return;
    }
    const ids = lastBulkImportSummary.certificateIds;
    if (onDeleteCertificatesBulk) {
      await onDeleteCertificatesBulk(ids);
    } else {
      for (const id of ids) {
        await onDeleteCertificate(id);
      }
    }
    setUploadFeedback(
      `Reverted bulk import (${ids.length} family certificate(s) removed from IndexedDB).`
    );
    setLastBulkImportSummary(null);
  };

  const handleDownloadBulkTemplateCsv = () => {
    const csv = generateBulkInheritanceTemplateCsv();
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    triggerMatchExportDownload(blob, 'LRgetBD_Bulk_Inheritance_Template.csv');
    setUploadFeedback(
      'Downloaded UTF-8 CSV bulk template (supports multi-family / village-level inheritance rows).'
    );
  };

  const handleDownloadBulkTemplateExcel = () => {
    const blob = generateBulkInheritanceTemplateWorkbookBlob();
    triggerMatchExportDownload(blob, 'LRgetBD_Bulk_Inheritance_Template.xlsx');
    setUploadFeedback(
      'Downloaded Excel (.xlsx) bulk template with bilingual village-level sample rows.'
    );
  };

  const handleSavePastedCertificate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!certRawText.trim()) {
      setUploadFeedback('Paste inheritance certificate text, CSV, or JSON first.');
      return;
    }

    const trimmed = certRawText.trim();
    const looksDelimitedBulk =
      !trimmed.startsWith('{') &&
      !trimmed.startsWith('[') &&
      !/<tr[^>]*>/i.test(trimmed) &&
      trimmed.split(/\r?\n/).length >= 2 &&
      /(?:certificate|warish|sonod|deceased|মৃত|সনদ)/i.test(
        trimmed.split(/\r?\n/)[0] || ''
      );

    if (looksDelimitedBulk) {
      const bulkRes = parseBulkInheritanceFromText(trimmed, {
        fileName: 'pasted_bulk_inheritance.csv',
        certificateTitle: certTitleInput.trim() || undefined,
        deceasedName: deceasedNameInput.trim() || undefined,
        deceasedFatherName: deceasedFatherInput.trim() || undefined,
        issuingAuthority: authorityInput.trim() || undefined,
        carryForwardFamilyCells: bulkCarryForward,
      });
      if (bulkRes.certificates.length > 0) {
        await saveCertificatesBatch(bulkRes.certificates);
        setLastBulkImportSummary({
          fileNames: ['Pasted Bulk CSV'],
          certificateIds: bulkRes.certificates.map((c) => c.certificateId),
          certificateCount: bulkRes.certificates.length,
          sheetCount: 1,
          totalRowsScanned: bulkRes.totalRowsScanned,
          importedHeirCount: bulkRes.importedHeirCount,
          skippedRowCount: bulkRes.skippedRowCount,
          missingFatherWarningCount: bulkRes.missingFatherWarningCount,
          warnings: bulkRes.warnings,
        });
        setCertRawText('');
        setUploadFeedback(
          `Imported ${bulkRes.certificates.length} grouped family certificate(s) (${bulkRes.importedHeirCount} heirs) into Inheritance Library.`
        );
        return;
      }
    }

    const parsed = parseInheritanceCertificateInput(certRawText, {
      certificateTitle:
        certTitleInput.trim() ||
        (deceasedNameInput.trim()
          ? `Warish Certificate — ${deceasedNameInput.trim()}`
          : undefined),
      fileName: 'pasted_certificate.txt',
      fileType: trimmed.startsWith('{') || trimmed.startsWith('[')
        ? 'JSON'
        : 'TEXT',
      deceasedName: deceasedNameInput.trim() || undefined,
      deceasedFatherName: deceasedFatherInput.trim() || undefined,
      issuingAuthority: authorityInput.trim() || undefined,
    });

    if (!parsed) {
      setUploadFeedback(
        'No inheritor rows detected. Include Name & Father Name per row (e.g. "1. নাম: করিম উদ্দিন, পিতা: রহিম উদ্দিন, সম্পর্ক: পুত্র, অংশ: 0.25" or CSV).'
      );
      return;
    }

    await onSaveCertificate(parsed);
    setCertRawText('');
    setUploadFeedback(
      `Saved "${parsed.certificateTitle}" (${parsed.heirs.length} heirs) into Inheritance Library.`
    );
  };

  const handleSaveManualCertificate = async (e: React.FormEvent) => {
    e.preventDefault();
    const validHeirs = manualHeirs.filter(
      (h) => h.heirName.trim() && h.fatherOrHusbandName.trim()
    );
    if (validHeirs.length === 0) {
      setUploadFeedback(
        'Enter at least one Heir Name and corresponding Father/Husband Name.'
      );
      return;
    }

    const certId = `cert_manual_${Date.now()}`;
    const cert: InheritanceCertificate = {
      certificateId: certId,
      certificateTitle:
        certTitleInput.trim() ||
        `Warish Certificate — ${deceasedNameInput.trim() || validHeirs[0].heirName}`,
      fileName: 'manual_entry.json',
      fileType: 'MANUAL',
      deceasedName: deceasedNameInput.trim() || 'Not Specified',
      deceasedFatherName: deceasedFatherInput.trim() || undefined,
      issuingAuthority: authorityInput.trim() || undefined,
      uploadedAt: new Date().toISOString(),
      heirs: validHeirs.map((h, i) => ({
        heirId: `${certId}_h_${i + 1}`,
        certificateId: certId,
        heirName: h.heirName.trim(),
        fatherOrHusbandName: h.fatherOrHusbandName.trim(),
        relation: h.relation.trim() || 'Heir',
        sharePortion: h.sharePortion.trim() || undefined,
      })),
    };

    await onSaveCertificate(cert);
    setManualHeirs([
      { heirName: '', fatherOrHusbandName: '', relation: 'পুত্র / Son', sharePortion: '' },
    ]);
    setCertTitleInput('');
    setDeceasedNameInput('');
    setDeceasedFatherInput('');
    setAuthorityInput('');
    setUploadFeedback(
      `Saved manual certificate "${cert.certificateTitle}" with ${cert.heirs.length} heirs.`
    );
  };


  return (
    <div className="space-y-6">
      {/* High-Level Status Summary Card at the Top of Match Workspace */}
      <section
        aria-label="Match Workspace Summary Card"
        className="p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4 shadow-sm"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-800">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400 font-mono-tabular">
                Real-Time Matching Status
              </span>
              <span className="text-xs text-slate-600" aria-hidden="true">·</span>
              <span className="text-xs text-slate-400 font-mono-tabular">
                Fuzzy Levenshtein &amp; Phonetic Engine
              </span>
            </div>
            <h2 className="text-base sm:text-lg font-semibold text-white tracking-tight flex items-center gap-2">
              <GitCompareArrows className="w-5 h-5 text-emerald-400 shrink-0" />
              <span>Match Workspace Summary</span>
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {selectedGeoKeys.length > 0 ? (
              <span className="px-2.5 py-1 rounded-md bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs font-mono-tabular">
                Scope Filter: {selectedGeoKeys.length} of {inventoryGroups.length} lists
              </span>
            ) : (
              <span className="px-2.5 py-1 rounded-md bg-slate-800/80 border border-slate-700/60 text-slate-300 text-xs font-mono-tabular">
                Nationwide Scope ({inventoryGroups.length} lists)
              </span>
            )}
            <button
              type="button"
              onClick={handleSyncStoredBlobs}
              disabled={isSyncingBlobs}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-200 text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 text-emerald-400 ${
                  isSyncingBlobs ? 'animate-spin' : ''
                }`}
              />
              <span>{isSyncingBlobs ? 'Syncing...' : 'Sync Stored Files'}</span>
            </button>
            <button
              type="button"
              onClick={handleTriggerAutoMatch}
              title="Run heuristic Auto-Match comparing Inheritor Name and Father Name against tabular records, moving matches with >90% similarity to Confirmed"
              className="px-3 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
              <span>Auto-Match (&gt;90%)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setDashboardTargetTab('CONFIRMED');
                setActiveSubTab('results');
              }}
              className="px-3.5 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <FileCheck2 className="w-3.5 h-3.5" />
              <span>Matches Dashboard ({matchedResults.length})</span>
            </button>
          </div>
        </div>

        {autoMatchFeedback && (
          <div className="px-3.5 py-2 rounded-lg bg-emerald-950/35 border border-emerald-500/35 text-xs text-emerald-200 flex items-center justify-between gap-2">
            <span className="flex items-center gap-2">
              <Sparkles className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>{autoMatchFeedback}</span>
            </span>
            <button
              type="button"
              onClick={() => setAutoMatchFeedback(null)}
              className="text-[11px] text-emerald-300/80 hover:text-emerald-200 underline shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Real-time Counts: Total Records, Confirmed Matches, Unresolved, Partial Matches */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* 1. Total Records */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => setActiveSubTab('library')}
            onKeyDown={(e) => e.key === 'Enter' && setActiveSubTab('library')}
            className="p-4 rounded-xl bg-slate-950 border border-slate-800 hover:border-slate-700 transition-all cursor-pointer group space-y-1.5 focus:outline-none focus:ring-1 focus:ring-emerald-500"
            title="Click to view Geographical Land Record Library"
          >
            <div className="text-xs text-slate-400 flex items-center justify-between font-medium">
              <span className="text-slate-300">Total Records</span>
              <Database className="w-4 h-4 text-slate-400 group-hover:text-emerald-400 transition-colors" />
            </div>
            <div className="text-2xl sm:text-3xl font-black font-mono-tabular text-white tracking-tight">
              {totalIndexedRecords.toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-400 flex items-center justify-between pt-0.5 font-mono-tabular">
              <span>{inventoryGroups.length} Geographical Area(s)</span>
              <span className="text-slate-500">{totalHeirsUploaded} Heirs</span>
            </div>
          </div>

          {/* 2. Confirmed Matches */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => {
              setDashboardTargetTab('CONFIRMED');
              setActiveSubTab('results');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                setDashboardTargetTab('CONFIRMED');
                setActiveSubTab('results');
              }
            }}
            className="p-4 rounded-xl bg-slate-950 border border-emerald-500/25 hover:border-emerald-500/50 hover:bg-emerald-950/10 transition-all cursor-pointer group space-y-1.5 focus:outline-none focus:ring-1 focus:ring-emerald-500"
            title="Click to view Confirmed Matches in Dashboard"
          >
            <div className="text-xs text-emerald-300 flex items-center justify-between font-medium">
              <span>Confirmed Matches</span>
              <CheckCircle2 className="w-4 h-4 text-emerald-400 group-hover:scale-110 transition-transform" />
            </div>
            <div className="text-2xl sm:text-3xl font-black font-mono-tabular text-emerald-400 tracking-tight">
              {categorizedResults.summary.confirmedCount.toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-400 flex items-center justify-between pt-0.5 font-mono-tabular">
              <span className="text-emerald-400/90 font-medium">&ge;80% High Confidence</span>
              <span className="text-slate-500">{confirmedRatePercent}% of items</span>
            </div>
          </div>

          {/* 3. Partial Matches */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => {
              setDashboardTargetTab('PARTIAL');
              setActiveSubTab('results');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                setDashboardTargetTab('PARTIAL');
                setActiveSubTab('results');
              }
            }}
            className="p-4 rounded-xl bg-slate-950 border border-amber-500/25 hover:border-amber-500/50 hover:bg-amber-950/10 transition-all cursor-pointer group space-y-1.5 focus:outline-none focus:ring-1 focus:ring-amber-500"
            title="Click to view Partial Matches in Dashboard"
          >
            <div className="text-xs text-amber-200 flex items-center justify-between font-medium">
              <span>Partial Matches</span>
              <AlertTriangle className="w-4 h-4 text-amber-400 group-hover:scale-110 transition-transform" />
            </div>
            <div className="text-2xl sm:text-3xl font-black font-mono-tabular text-amber-300 tracking-tight">
              {categorizedResults.summary.partialCount.toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-400 flex items-center justify-between pt-0.5 font-mono-tabular">
              <span className="text-amber-400/90 font-medium">50%–79% Candidates</span>
              <span className="text-slate-500">{partialRatePercent}% of items</span>
            </div>
          </div>

          {/* 4. Unresolved */}
          <div
            role="button"
            tabIndex={0}
            onClick={() => {
              setDashboardTargetTab('UNRESOLVED');
              setActiveSubTab('results');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                setDashboardTargetTab('UNRESOLVED');
                setActiveSubTab('results');
              }
            }}
            className="p-4 rounded-xl bg-slate-950 border border-rose-500/25 hover:border-rose-500/50 hover:bg-rose-950/10 transition-all cursor-pointer group space-y-1.5 focus:outline-none focus:ring-1 focus:ring-rose-500"
            title="Click to view Unresolved items in Dashboard"
          >
            <div className="text-xs text-rose-300 flex items-center justify-between font-medium">
              <span>Unresolved</span>
              <HelpCircle className="w-4 h-4 text-rose-400 group-hover:scale-110 transition-transform" />
            </div>
            <div className="text-2xl sm:text-3xl font-black font-mono-tabular text-rose-400 tracking-tight">
              {categorizedResults.summary.unresolvedCount.toLocaleString()}
            </div>
            <div className="text-[11px] text-slate-400 flex items-center justify-between pt-0.5 font-mono-tabular">
              <span className="text-rose-400/90 font-medium">Requires Triage</span>
              <span className="text-slate-500">{unresolvedRatePercent}% of items</span>
            </div>
          </div>
        </div>

        {/* Real-time Status Progress Bar */}
        <div className="pt-2 border-t border-slate-800 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono-tabular text-slate-400">
            <div className="flex flex-wrap items-center gap-3">
              <span className="flex items-center gap-1.5 text-slate-300">
                <span className="w-2 h-2 rounded-full bg-emerald-400" />
                Confirmed: {categorizedResults.summary.confirmedCount} ({confirmedRatePercent}%)
              </span>
              <span className="flex items-center gap-1.5 text-slate-300">
                <span className="w-2 h-2 rounded-full bg-amber-400" />
                Partial: {categorizedResults.summary.partialCount} ({partialRatePercent}%)
              </span>
              <span className="flex items-center gap-1.5 text-slate-300">
                <span className="w-2 h-2 rounded-full bg-rose-400" />
                Unresolved: {categorizedResults.summary.unresolvedCount} ({unresolvedRatePercent}%)
              </span>
            </div>
            <div className="text-slate-400 text-[11px]">
              Evaluated: {categorizedResults.summary.evaluatedRecords} Land Records · {categorizedResults.summary.evaluatedHeirs} Inheritors
            </div>
          </div>

          <div className="h-2 w-full bg-slate-950 rounded-full overflow-hidden flex">
            <div
              style={{ width: `${confirmedRatePercent}%` }}
              className="bg-emerald-500 h-full transition-all duration-300"
              title={`Confirmed Matches: ${categorizedResults.summary.confirmedCount}`}
            />
            <div
              style={{ width: `${partialRatePercent}%` }}
              className="bg-amber-400 h-full transition-all duration-300"
              title={`Partial Matches: ${categorizedResults.summary.partialCount}`}
            />
            <div
              style={{ width: `${unresolvedRatePercent}%` }}
              className="bg-rose-500 h-full transition-all duration-300"
              title={`Unresolved: ${categorizedResults.summary.unresolvedCount}`}
            />
          </div>
        </div>
      </section>

      {/* Sub-Menu Controls Navigation */}
      <section className="p-4 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
        {/* Sub-menu Segmented Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <nav
            aria-label="MATCH Sub-Menus"
            className="flex flex-wrap items-center gap-1.5 p-1 bg-slate-950 rounded-xl border border-slate-800"
          >
            <button
              type="button"
              onClick={() => setActiveSubTab('library')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-2 ${
                activeSubTab === 'library'
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <FolderOpen className="w-3.5 h-3.5 text-emerald-400" />
              <span>01. Geographical Library ({inventoryGroups.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSubTab('upload')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-2 ${
                activeSubTab === 'upload'
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Upload className="w-3.5 h-3.5 text-emerald-400" />
              <span>02. Upload Certificates ({certificates.length})</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSubTab('results')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 flex items-center gap-2 ${
                activeSubTab === 'results'
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <FileCheck2 className="w-3.5 h-3.5 text-emerald-400" />
              <span>03. Matches ({matchedResults.length})</span>
            </button>
          </nav>

          {/* Compact KPI Strip */}
          <div className="flex flex-wrap items-center gap-5 text-xs font-mono-tabular text-slate-300">
            <div>
              <span className="text-slate-500">Lists: </span>
              <span className="text-white font-semibold">{inventoryGroups.length}</span>
            </div>
            <div>
              <span className="text-slate-500">Land Records: </span>
              <span className="text-white font-semibold">{totalIndexedRecords}</span>
            </div>
            <div>
              <span className="text-slate-500">Uploaded Heirs: </span>
              <span className="text-white font-semibold">{totalHeirsUploaded}</span>
            </div>
            <div>
              <span className="text-slate-500">Matches: </span>
              <span className="text-emerald-400 font-semibold">
                {matchedResults.length}
              </span>
            </div>
          </div>
        </div>

        {syncFeedback && (
          <div className="pt-3 border-t border-slate-800 text-xs text-emerald-400">
            {syncFeedback}
          </div>
        )}
      </section>

      {/* SUB-MENU 1: GEOGRAPHICAL LIBRARY & INVENTORY */}
      {activeSubTab === 'library' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Rail: Geographical Lists Named After Downloaded Data */}
          <section className="lg:col-span-5 p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-white">
                Geographical Lists ({filteredInventoryGroups.length})
              </h3>
              {selectedGeoKeys.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedGeoKeys([])}
                  className="text-xs text-emerald-400 hover:underline whitespace-nowrap shrink-0"
                >
                  Clear Match Scope ({selectedGeoKeys.length})
                </button>
              )}
            </div>

            <div className="relative flex items-center">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
              <input
                type="text"
                aria-label="Filter geographical record lists"
                value={geoSearch}
                onChange={(e) => setGeoSearch(e.target.value)}
                placeholder="Search District, Upazila, Mouza, or JL No..."
                className="w-full pl-9 pr-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
              />
            </div>

            {filteredInventoryGroups.length === 0 ? (
              <div className="py-10 text-center space-y-2 border-t border-slate-800">
                <FolderOpen className="w-8 h-8 text-slate-500 mx-auto" />
                <div className="text-sm font-medium text-slate-200">
                  No downloaded land record lists in library yet
                </div>
                <p className="text-xs text-slate-400 max-w-xs mx-auto">
                  Download records in the Extractor / Live Queue tabs or click
                  &quot;Sync Downloaded Files&quot; above. Every downloaded Mouza creates a
                  geographical list here automatically.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-800 border-t border-slate-800 max-h-[540px] overflow-y-auto">
                {filteredInventoryGroups.map((grp) => {
                  const isInspected =
                    activeInspectedGroup?.groupKey === grp.groupKey;
                  const isScoped = selectedGeoKeys.includes(grp.groupKey);
                  return (
                    <div
                      key={grp.groupKey}
                      className={`py-3 px-2.5 flex items-start justify-between gap-3 transition-colors ${
                        isInspected ? 'bg-slate-800/70' : 'hover:bg-slate-800/30'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setInspectedGeoKey(grp.groupKey)}
                        className="flex-1 text-left min-w-0 space-y-1"
                      >
                        <div className="text-xs font-semibold text-white font-bn truncate">
                          {grp.geographicalName}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400 font-mono-tabular">
                          <span>{grp.khatianRecordCount} Owner Rows</span>
                          <span aria-hidden="true">·</span>
                          <span>{grp.downloadedFileCount} Files</span>
                          {grp.surveys.length > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{grp.surveys.join('/')}</span>
                            </>
                          )}
                        </div>
                      </button>

                      <label className="flex items-center gap-1.5 text-[11px] text-slate-300 shrink-0 cursor-pointer pt-0.5 select-none">
                        <input
                          type="checkbox"
                          checked={isScoped}
                          onChange={() => handleToggleGeoScope(grp.groupKey)}
                          className="accent-emerald-500 w-3.5 h-3.5"
                        />
                        <span>Scope</span>
                      </label>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Right Pane: Inventory Details for Selected Geographical List */}
          <section className="lg:col-span-7 p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
            {!activeInspectedGroup ? (
              <div className="py-16 text-center space-y-2">
                <div className="text-sm font-medium text-slate-200">
                  Select a Geographical List
                </div>
                <p className="text-xs text-slate-400">
                  Downloaded Khatian files, owner names, and corresponding father&apos;s
                  names for each geographical area will be listed here.
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-800">
                  <div className="space-y-1 min-w-0">
                    <div className="text-xs text-slate-400 font-mono-tabular">
                      {activeInspectedGroup.unionName
                        ? `${activeInspectedGroup.unionName} · `
                        : ''}
                      JL-{activeInspectedGroup.mouzaJlNo || 'N/A'} ·{' '}
                      {activeInspectedGroup.downloadedFileCount} Downloaded Files
                    </div>
                    <h3 className="text-base font-semibold text-white font-bn truncate">
                      {activeInspectedGroup.geographicalName}
                    </h3>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <input
                      ref={areaFileInputRef}
                      type="file"
                      multiple
                      accept=".json,.csv,.tsv,.txt,.html,.htm,.pdf"
                      onChange={handleAreaFileUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => areaFileInputRef.current?.click()}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <FilePlus2 className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Import File to List</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setAreaImportOpen(!areaImportOpen)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium whitespace-nowrap shrink-0"
                    >
                      {areaImportOpen ? 'Close Text Entry' : 'Paste Records'}
                    </button>
                  </div>
                </div>

                {areaImportOpen && (
                  <form
                    onSubmit={handleImportAreaText}
                    className="pb-4 border-b border-slate-800 space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <label
                        htmlFor="area-record-paste"
                        className="text-xs font-medium text-slate-300"
                      >
                        Add Khatian / Owner / Father&apos;s Name Rows to{' '}
                        <span className="text-white font-bn">
                          {activeInspectedGroup.mouzaNameBn ||
                            activeInspectedGroup.mouzaNameEn}
                        </span>
                      </label>
                      <select
                        aria-label="Survey type for pasted records"
                        value={areaImportSurvey}
                        onChange={(e) =>
                          setAreaImportSurvey(e.target.value as SurveyType)
                        }
                        className="px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200"
                      >
                        <option value="CS">CS</option>
                        <option value="SA">SA</option>
                        <option value="RS">RS</option>
                        <option value="BS">BS</option>
                        <option value="MUTATION">MUTATION</option>
                      </select>
                    </div>
                    <textarea
                      id="area-record-paste"
                      rows={4}
                      value={areaImportText}
                      onChange={(e) => setAreaImportText(e.target.value)}
                      placeholder={
                        'KhatianNo, OwnerName, FatherName, DagNo, TotalLand\n104, মোঃ করিম উদ্দিন, মৃত রহিম উদ্দিন, 1420, 0.85'
                      }
                      className="w-full p-3 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono-tabular text-slate-200 focus:outline-none focus:border-emerald-500"
                    />
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold"
                      >
                        Save Rows into Geographical List
                      </button>
                    </div>
                  </form>
                )}

                {/* Downloaded Files Summary */}
                {activeInspectedGroup.downloadedFiles.length > 0 && (
                  <div className="space-y-2 pb-4 border-b border-slate-800">
                    <div className="text-xs font-medium text-slate-400">
                      Stored Downloads in Archive ({activeInspectedGroup.downloadedFiles.length})
                    </div>
                    <div className="max-h-36 overflow-y-auto divide-y divide-slate-800/70">
                      {activeInspectedGroup.downloadedFiles.map((f) => (
                        <div
                          key={f.id}
                          className="py-1.5 flex items-center justify-between gap-3 text-xs"
                        >
                          <span className="text-slate-200 font-mono-tabular truncate">
                            {f.fileName}
                          </span>
                          <span className="text-slate-400 font-mono-tabular whitespace-nowrap shrink-0">
                            {f.surveyType} ·{' '}
                            {f.byteLength
                              ? `${(f.byteLength / 1024).toFixed(1)} KB`
                              : 'Stored'}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Owner & Father's Name Rows Table */}
                {activeInspectedGroup.records.length === 0 ? (
                  <div className="py-8 text-center space-y-2">
                    <div className="text-xs font-medium text-slate-300">
                      No structured owner &amp; father rows extracted for this Mouza yet
                    </div>
                    <p className="text-xs text-slate-400 max-w-md mx-auto">
                      Downloaded files that are scanned image PDFs do not expose plain
                      text automatically. Use &quot;Import File to List&quot; or &quot;Paste
                      Records&quot; above to add owner &amp; father lists for matching.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse">
                      <thead>
                        <tr className="border-b border-slate-800 text-[11px] font-semibold text-slate-400">
                          <th className="py-2.5 px-3">Survey</th>
                          <th className="py-2.5 px-3">Khatian</th>
                          <th className="py-2.5 px-3">Owner Name</th>
                          <th className="py-2.5 px-3">Father / Husband Name</th>
                          <th className="py-2.5 px-3">Dag No</th>
                          <th className="py-2.5 px-3 text-right">Acres</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70 text-xs">
                        {activeInspectedGroup.records.map((rec) => (
                          <tr
                            key={rec.recordId}
                            className="hover:bg-slate-800/30 transition-colors"
                          >
                            <td className="py-2.5 px-3 font-mono-tabular text-emerald-400">
                              {rec.surveyType}
                            </td>
                            <td className="py-2.5 px-3 font-mono-tabular font-semibold text-white">
                              {rec.khatianNo}
                            </td>
                            <td className="py-2.5 px-3 font-bn text-slate-200">
                              {rec.ownerName}
                            </td>
                            <td className="py-2.5 px-3 font-bn text-slate-300">
                              {rec.fatherName || (
                                <span className="text-slate-500">Not listed</span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 font-mono-tabular text-slate-300">
                              {rec.dagNo}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono-tabular text-amber-300">
                              {rec.totalLandAcres}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {/* SUB-MENU 2: UPLOAD INHERITANCE CERTIFICATES */}
      {activeSubTab === 'upload' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left: Multi-Format Upload & Manual Entry */}
          <section className="lg:col-span-7 p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-800">
              <div>
                <h3 className="text-base font-semibold text-white">
                  Upload Inheritance Certificates (ওয়ারিশ সনদ)
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Upload Excel (.xlsx, .xls), CSV, JSON, HTML, TXT, or text-embedded
                  PDF files containing inheritor and father names.
                </p>
              </div>
              <div className="shrink-0">
                <input
                  ref={certFileInputRef}
                  type="file"
                  multiple
                  accept=".xlsx,.xls,.xlsm,.ods,.csv,.tsv,.json,.txt,.html,.htm,.pdf"
                  onChange={handleCertFilesUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => certFileInputRef.current?.click()}
                  disabled={isImportingBulk}
                  className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0"
                >
                  <Upload className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Select Certificate Files</span>
                </button>
              </div>
            </div>

            {/* Bulk Family Tree / Village-Level CSV & Excel Import */}
            <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-white flex items-center gap-2">
                    <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0" />
                    <span>Bulk Family Tree &amp; Village CSV / Excel Upload</span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Upload multi-sheet Excel (.xlsx, .xls) or CSV spreadsheets for an
                    entire family tree or village. Rows are grouped automatically by
                    Certificate No, Deceased Name, and Village/Union.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <input
                    ref={bulkFileInputRef}
                    type="file"
                    multiple
                    accept=".xlsx,.xls,.xlsm,.ods,.csv,.tsv"
                    onChange={handleCertFilesUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={handleDownloadBulkTemplateExcel}
                    className="px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Template (.xlsx)</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadBulkTemplateCsv}
                    className="px-3 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-200 text-xs font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Template (.csv)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => bulkFileInputRef.current?.click()}
                    disabled={isImportingBulk}
                    className="px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 text-xs font-semibold flex items-center gap-2 whitespace-nowrap shrink-0"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>
                      {isImportingBulk
                        ? 'Importing Workbook...'
                        : 'Upload Bulk CSV / Excel'}
                    </span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-800/80 text-[11px] text-slate-400">
                <label className="flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={bulkCarryForward}
                    onChange={(e) => setBulkCarryForward(e.target.checked)}
                    className="accent-emerald-500 w-3.5 h-3.5"
                  />
                  <span>
                    Fill down blank Certificate / Deceased cells for grouped family rows
                  </span>
                </label>
                <span className="font-mono-tabular text-slate-500">
                  Columns: Certificate_No · Village · Deceased_Name · Heir_Name · Father_Name · Relation · Share
                </span>
              </div>

              {lastBulkImportSummary && (
                <div className="pt-3 border-t border-slate-800 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs text-emerald-300 font-medium">
                      Imported {lastBulkImportSummary.certificateCount} family
                      certificate(s) · {lastBulkImportSummary.importedHeirCount} heirs
                      from {lastBulkImportSummary.fileNames.join(', ')} (
                      {lastBulkImportSummary.sheetCount} sheet
                      {lastBulkImportSummary.sheetCount === 1 ? '' : 's'},{' '}
                      {lastBulkImportSummary.totalRowsScanned} rows scanned
                      {lastBulkImportSummary.skippedRowCount > 0
                        ? `, ${lastBulkImportSummary.skippedRowCount} skipped`
                        : ''}
                      )
                    </div>
                    <button
                      type="button"
                      onClick={handleUndoLastBulkImport}
                      className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-rose-300 text-[11px] font-medium flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Undo Batch</span>
                    </button>
                  </div>

                  {lastBulkImportSummary.missingFatherWarningCount > 0 && (
                    <div className="text-[11px] text-amber-300 space-y-1">
                      <div>
                        {lastBulkImportSummary.missingFatherWarningCount} row(s) missing
                        Father/Husband Name (imported and flagged for Unresolved review):
                      </div>
                      <div className="max-h-24 overflow-y-auto space-y-0.5 pl-2 border-l border-amber-500/40 text-slate-300">
                        {lastBulkImportSummary.warnings.slice(0, 8).map((w, idx) => (
                          <div key={`${w.sheetName}_${w.rowNumber}_${idx}`}>
                            [{w.sheetName} Row {w.rowNumber}] {w.heirName} — {w.reason}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Common Certificate Metadata */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="cert-title-input"
                  className="block text-xs text-slate-400 mb-1"
                >
                  Certificate Title / Ref No
                </label>
                <input
                  id="cert-title-input"
                  type="text"
                  value={certTitleInput}
                  onChange={(e) => setCertTitleInput(e.target.value)}
                  placeholder="e.g. Union Warish Sonod #482"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label
                  htmlFor="cert-authority-input"
                  className="block text-xs text-slate-400 mb-1"
                >
                  Issuing Authority / Union
                </label>
                <input
                  id="cert-authority-input"
                  type="text"
                  value={authorityInput}
                  onChange={(e) => setAuthorityInput(e.target.value)}
                  placeholder="e.g. Kaitala South UP"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label
                  htmlFor="cert-deceased-input"
                  className="block text-xs text-slate-400 mb-1"
                >
                  Deceased Person Name (মৃত ব্যক্তি)
                </label>
                <input
                  id="cert-deceased-input"
                  type="text"
                  value={deceasedNameInput}
                  onChange={(e) => setDeceasedNameInput(e.target.value)}
                  placeholder="e.g. মৃত রহিম উদ্দিন"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs font-bn text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
              <div>
                <label
                  htmlFor="cert-deceased-father-input"
                  className="block text-xs text-slate-400 mb-1"
                >
                  Deceased&apos;s Father Name (Optional)
                </label>
                <input
                  id="cert-deceased-father-input"
                  type="text"
                  value={deceasedFatherInput}
                  onChange={(e) => setDeceasedFatherInput(e.target.value)}
                  placeholder="e.g. হাজী জব্বার আলী"
                  className="w-full px-3 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs font-bn text-white focus:outline-none focus:border-emerald-500"
                />
              </div>
            </div>

            {/* Option A: Paste Certificate Text / CSV / JSON */}
            <form
              onSubmit={handleSavePastedCertificate}
              className="pt-4 border-t border-slate-800 space-y-3"
            >
              <label
                htmlFor="cert-raw-textarea"
                className="block text-xs font-semibold text-slate-200"
              >
                Paste Certificate Text, CSV, or JSON
              </label>
              <textarea
                id="cert-raw-textarea"
                rows={4}
                value={certRawText}
                onChange={(e) => setCertRawText(e.target.value)}
                placeholder={
                  'Examples:\n1. নাম: মোঃ করিম উদ্দিন, পিতা: মৃত রহিম উদ্দিন, সম্পর্ক: পুত্র, অংশ: ০.২৫\nOR CSV:\nHeirName,FatherName,Relation,Share\nAbdul Karim,Rahim Uddin,Son,0.25'
                }
                className="w-full p-3 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono-tabular text-slate-200 focus:outline-none focus:border-emerald-500"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  Parse &amp; Save Pasted Certificate
                </button>
              </div>
            </form>

            {/* Option B: Direct Heir & Father's Name Row Entry */}
            <form
              onSubmit={handleSaveManualCertificate}
              className="pt-4 border-t border-slate-800 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-slate-200">
                  Add Heir &amp; Father&apos;s Name Rows Directly
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setManualHeirs((prev) => [
                      ...prev,
                      {
                        heirName: '',
                        fatherOrHusbandName: '',
                        relation: 'পুত্র / Son',
                        sharePortion: '',
                      },
                    ])
                  }
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-400 text-xs font-medium flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add Row</span>
                </button>
              </div>

              <div className="space-y-2">
                {manualHeirs.map((row, idx) => (
                  <div
                    key={idx}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                  >
                    <input
                      type="text"
                      aria-label={`Heir name row ${idx + 1}`}
                      value={row.heirName}
                      onChange={(e) => {
                        const val = e.target.value;
                        setManualHeirs((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, heirName: val } : item
                          )
                        );
                      }}
                      placeholder="Heir Name (ওয়ারিশের নাম)"
                      className="sm:col-span-4 px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs font-bn text-white"
                    />
                    <input
                      type="text"
                      aria-label={`Father or husband name row ${idx + 1}`}
                      value={row.fatherOrHusbandName}
                      onChange={(e) => {
                        const val = e.target.value;
                        setManualHeirs((prev) =>
                          prev.map((item, i) =>
                            i === idx
                              ? { ...item, fatherOrHusbandName: val }
                              : item
                          )
                        );
                      }}
                      placeholder="Father's Name (পিতার নাম)"
                      className="sm:col-span-4 px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs font-bn text-white"
                    />
                    <input
                      type="text"
                      aria-label={`Relation row ${idx + 1}`}
                      value={row.relation}
                      onChange={(e) => {
                        const val = e.target.value;
                        setManualHeirs((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, relation: val } : item
                          )
                        );
                      }}
                      placeholder="Relation"
                      className="sm:col-span-2 px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs text-slate-200"
                    />
                    <input
                      type="text"
                      aria-label={`Share portion row ${idx + 1}`}
                      value={row.sharePortion}
                      onChange={(e) => {
                        const val = e.target.value;
                        setManualHeirs((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, sharePortion: val } : item
                          )
                        );
                      }}
                      placeholder="Share"
                      className="sm:col-span-2 px-2.5 py-2 rounded-lg bg-slate-950 border border-slate-800 text-xs font-mono-tabular text-slate-200"
                    />
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between gap-3 pt-1">
                <span className="text-xs text-emerald-400">
                  {uploadFeedback || ''}
                </span>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  Save Manual Certificate
                </button>
              </div>
            </form>
          </section>

          {/* Right: Uploaded Inheritance Certificates Inventory */}
          <section className="lg:col-span-5 p-5 rounded-2xl bg-slate-900 border border-slate-800 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-800">
              <h3 className="text-sm font-semibold text-white">
                Uploaded Certificates ({certificates.length})
              </h3>
              {certificates.length > 0 && (
                <button
                  type="button"
                  onClick={onClearCertificates}
                  className="text-xs text-rose-400 hover:underline flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Clear All</span>
                </button>
              )}
            </div>

            {certificates.length === 0 ? (
              <div className="py-12 text-center space-y-2">
                <Upload className="w-8 h-8 text-slate-500 mx-auto" />
                <div className="text-sm font-medium text-slate-200">
                  No inheritance certificates uploaded yet
                </div>
                <p className="text-xs text-slate-400 max-w-xs mx-auto">
                  Upload files or add inheritor rows on the left. All heirs and their
                  corresponding father&apos;s names will be matched against your
                  downloaded geographical land lists.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-800 max-h-[560px] overflow-y-auto">
                {certificates.map((cert) => (
                  <div key={cert.certificateId} className="py-3.5 space-y-2">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-xs font-semibold text-white truncate flex items-center gap-2">
                          <span className="truncate">{cert.certificateTitle}</span>
                          <span className="text-[10px] font-mono-tabular text-slate-400 shrink-0">
                            {cert.fileType}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 font-bn">
                          Deceased: {cert.deceasedName}
                          {cert.deceasedFatherName
                            ? ` · Father: ${cert.deceasedFatherName}`
                            : ''}
                          {cert.issuingAuthority
                            ? ` · ${cert.issuingAuthority}`
                            : ''}
                          {' · '}
                          {cert.heirs.length} Heirs
                        </div>
                      </div>

                      <button
                        type="button"
                        aria-label={`Delete certificate ${cert.certificateTitle}`}
                        onClick={() => onDeleteCertificate(cert.certificateId)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-rose-400 hover:bg-slate-800 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <div className="space-y-1 pl-2 border-l border-slate-800">
                      {cert.heirs.map((h) => (
                        <div
                          key={h.heirId}
                          className="text-[11px] text-slate-300 font-bn flex flex-wrap items-center justify-between gap-2"
                        >
                          <span>
                            {h.heirName}{' '}
                            <span className="text-slate-400">
                              (পিতা/স্বামী: {h.fatherOrHusbandName || 'Missing'})
                            </span>
                          </span>
                          <span className="text-slate-400 font-mono-tabular">
                            {h.relation}
                            {h.sharePortion ? ` · ${h.sharePortion}` : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {/* SUB-MENU 3: MATCHES DASHBOARD */}
      {activeSubTab === 'results' && (
        <MatchesDashboard
          categorizedResults={categorizedResults}
          flaggedIds={reviewTriage.flaggedIds}
          removedCount={reviewTriage.removedIds.length}
          initialTab={dashboardTargetTab}
          onToggleFlagRecord={handleToggleFlagRecord}
          onRemoveRecord={handleRemoveDashboardRecord}
          onRestoreRemovedRecords={handleRestoreRemovedRecords}
          onOpenLibrary={() => setActiveSubTab('library')}
          onOpenUpload={() => setActiveSubTab('upload')}
          onRunAutoMatch={handleTriggerAutoMatch}
          isAutoMatchActive={isAutoMatchActive}
        />
      )}
    </div>
  );
};

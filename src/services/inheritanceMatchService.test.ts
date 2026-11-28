import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import * as XLSX from 'xlsx';
import {
  extractStructuredRecordsFromText,
  isStructurallyValidPdf,
  splitOwnerAndFatherName,
} from './binaryValidator.ts';
import {
  analyzeNamePairDiff,
  applyMatchReviewRemoval,
  autoMatchInheritanceRecords,
  buildGeographicalRecordInventory,
  categorizeInheritanceResults,
  computeLevenshteinDistance,
  computeMatchDiscrepancyReport,
  computeNameSimilarity,
  DEFAULT_MATCH_EXPORT_COLUMNS,
  evaluateInheritorRecordHeuristic,
  filterConfirmedMatchesOnly,
  generateBulkInheritanceTemplateCsv,
  generateBulkInheritanceTemplateWorkbookBlob,
  generateConfirmedMatchesReportPdfBlob,
  generateMatchedResultsCsv,
  generateMatchedResultsPdfBlob,
  getMatchResultFieldValue,
  matchInheritanceWithInventory,
  normalizePersonName,
  parseBulkInheritanceFromText,
  parseInheritanceCertificateInput,
  parseInheritanceWorkbookBuffer,
  parseLandRecordsForAreaText,
} from './inheritanceMatchService.ts';
import type {
  KhatianRecord,
  MatchExportColumnConfig,
  QueueTask,
} from '../types/land.ts';

test('splitOwnerAndFatherName extracts Bengali and English inline guardian markers', () => {
  const bn = splitOwnerAndFatherName('মোঃ আব্দুল করিম (পিতা: মৃত রহিম উদ্দিন)');
  assert.equal(bn.ownerName, 'মোঃ আব্দুল করিম');
  assert.equal(bn.fatherName, 'মৃত রহিম উদ্দিন');

  const en = splitOwnerAndFatherName('Abdul Karim s/o Late Rahim Uddin');
  assert.equal(en.ownerName, 'Abdul Karim');
  assert.equal(en.fatherName, 'Late Rahim Uddin');
});

test('extractStructuredRecordsFromText captures explicit and inline father names from JSON and HTML', () => {
  const ctx = {
    districtName: 'Brahmanbaria',
    upazilaName: 'Nabinagar',
    unionName: 'Kaitala South',
    mouzaNameEn: 'Goalai',
    mouzaNameBn: 'গোয়ালী',
    mouzaJlNo: '114',
    surveyType: 'RS' as const,
    sourceUrl: 'https://eporcha.tech/survey-khatian?mouza_jl=114',
  };

  const jsonPayload = JSON.stringify([
    {
      khatian_no: '101',
      owner_name: 'আব্দুল করিম',
      father_name: 'মৃত রহিম উদ্দিন',
      dag_no: '1420',
      total_land: '0.85',
    },
  ]);

  const jsonRecs = extractStructuredRecordsFromText(jsonPayload, ctx);
  assert.equal(jsonRecs.length, 1);
  assert.equal(jsonRecs[0].ownerName, 'আব্দুল করিম');
  assert.equal(jsonRecs[0].fatherName, 'মৃত রহিম উদ্দিন');

  const htmlPayload = `
    <table>
      <tr><th>Khatian</th><th>Owner</th><th>Father</th><th>Dag</th><th>Acres</th></tr>
      <tr><td>205</td><td>সালমা বেগম</td><td>হাজী জব্বার আলী</td><td>881, 882</td><td>1.20</td></tr>
    </table>
  `;
  const htmlRecs = extractStructuredRecordsFromText(htmlPayload, ctx);
  assert.equal(htmlRecs.length, 1);
  assert.equal(htmlRecs[0].khatianNo, '205');
  assert.equal(htmlRecs[0].ownerName, 'সালমা বেগম');
  assert.equal(htmlRecs[0].fatherName, 'হাজী জব্বার আলী');
  assert.equal(htmlRecs[0].dagNo, '881, 882');
  assert.equal(htmlRecs[0].totalLandAcres, '1.20');
});

test('normalizePersonName folds honorifics and Bengali unicode variants cleanly', () => {
  assert.equal(
    normalizePersonName('মোঃ করিম উদ্দিন'),
    normalizePersonName('করিম উদ্দিন')
  );
  assert.equal(
    normalizePersonName('Late Haji Rahim Uddin'),
    normalizePersonName('Rahim Uddin')
  );
});

test('buildGeographicalRecordInventory groups downloaded files and khatian rows under geographical list names', () => {
  const downloadedTask: QueueTask = {
    id: 'task_1',
    endpointType: 'survey-khatian',
    docType: 'SURVEY_KHATIAN',
    divisionNameEn: 'Chattogram',
    districtNameEn: 'Brahmanbaria',
    districtNameBn: 'ব্রাহ্মণবাড়িয়া',
    upazilaNameEn: 'Nabinagar',
    upazilaNameBn: 'নবীনগর',
    unionNameEn: 'Kaitala South',
    unionNameBn: 'কাইতলা দক্ষিণ',
    mouzaId: 'm_114',
    mouzaJlNo: '114',
    mouzaNameEn: 'Goalai',
    mouzaNameBn: 'গোয়ালী',
    surveyType: 'RS',
    fileName: 'Goalai_JL114_RS.pdf',
    targetUrl: 'https://eporcha.tech/survey-khatian?mouza_jl=114',
    status: 'CACHED_INDEXEDDB',
    pdfVerified: true,
    createdAt: '2026-11-27T00:00:00Z',
    updatedAt: '2026-11-27T00:00:00Z',
    retryCount: 0,
  };

  const record: KhatianRecord = {
    recordId: '114_RS_101_0',
    districtName: 'Brahmanbaria',
    upazilaName: 'Nabinagar',
    unionName: 'Kaitala South',
    mouzaNameEn: 'Goalai',
    mouzaNameBn: 'গোয়ালী',
    mouzaJlNo: '114',
    surveyType: 'RS',
    khatianNo: '101',
    ownerName: 'মোঃ করিম উদ্দিন',
    fatherName: 'মৃত রহিম উদ্দিন',
    dagNo: '1420',
    totalLandAcres: '0.85',
    sourceUrl: 'https://eporcha.tech/survey-khatian?mouza_jl=114',
    extractedAt: '2026-11-27T00:00:00Z',
  };

  const inventory = buildGeographicalRecordInventory([downloadedTask], [record]);
  assert.equal(inventory.length, 1);
  assert.ok(inventory[0].geographicalName.includes('Brahmanbaria'));
  assert.ok(inventory[0].geographicalName.includes('Nabinagar'));
  assert.ok(inventory[0].geographicalName.includes('JL-114'));
  assert.equal(inventory[0].downloadedFileCount, 1);
  assert.equal(inventory[0].khatianRecordCount, 1);
});

test('parseInheritanceCertificateInput & matchInheritanceWithInventory match strictly on name AND corresponding father name', () => {
  const rawWarishText = `
মৃত ব্যক্তি: মৃত রহিম উদ্দিন
১. নাম: করিম উদ্দিন, পিতা: রহিম উদ্দিন, সম্পর্ক: পুত্র, অংশ: ০.৫০
২. নাম: রফিকুল ইসলাম, পিতা: জব্বার আলী, সম্পর্ক: ভাগ্নে, অংশ: ০.২৫
  `;

  const cert = parseInheritanceCertificateInput(rawWarishText, {
    certificateTitle: 'Kaitala Warish Sonod #19',
    fileName: 'warish_19.txt',
  });
  assert.ok(cert);
  assert.equal(cert.heirs.length, 2);
  assert.equal(cert.deceasedName, 'মৃত রহিম উদ্দিন');

  const records = parseLandRecordsForAreaText(
    `KhatianNo,OwnerName,FatherName,DagNo,TotalLand
101,মোঃ করিম উদ্দিন,মৃত রহিম উদ্দিন,1420,0.85
102,রফিকুল ইসলাম,মোঃ সাদেক আলী,1425,0.40`,
    {
      districtName: 'Brahmanbaria',
      upazilaName: 'Nabinagar',
      unionName: 'Kaitala South',
      mouzaNameEn: 'Goalai',
      mouzaNameBn: 'গোয়ালী',
      mouzaJlNo: '114',
      surveyType: 'RS',
      sourceUrl: 'https://eporcha.tech/survey-khatian?mouza_jl=114',
    }
  );

  const inventory = buildGeographicalRecordInventory([], records);
  const matches = matchInheritanceWithInventory([cert], inventory);

  // করিম উদ্দিন + রহিম উদ্দিন MUST match Khatian 101;
  // রফিকুল ইসলাম MUST NOT match Khatian 102 because father names differ (জব্বার আলী vs সাদেক আলী)
  assert.equal(matches.length, 1);
  assert.equal(matches[0].khatianNo, '101');
  assert.equal(matches[0].recordOwnerName, 'মোঃ করিম উদ্দিন');
  assert.equal(matches[0].matchedPersonName, 'করিম উদ্দিন');
  assert.equal(matches[0].matchType, 'EXACT_NAME_AND_FATHER');
  assert.equal(matches[0].diffReport?.overallSeverity, 'LOW');
  assert.equal(matches[0].diffReport?.personDiff.tag, 'HONORIFIC_ONLY');

  const csv = generateMatchedResultsCsv(matches);
  assert.ok(csv.startsWith('\uFEFFMatch_ID,Geographical_List_Name'));
  assert.ok(csv.includes('Kaitala Warish Sonod #19'));
  assert.ok(csv.includes('JL-114'));
});

test('generateMatchedResultsCsv and generateMatchedResultsPdfBlob respect customized column headers and produce valid %PDF-', async () => {
  const cert = parseInheritanceCertificateInput(
    'HeirName,FatherName,Relation,Share\nAbdul Karim,Rahim Uddin,Son,0.50',
    { certificateTitle: 'Warish #44', deceasedName: 'Rahim Uddin' }
  );
  assert.ok(cert);

  const records = parseLandRecordsForAreaText(
    'KhatianNo,OwnerName,FatherName,DagNo,TotalLand\n315,Abdul Karim,Rahim Uddin,902,1.25',
    {
      districtName: 'Cumilla',
      upazilaName: 'Muradnagar',
      unionName: 'Bangora',
      mouzaNameEn: 'Bangora',
      mouzaNameBn: 'বাঙ্গরা',
      mouzaJlNo: '42',
      surveyType: 'BS',
      sourceUrl: 'https://eporcha.tech/survey-khatian?mouza_jl=42',
    }
  );
  const inventory = buildGeographicalRecordInventory([], records);
  const matches = matchInheritanceWithInventory([cert], inventory);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].diffReport?.overallSeverity, 'NONE');

  const customColumns: MatchExportColumnConfig[] = [
    {
      key: 'khatianNo',
      defaultHeader: 'Khatian No',
      customHeader: 'খতিয়ান নং (Khatian)',
      enabled: true,
      weight: 1,
    },
    {
      key: 'recordOwnerName',
      defaultHeader: 'Record Owner Name',
      customHeader: 'মালিকের নাম',
      enabled: true,
      weight: 1.5,
    },
    {
      key: 'recordFatherName',
      defaultHeader: 'Record Father Name',
      customHeader: 'পিতার নাম',
      enabled: true,
      weight: 1.5,
    },
    {
      key: 'matchCategory',
      defaultHeader: 'Match Category',
      customHeader: 'Category',
      enabled: false,
      weight: 1.1,
    },
    {
      ...DEFAULT_MATCH_EXPORT_COLUMNS[0],
      enabled: false,
    },
  ];

  const customCsv = generateMatchedResultsCsv(matches, customColumns);
  const firstLine = customCsv.replace(/^\uFEFF/, '').split('\n')[0];
  assert.equal(firstLine, 'খতিয়ান নং (Khatian),মালিকের নাম,পিতার নাম');
  assert.ok(customCsv.includes('315,Abdul Karim,Rahim Uddin'));
  assert.ok(!customCsv.includes('Muradnagar')); // Geographical List disabled

  const pdfColumns = customColumns.map((c) =>
    c.key === 'matchCategory' ? { ...c, enabled: true } : c
  );
  const pdfBlob = await generateMatchedResultsPdfBlob(matches, pdfColumns, {
    reportTitle: 'Custom Inheritance Export Test',
    orientation: 'portrait',
    includeSummaryHeader: true,
  });
  assert.equal(pdfBlob.type, 'application/pdf');
  const buf = await pdfBlob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  assert.ok(bytes.byteLength > 1024);
  assert.equal(isStructurallyValidPdf(bytes), true);
  assert.equal(getMatchResultFieldValue(matches[0], 'matchCategory'), 'Confirmed Matches');
});

test('analyzeNamePairDiff and computeMatchDiscrepancyReport detect spelling variations and middle-name omissions', () => {
  const spellingDiff = analyzeNamePairDiff('Abdul Karim', 'Abdul Kareem');
  assert.equal(spellingDiff.tag, 'SPELLING_VARIATION');
  assert.equal(spellingDiff.hasDiscrepancy, true);
  assert.equal(spellingDiff.recordTokens[1].status, 'VARIATION');
  assert.equal(spellingDiff.certificateTokens[1].status, 'VARIATION');
  assert.ok(spellingDiff.summary.includes('Karim'));
  assert.ok(spellingDiff.summary.includes('Kareem'));

  const bnSpellingDiff = analyzeNamePairDiff('আব্দুল করিম', 'আব্দুল করীম');
  assert.equal(bnSpellingDiff.tag, 'SPELLING_VARIATION');
  assert.equal(bnSpellingDiff.hasDiscrepancy, true);

  const middleOmission = analyzeNamePairDiff(
    'Md. Abdul Haque Karim',
    'Abdul Karim'
  );
  assert.equal(middleOmission.tag, 'MIDDLE_NAME_OMISSION');
  assert.equal(middleOmission.hasDiscrepancy, true);
  assert.equal(middleOmission.recordTokens[0].status, 'HONORIFIC');
  assert.equal(middleOmission.recordTokens[1].status, 'MATCHED');
  assert.equal(middleOmission.recordTokens[2].status, 'EXTRA');
  assert.equal(middleOmission.recordTokens[2].text, 'Haque');

  const report = computeMatchDiscrepancyReport({
    recordOwnerName: 'Abdul Haque Karim',
    recordFatherName: 'Rahim Uddin',
    matchedPersonName: 'Abdul Karim',
    matchedFatherName: 'Raheem Uddin',
  });
  assert.equal(report.overallSeverity, 'REVIEW');
  assert.equal(report.discrepancyCount, 2);
  assert.ok(report.summaryLabel.includes('Haque'));
  assert.ok(report.summaryLabel.includes('Raheem'));

  const cert = parseInheritanceCertificateInput(
    'HeirName,FatherName,Relation,Share\nAbdul Karim,Raheem Uddin,Son,0.50',
    { certificateTitle: 'Warish Spelling Test', deceasedName: 'Raheem Uddin' }
  );
  assert.ok(cert);
  const records = parseLandRecordsForAreaText(
    'KhatianNo,OwnerName,FatherName,DagNo,TotalLand\n510,Abdul Haque Karim,Rahim Uddin,102,0.75',
    {
      districtName: 'Cumilla',
      upazilaName: 'Muradnagar',
      unionName: 'Bangora',
      mouzaNameEn: 'Bangora',
      mouzaNameBn: 'বাঙ্গরা',
      mouzaJlNo: '42',
      surveyType: 'RS',
      sourceUrl: 'https://eporcha.tech/survey-khatian?mouza_jl=42',
    }
  );
  const matches = matchInheritanceWithInventory(
    [cert],
    buildGeographicalRecordInventory([], records)
  );
  assert.equal(matches.length, 1);
  assert.equal(matches[0].diffReport?.overallSeverity, 'REVIEW');
  assert.equal(
    matches[0].diffReport?.personDiff.tag,
    'MIDDLE_NAME_OMISSION'
  );
  assert.equal(
    matches[0].diffReport?.fatherDiff.tag,
    'SPELLING_VARIATION'
  );
  assert.ok(
    getMatchResultFieldValue(matches[0], 'diffSummary').includes('Haque')
  );
});

test('categorizeInheritanceResults groups potential matches via Levenshtein and triages Confirmed, Partial, and Unresolved', () => {
  assert.equal(computeLevenshteinDistance('karim', 'kareem'), 2);
  // Common shared surname suffix ("ali khan") must not falsely boost unrelated first names ("jabbar" vs "sadek")
  assert.ok(computeNameSimilarity('Jabbar Ali Khan', 'Sadek Ali Khan') < 0.65);

  const cert = parseInheritanceCertificateInput(
    `HeirName,FatherName,Relation,Share
Abdul Karim,Rahim Uddin,Son,0.50
Salma Khatun,Jabbar Ali,Daughter,0.25
Rafiqul Islam,Jabbar Ali,Son,0.25
Nasrin Akter,Mofiz Mia,Daughter,0.10`,
    { certificateTitle: 'Categorization Test #1', deceasedName: 'Rahim Uddin' }
  );
  assert.ok(cert);

  const records = parseLandRecordsForAreaText(
    `KhatianNo,OwnerName,FatherName,DagNo,TotalLand
101,Md. Abdul Karim,Late Rahim Uddin,201,1.10
102,Abdul Karim,Rahim Uddin,202,0.40
105,Salma Khatoon,Jabbar Alee,205,0.65
108,Rafiqul Islam,Sadek Ali,208,0.90
112,Kamrul Hasan,,212,0.55`,
    {
      districtName: 'Cumilla',
      upazilaName: 'Muradnagar',
      unionName: 'Bangora',
      mouzaNameEn: 'Bangora',
      mouzaNameBn: 'বাঙ্গরা',
      mouzaJlNo: '42',
      surveyType: 'RS',
      sourceUrl: 'https://eporcha.tech/survey-khatian?mouza_jl=42',
    }
  );

  const inventory = buildGeographicalRecordInventory([], records);
  const categorized = categorizeInheritanceResults([cert], inventory);

  // 1. Confirmed Matches: Abdul Karim + Rahim Uddin matched both Khatian #101 & #102
  assert.equal(categorized.confirmedMatches.length, 2);
  assert.ok(
    categorized.confirmedMatches.every((m) => m.matchCategory === 'CONFIRMED')
  );

  // 2. Partial Matches: Salma Khatun (Jabbar Ali) fuzzy-matched Salma Khatoon (Jabbar Alee) via Levenshtein
  assert.equal(categorized.partialMatches.length, 1);
  assert.equal(categorized.partialMatches[0].khatianNo, '105');
  assert.equal(categorized.partialMatches[0].matchCategory, 'PARTIAL');
  assert.ok((categorized.partialMatches[0].levenshteinEditDistance ?? 0) > 0);

  // 3. Automatic grouping: Abdul Karim's 2 Khatian rows grouped together with summed acres (1.50)
  const abdulGroup = categorized.groupedPotentialMatches.find(
    (g) => g.subjectName === 'Abdul Karim'
  );
  assert.ok(abdulGroup);
  assert.equal(abdulGroup.category, 'CONFIRMED');
  assert.equal(abdulGroup.matchedRecordCount, 2);
  assert.equal(abdulGroup.totalLandAcresSum, '1.50');

  // 4. Unresolved:
  // - Rafiqul Islam flagged with FATHER_NAME_CONFLICT against Khatian #108
  // - Nasrin Akter flagged with NO_KHATIAN_CANDIDATE
  // - Khatian #108 & #112 listed as unclaimed/missing-father Khatian records
  const rafiqUnresolved = categorized.unresolvedItems.find(
    (u) => u.itemSource === 'CERTIFICATE_SUBJECT' && u.subjectName === 'Rafiqul Islam'
  );
  assert.ok(rafiqUnresolved);
  assert.equal(rafiqUnresolved.reason, 'FATHER_NAME_CONFLICT');
  assert.equal(rafiqUnresolved.bestCandidateKhatian, 'RS #108');

  const nasrinUnresolved = categorized.unresolvedItems.find(
    (u) => u.itemSource === 'CERTIFICATE_SUBJECT' && u.subjectName === 'Nasrin Akter'
  );
  assert.ok(nasrinUnresolved);
  assert.equal(nasrinUnresolved.reason, 'NO_KHATIAN_CANDIDATE');

  const khatian112Unresolved = categorized.unresolvedItems.find(
    (u) => u.itemSource === 'KHATIAN_RECORD' && u.khatianNo === '112'
  );
  assert.ok(khatian112Unresolved);
  assert.equal(khatian112Unresolved.reason, 'MISSING_FATHER_FIELD');
});

function extractPdfStreamsText(bytes: Uint8Array): string {
  const rawLatin = Buffer.from(bytes).toString('latin1');
  const chunks: string[] = [rawLatin];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(rawLatin)) !== null) {
    try {
      const deflated = Buffer.from(match[1], 'latin1');
      chunks.push(inflateSync(deflated).toString('latin1'));
    } catch {
      // Uncompressed or non-zlib stream; rawLatin already includes it
    }
  }
  return chunks.join('\n');
}

test('generateConfirmedMatchesReportPdfBlob filters strictly to Confirmed Matches and honors custom headers', async () => {
  const cert = parseInheritanceCertificateInput(
    `HeirName,FatherName,Relation,Share
Abdul Karim,Rahim Uddin,Son,0.50
Salma Khatun,Jabbar Ali,Daughter,0.25`,
    { certificateTitle: 'Confirmed Report Cert', deceasedName: 'Rahim Uddin' }
  );
  assert.ok(cert);

  const records = parseLandRecordsForAreaText(
    `KhatianNo,OwnerName,FatherName,DagNo,TotalLand
101,Md. Abdul Karim,Late Rahim Uddin,201,1.10
105,Salma Khatoon,Jabbar Alee,205,0.65`,
    {
      districtName: 'Cumilla',
      upazilaName: 'Muradnagar',
      unionName: 'Bangora',
      mouzaNameEn: 'Bangora',
      mouzaNameBn: 'বাঙ্গরা',
      mouzaJlNo: '42',
      surveyType: 'RS',
      sourceUrl: 'https://eporcha.tech/survey-khatian?mouza_jl=42',
    }
  );

  const categorized = categorizeInheritanceResults(
    [cert],
    buildGeographicalRecordInventory([], records)
  );
  assert.equal(categorized.allMatches.length, 2);
  assert.equal(categorized.confirmedMatches.length, 1);
  assert.equal(categorized.partialMatches.length, 1);

  const filtered = filterConfirmedMatchesOnly(categorized.allMatches);
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].khatianNo, '101');

  const customColumns: MatchExportColumnConfig[] = [
    {
      key: 'khatianNo',
      defaultHeader: 'Khatian No',
      customHeader: 'Custom Khatian Col',
      enabled: true,
      weight: 1,
    },
    {
      key: 'recordOwnerName',
      defaultHeader: 'Record Owner Name',
      customHeader: 'Custom Owner Col',
      enabled: true,
      weight: 1.5,
    },
    {
      key: 'matchCategory',
      defaultHeader: 'Match Category',
      customHeader: 'Status Tier',
      enabled: true,
      weight: 1.2,
    },
  ];

  // Pass the mixed array (CONFIRMED + PARTIAL) to prove the helper itself strips PARTIAL rows
  const pdfBlob = await generateConfirmedMatchesReportPdfBlob(
    categorized.allMatches,
    customColumns,
    {
      orientation: 'landscape',
      includeSummaryHeader: true,
    }
  );
  assert.equal(pdfBlob.type, 'application/pdf');
  const bytes = new Uint8Array(await pdfBlob.arrayBuffer());
  assert.ok(bytes.byteLength > 1024);
  assert.equal(isStructurallyValidPdf(bytes), true);

  const pdfText = extractPdfStreamsText(bytes);
  assert.ok(pdfText.includes('Confirmed Inheritance Matches Report'));
  assert.ok(pdfText.includes('Confirmed Matches: 1'));
  assert.ok(pdfText.includes('Custom Khatian Col'));
  assert.ok(pdfText.includes('Custom Owner Col'));
  assert.ok(pdfText.includes('Md. Abdul Karim'));
  assert.ok(!pdfText.includes('Salma Khatoon'));
  assert.ok(!pdfText.includes('Salma Khatun'));
});

test('parseBulkInheritanceFromText groups village-level CSV with carry-forward family cells and feeds matching', () => {
  const villageCsv = `\uFEFFCertificate_No,Village_or_Union,Deceased_Name,Heir_Name,Father_or_Husband_Name,Relation,Share_Portion
Warish-01,Goalai / Kaitala South,মৃত রহিম উদ্দিন,মোঃ করিম উদ্দিন,মৃত রহিম উদ্দিন,পুত্র,0.50
,,,সালমা বেগম,মৃত রহিম উদ্দিন,কন্যা,0.25

Warish-02,Bangora / Muradnagar,Late Sadek Ali,Rafiqul Islam,Late Sadek Ali,Son,0.50
,,,Nasrin Akter,,Daughter,0.25
Total,,,,,0.75`;

  const bulk = parseBulkInheritanceFromText(villageCsv, {
    fileName: 'kaitala_village_families.csv',
  });

  assert.equal(bulk.certificates.length, 2);
  assert.equal(bulk.importedHeirCount, 4);
  assert.equal(bulk.missingFatherWarningCount, 1); // Nasrin Akter missing father
  assert.equal(bulk.skippedRowCount, 1); // Total footer row skipped

  const cert1 = bulk.certificates[0];
  assert.equal(cert1.certificateTitle, 'Warish-01');
  assert.equal(cert1.issuingAuthority, 'Goalai / Kaitala South');
  assert.equal(cert1.deceasedName, 'মৃত রহিম উদ্দিন');
  assert.equal(cert1.fileType, 'CSV');
  assert.equal(cert1.heirs.length, 2);
  assert.equal(cert1.heirs[1].heirName, 'সালমা বেগম');
  assert.equal(cert1.heirs[1].fatherOrHusbandName, 'মৃত রহিম উদ্দিন');

  const cert2 = bulk.certificates[1];
  assert.equal(cert2.certificateTitle, 'Warish-02');
  assert.equal(cert2.heirs.length, 2);

  // Verify end-to-end matching against Khatian records
  const records = parseLandRecordsForAreaText(
    `KhatianNo,OwnerName,FatherName,DagNo,TotalLand
101,করিম উদ্দিন,রহিম উদ্দিন,1420,0.85
202,Rafiqul Islam,Sadek Ali,880,1.10`,
    {
      districtName: 'Brahmanbaria',
      upazilaName: 'Nabinagar',
      unionName: 'Kaitala South',
      mouzaNameEn: 'Goalai',
      mouzaNameBn: 'গোয়ালী',
      mouzaJlNo: '114',
      surveyType: 'RS',
      sourceUrl: 'https://eporcha.tech/survey-khatian?mouza_jl=114',
    }
  );
  const categorized = categorizeInheritanceResults(
    bulk.certificates,
    buildGeographicalRecordInventory([], records)
  );
  assert.equal(categorized.confirmedMatches.length, 2);
});

test('parseInheritanceWorkbookBuffer parses multi-sheet Excel (.xlsx) workbooks and template blobs round-trip cleanly', async () => {
  const wb = XLSX.utils.book_new();
  const sheet1 = XLSX.utils.aoa_to_sheet([
    ['Kaitala Union Village Inheritance Register 2026'],
    [
      'সনদ নং',
      'গ্রাম / ইউনিয়ন',
      'মৃত ব্যক্তি',
      'ওয়ারিশের নাম',
      'পিতার নাম',
      'সম্পর্ক',
      'অংশ',
    ],
    [
      'Sonod-301',
      'গোয়ালী',
      'মৃত আবুল কালাম',
      'তারেক হাসান',
      'মৃত আবুল কালাম',
      'পুত্র',
      '0.50',
    ],
    [
      '',
      '',
      '',
      'নাজমা আক্তার',
      'মৃত আবুল কালাম',
      'কন্যা',
      '0.25',
    ],
  ]);
  const sheet2 = XLSX.utils.aoa_to_sheet([
    ['Certificate_No', 'Deceased_Name', 'Heir_Name', 'Father_Name', 'Relation'],
    ['Sonod-302', 'Haji Jabbar Ali', 'Kamal Uddin', 'Haji Jabbar Ali', 'Son'],
  ]);
  XLSX.utils.book_append_sheet(wb, sheet1, 'Ward_01_Goalai');
  XLSX.utils.book_append_sheet(wb, sheet2, 'Ward_02_Bangora');

  const xlsxArrayBuffer = XLSX.write(wb, {
    bookType: 'xlsx',
    type: 'array',
  }) as ArrayBuffer;

  const parsedWorkbook = parseInheritanceWorkbookBuffer(xlsxArrayBuffer, {
    fileName: 'village_family_trees.xlsx',
  });

  assert.equal(parsedWorkbook.sheetCount, 2);
  assert.equal(parsedWorkbook.certificates.length, 2);
  assert.equal(parsedWorkbook.importedHeirCount, 3);
  assert.equal(parsedWorkbook.certificates[0].fileType, 'EXCEL');
  assert.equal(parsedWorkbook.certificates[0].certificateTitle, 'Sonod-301');
  assert.equal(parsedWorkbook.certificates[0].heirs.length, 2);
  assert.equal(parsedWorkbook.certificates[1].certificateTitle, 'Sonod-302');
  assert.equal(parsedWorkbook.certificates[1].issuingAuthority, 'Ward_02_Bangora');

  // Round-trip both official downloadable templates
  const templateCsv = generateBulkInheritanceTemplateCsv();
  const parsedCsvTemplate = parseBulkInheritanceFromText(templateCsv, {
    fileName: 'template.csv',
  });
  assert.equal(parsedCsvTemplate.certificates.length, 2);
  assert.equal(parsedCsvTemplate.importedHeirCount, 4);

  const templateXlsxBlob = generateBulkInheritanceTemplateWorkbookBlob();
  const parsedXlsxTemplate = parseInheritanceWorkbookBuffer(
    await templateXlsxBlob.arrayBuffer(),
    { fileName: 'template.xlsx' }
  );
  assert.equal(parsedXlsxTemplate.certificates.length, 2);
  assert.equal(parsedXlsxTemplate.importedHeirCount, 4);
  assert.equal(parsedXlsxTemplate.missingFatherWarningCount, 0);
});

test('applyMatchReviewRemoval excludes removed match and unresolved IDs and updates group/summary totals', () => {
  const records = parseLandRecordsForAreaText(
    [
      'KhatianNo,OwnerName,FatherName,DagNo,TotalLand',
      '101,তারেক হাসান,আবুল কালাম,501,1.20',
      '102,নাজমা আক্তার,আবুল কালাম,502,0.40',
    ].join('\n'),
    {
      districtName: 'Brahmanbaria',
      upazilaName: 'Nabinagar',
      unionName: 'Kaitala South',
      mouzaNameEn: 'Goalai',
      mouzaNameBn: 'গোয়ালী',
      mouzaJlNo: '114',
      surveyType: 'RS',
      sourceUrl: 'https://eporcha.tech/survey-khatian?mouza_jl=114',
    }
  );
  const inventory = buildGeographicalRecordInventory([], records, new Set());
  const cert = parseInheritanceCertificateInput(
    [
      'HeirName,FatherName,Relation,Share',
      'তারেক হাসান,আবুল কালাম,পুত্র,0.50',
      'নাজমা আক্তার,আবুল কালাম,কন্যা,0.25',
      'অমিল ওয়ারিশ,অজানা পিতা,পুত্র,0.25',
    ].join('\n'),
    {
      certificateTitle: 'Sonod-Remove-Test',
      deceasedName: 'আবুল কালাম',
    }
  );
  assert.ok(cert);

  const raw = categorizeInheritanceResults([cert], inventory);
  assert.equal(raw.confirmedMatches.length, 2);
  assert.equal(raw.unresolvedItems.length, 1);

  const removedMatchId = raw.confirmedMatches[0].matchId;
  const removedUnresolvedId = raw.unresolvedItems[0].unresolvedId;

  const filtered = applyMatchReviewRemoval(
    raw,
    new Set([removedMatchId, removedUnresolvedId])
  );

  assert.equal(filtered.confirmedMatches.length, 1);
  assert.equal(filtered.allMatches.length, 1);
  assert.equal(filtered.unresolvedItems.length, 0);
  assert.equal(filtered.summary.confirmedCount, 1);
  assert.equal(filtered.summary.unresolvedCount, 0);
  assert.equal(filtered.summary.groupedCount, 1);
  assert.equal(filtered.groupedPotentialMatches[0].matchedRecordCount, 1);
});

test('autoMatchInheritanceRecords heuristic moves matches with similarity score > 90% to Confirmed', () => {
  // Test evaluateInheritorRecordHeuristic directly on high-similarity pair (>90%)
  const singleHighSim = evaluateInheritorRecordHeuristic(
    { inheritorName: 'Tarek Hasan', fatherName: 'Abul Kalam' },
    { ownerName: 'Tarek Hassan', fatherName: 'Abul Kalam' },
    90
  );
  assert.ok(singleHighSim.similarityScore > 90, `Expected score > 90, got ${singleHighSim.similarityScore}`);
  assert.equal(singleHighSim.isConfirmed, true);
  assert.equal(singleHighSim.category, 'CONFIRMED');

  // Test lower similarity pair (<90%) does not auto-confirm
  const singleLowSim = evaluateInheritorRecordHeuristic(
    { inheritorName: 'Abdul Karim', fatherName: 'Rahim Uddin' },
    { ownerName: 'Abdul Karim', fatherName: 'Sadek Ali' },
    90
  );
  assert.equal(singleLowSim.isConfirmed, false);
  assert.notEqual(singleLowSim.category, 'CONFIRMED');

  // Test autoMatchInheritanceRecords on entire certificate & tabular records set
  const cert = parseInheritanceCertificateInput(
    [
      'HeirName,FatherName,Relation,Share',
      'Abdul Karim,Rahim Uddin,Son,0.50',
      'Tarek Hasan,Abul Kalam,Son,0.25',
      'Rafiqul Islam,Jabbar Ali,Son,0.25',
    ].join('\n'),
    { certificateTitle: 'Auto-Match Test Certificate' }
  );
  assert.ok(cert);

  const tabularRecords = parseLandRecordsForAreaText(
    [
      'KhatianNo,OwnerName,FatherName,DagNo,TotalLand',
      '101,Abdul Karim,Rahim Uddin,201,1.00',
      '102,Tarek Hassan,Abul Kalam,202,0.75',
      '103,Rafiqul Islam,Sadek Ali,203,0.50',
    ].join('\n'),
    {
      districtName: 'Cumilla',
      upazilaName: 'Muradnagar',
      unionName: 'Bangora',
      mouzaNameEn: 'Bangora',
      mouzaNameBn: 'বাঙ্গরা',
      mouzaJlNo: '42',
      surveyType: 'RS',
      sourceUrl: 'https://eporcha.tech/survey-khatian?mouza_jl=42',
    }
  );

  const inventory = buildGeographicalRecordInventory([], tabularRecords);

  // Baseline categorization: Tarek Hasan has nameSim 0.925 < 0.94 so baseline categorizes as PARTIAL
  const baseline = categorizeInheritanceResults([cert], inventory);
  assert.equal(baseline.confirmedMatches.length, 1); // Only Abdul Karim
  assert.equal(baseline.partialMatches.length, 1); // Tarek Hasan is partial in baseline

  // Running autoMatchInheritanceRecords with >90% threshold moves Tarek Hasan to Confirmed
  const autoMatchResult = autoMatchInheritanceRecords([cert], inventory, {
    similarityThreshold: 90,
  });

  assert.equal(autoMatchResult.confirmedMatches.length, 2); // Both Abdul Karim & Tarek Hasan confirmed
  assert.equal(autoMatchResult.summary.promotedToConfirmedCount, 1);
  assert.equal(autoMatchResult.summary.partialCount, 0);
  assert.ok(
    autoMatchResult.confirmedMatches.some(
      (m) => m.matchedPersonName === 'Tarek Hasan' && m.matchCategory === 'CONFIRMED'
    )
  );
  assert.ok(autoMatchResult.feedbackMessage.includes('moved to \'Confirmed\''));
});


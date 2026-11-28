import { jsPDF } from 'jspdf';
import * as XLSX from 'xlsx';
import {
  AutoMatchEvaluationSummary,
  AutoMatchExecutionResult,
  AutoMatchOptions,
  BulkInheritanceImportResult,
  BulkInheritanceImportWarning,
  CategorizedInheritanceResults,
  FieldNameDiff,
  GeoRecordInventoryGroup,
  InheritanceCertificate,
  InheritanceHeirRecord,
  InheritanceMatchResult,
  InheritanceMatchType,
  KhatianRecord,
  MatchCategory,
  MatchDiscrepancyReport,
  MatchExportColumnConfig,
  MatchExportColumnKey,
  MatchExportOptions,
  NameDiffSegment,
  NameDiffTag,
  PotentialMatchGroup,
  QueueTask,
  SurveyType,
  UnresolvedInheritanceItem,
  UnresolvedReason,
} from '../types/land';
import {
  extractStructuredRecordsFromText,
  splitOwnerAndFatherName,
} from './binaryValidator';
import {
  getAllVerifiedPdfBlobs,
  saveExtractedKhatianRecords,
} from './storageService';

const HONORIFIC_PREFIXES = new Set([
  'মৃত',
  'মরহুম',
  'মরহুমা',
  'মোঃ',
  'মো:',
  'মোহাম্মদ',
  'মোহাম্মাদ',
  'মোছাঃ',
  'মোছা:',
  'মোসাম্মৎ',
  'মোসাঃ',
  'হাজী',
  'হাজি',
  'আলহাজ্ব',
  'আলহাজ',
  'মাওলানা',
  'মুফতি',
  'শ্রী',
  'শ্রীমতী',
  'বাবু',
  'জনাব',
  'জনাবা',
  'বেগম',
  'ডাঃ',
  'ডা.',
  'এডঃ',
  'late',
  'lt',
  'md',
  'mohammad',
  'mohammed',
  'muhammad',
  'mst',
  'mosammat',
  'haji',
  'alhaj',
  'sri',
  'sree',
  'srimati',
  'mr',
  'mrs',
  'ms',
  'miss',
  'dr',
  'adv',
  'begum',
  'sk',
  'sheikh',
]);

export function normalizePersonName(raw: string | undefined | null): string {
  if (!raw) return '';
  let text = String(raw)
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '') // strip ZWSP / ZWNJ / ZWJ
    .replace(/\u09CE/g, '\u09A4\u09CD') // khanda ta -> ta + hasanta
    .replace(/\u09DC/g, '\u09A1\u09BC')
    .replace(/\u09DD/g, '\u09A2\u09BC')
    .replace(/\u09DF/g, '\u09AF\u09BC')
    .replace(/['"`.,:;!?()[\]{}<>|/\\~_*+=-]/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return '';

  const tokens = text
    .split(' ')
    .map((tok) => tok.trim())
    .filter((tok) => tok.length > 0 && !HONORIFIC_PREFIXES.has(tok));

  return tokens.join(' ').trim();
}

export function tokenizePersonName(raw: string | undefined | null): string[] {
  const norm = normalizePersonName(raw);
  return norm ? norm.split(' ').filter(Boolean) : [];
}

export function computeLevenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a) return b.length;
  if (!b) return a.length;

  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;

  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }

  return prev[b.length];
}

function levenshteinSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;

  return 1 - computeLevenshteinDistance(a, b) / maxLen;
}

export function computeNameSimilarity(
  rawA: string | undefined | null,
  rawB: string | undefined | null
): number {
  const normA = normalizePersonName(rawA);
  const normB = normalizePersonName(rawB);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  // Compact whitespace comparison (handles "Abdul Karim" vs "AbdulKarim")
  const compactA = normA.replace(/\s+/g, '');
  const compactB = normB.replace(/\s+/g, '');
  if (compactA === compactB) return 0.98;

  const tokensA = normA.split(' ');
  const tokensB = normB.split(' ');
  const setB = new Set(tokensB);
  let commonTokens = 0;
  for (const t of tokensA) {
    if (setB.has(t)) commonTokens++;
  }

  const tokenUnion = new Set([...tokensA, ...tokensB]).size;
  const jaccard = tokenUnion > 0 ? commonTokens / tokenUnion : 0;

  // Subset boost when multi-token name has full token overlap (e.g. "করিম উদ্দিন" inside "আব্দুল করিম উদ্দিন")
  const minTokenCount = Math.min(tokensA.length, tokensB.length);
  const containment = minTokenCount > 0 ? commonTokens / minTokenCount : 0;

  const editSim = levenshteinSimilarity(compactA, compactB);

  // Token-level Levenshtein alignment: handles spelling variations + middle-name omissions
  // without letting a shared surname alone mask a completely different first name.
  const shorterTokens = tokensA.length <= tokensB.length ? tokensA : tokensB;
  const longerTokens = tokensA.length <= tokensB.length ? tokensB : tokensA;
  let tokenEditSim = 0;
  if (shorterTokens.length > 0 && longerTokens.length > 0) {
    const usedLonger = new Set<number>();
    let bestSum = 0;
    let minBest = 1;
    for (const st of shorterTokens) {
      let bestSim = 0;
      let bestIdx = -1;
      for (let li = 0; li < longerTokens.length; li++) {
        if (usedLonger.has(li)) continue;
        const sim = levenshteinSimilarity(st, longerTokens[li]);
        if (sim > bestSim) {
          bestSim = sim;
          bestIdx = li;
        }
      }
      if (bestIdx >= 0) usedLonger.add(bestIdx);
      bestSum += bestSim;
      if (bestSim < minBest) minBest = bestSim;
    }
    if (minBest >= 0.45) {
      const avgBest = bestSum / shorterTokens.length;
      const lengthPenalty = 0.86 + 0.14 * (shorterTokens.length / longerTokens.length);
      tokenEditSim = avgBest * lengthPenalty;
    }
  }

  return Math.max(
    editSim,
    tokenEditSim,
    jaccard * 0.65 + containment * 0.35 * (commonTokens > 0 ? 1 : 0)
  );
}

export function evaluatePersonAndFatherMatch(params: {
  candidateName: string;
  candidateFather: string;
  recordName: string;
  recordFather?: string;
  confirmedThreshold?: number;
}): {
  matched: boolean;
  category: MatchCategory;
  score: number;
  nameSimilarityPct: number;
  fatherSimilarityPct: number;
  levenshteinDistance: number;
  isExact: boolean;
  reason: string;
} {
  const recSplit = splitOwnerAndFatherName(
    params.recordName,
    params.recordFather
  );
  const candSplit = splitOwnerAndFatherName(
    params.candidateName,
    params.candidateFather
  );

  const normCandName = normalizePersonName(candSplit.ownerName);
  const normRecName = normalizePersonName(recSplit.ownerName);
  const normCandFather = normalizePersonName(candSplit.fatherName || '');
  const normRecFather = normalizePersonName(recSplit.fatherName || '');

  // Strict requirement: BOTH person name and father's name must be non-empty
  if (!normCandName || !normRecName || !normCandFather || !normRecFather) {
    return {
      matched: false,
      category: 'UNRESOLVED',
      score: 0,
      nameSimilarityPct: 0,
      fatherSimilarityPct: 0,
      levenshteinDistance: 0,
      isExact: false,
      reason: 'Missing person or father name field',
    };
  }

  const nameSim = computeNameSimilarity(normCandName, normRecName);
  const fatherSim = computeNameSimilarity(normCandFather, normRecFather);
  const levDist =
    computeLevenshteinDistance(normCandName, normRecName) +
    computeLevenshteinDistance(normCandFather, normRecFather);

  const nameSimilarityPct = Number((nameSim * 100).toFixed(1));
  const fatherSimilarityPct = Number((fatherSim * 100).toFixed(1));
  const combinedScore = Number(((nameSim * 0.55 + fatherSim * 0.45) * 100).toFixed(1));

  // Require alignment on BOTH Name AND corresponding Father's Name
  const passesDualFuzzy =
    (nameSim >= 0.68 && fatherSim >= 0.68) ||
    (nameSim >= 0.82 && fatherSim >= 0.62 && combinedScore >= 72);

  if (!passesDualFuzzy) {
    return {
      matched: false,
      category: 'UNRESOLVED',
      score: combinedScore,
      nameSimilarityPct,
      fatherSimilarityPct,
      levenshteinDistance: levDist,
      isExact: false,
      reason:
        nameSim >= 0.72 && fatherSim < 0.62
          ? "Father's name conflict"
          : 'Below fuzzy similarity threshold',
    };
  }

  const isExact = nameSim >= 0.98 && fatherSim >= 0.98;
  const targetThreshold =
    params.confirmedThreshold !== undefined
      ? params.confirmedThreshold > 1
        ? params.confirmedThreshold / 100
        : params.confirmedThreshold
      : 0.94;
  const isConfirmedThreshold =
    (nameSim >= targetThreshold && fatherSim >= targetThreshold) ||
    (combinedScore >= targetThreshold * 100 && nameSim >= 0.85 && fatherSim >= 0.80);
  const category: MatchCategory = isConfirmedThreshold ? 'CONFIRMED' : 'PARTIAL';

  return {
    matched: true,
    category,
    score: combinedScore,
    nameSimilarityPct,
    fatherSimilarityPct,
    levenshteinDistance: levDist,
    isExact,
    reason: isConfirmedThreshold
      ? 'High-confidence name & father alignment'
      : 'Fuzzy Levenshtein / spelling or token variation match',
  };
}

function normalizeSingleToken(rawToken: string): string {
  return rawToken
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u09CE/g, '\u09A4\u09CD')
    .replace(/\u09DC/g, '\u09A1\u09BC')
    .replace(/\u09DD/g, '\u09A2\u09BC')
    .replace(/\u09DF/g, '\u09AF\u09BC')
    .replace(/['"`.,:;!?()[\]{}<>|/\\~_*+=-]/g, '')
    .toLowerCase()
    .trim();
}

export function analyzeNamePairDiff(
  recordRaw: string,
  certificateRaw: string
): FieldNameDiff {
  const recRawTokens = (recordRaw || '').trim().split(/\s+/).filter(Boolean);
  const certRawTokens = (certificateRaw || '').trim().split(/\s+/).filter(Boolean);

  const recMeta = recRawTokens.map((raw) => {
    const norm = normalizeSingleToken(raw);
    return {
      raw,
      norm,
      isHonorific: !norm || HONORIFIC_PREFIXES.has(norm),
    };
  });

  const certMeta = certRawTokens.map((raw) => {
    const norm = normalizeSingleToken(raw);
    return {
      raw,
      norm,
      isHonorific: !norm || HONORIFIC_PREFIXES.has(norm),
    };
  });

  const recCoreIndices: number[] = [];
  recMeta.forEach((m, i) => {
    if (!m.isHonorific) recCoreIndices.push(i);
  });

  const certCoreIndices: number[] = [];
  certMeta.forEach((m, i) => {
    if (!m.isHonorific) certCoreIndices.push(i);
  });

  const recStatus = new Array<NameDiffSegment['status']>(recMeta.length).fill(
    'EXTRA'
  );
  const certStatus = new Array<NameDiffSegment['status']>(certMeta.length).fill(
    'EXTRA'
  );

  recMeta.forEach((m, i) => {
    if (m.isHonorific) recStatus[i] = 'HONORIFIC';
  });
  certMeta.forEach((m, i) => {
    if (m.isHonorific) certStatus[i] = 'HONORIFIC';
  });

  const matchedRecCore = new Set<number>();
  const matchedCertCore = new Set<number>();

  // Pass 1: exact normalized token matching
  for (let ri = 0; ri < recCoreIndices.length; ri++) {
    const rIdx = recCoreIndices[ri];
    for (let ci = 0; ci < certCoreIndices.length; ci++) {
      if (matchedCertCore.has(ci)) continue;
      const cIdx = certCoreIndices[ci];
      if (recMeta[rIdx].norm === certMeta[cIdx].norm) {
        recStatus[rIdx] = 'MATCHED';
        certStatus[cIdx] = 'MATCHED';
        matchedRecCore.add(ri);
        matchedCertCore.add(ci);
        break;
      }
    }
  }

  // Pass 2: best spelling-variation pairing among remaining core tokens
  const variations: Array<{ recRaw: string; certRaw: string }> = [];
  const variationCandidates: Array<{
    ri: number;
    ci: number;
    sim: number;
  }> = [];

  for (let ri = 0; ri < recCoreIndices.length; ri++) {
    if (matchedRecCore.has(ri)) continue;
    const rTok = recMeta[recCoreIndices[ri]].norm;
    for (let ci = 0; ci < certCoreIndices.length; ci++) {
      if (matchedCertCore.has(ci)) continue;
      const cTok = certMeta[certCoreIndices[ci]].norm;
      const sim = levenshteinSimilarity(rTok, cTok);
      if (sim >= 0.5) {
        variationCandidates.push({ ri, ci, sim });
      }
    }
  }

  variationCandidates.sort((a, b) => b.sim - a.sim);
  for (const cand of variationCandidates) {
    if (matchedRecCore.has(cand.ri) || matchedCertCore.has(cand.ci)) continue;
    const rIdx = recCoreIndices[cand.ri];
    const cIdx = certCoreIndices[cand.ci];
    recStatus[rIdx] = 'VARIATION';
    certStatus[cIdx] = 'VARIATION';
    matchedRecCore.add(cand.ri);
    matchedCertCore.add(cand.ci);
    variations.push({
      recRaw: recMeta[rIdx].raw,
      certRaw: certMeta[cIdx].raw,
    });
  }

  const omittedMiddleTokens: string[] = [];
  const otherUnmatchedTokens: string[] = [];

  for (let ri = 0; ri < recCoreIndices.length; ri++) {
    if (matchedRecCore.has(ri)) continue;
    const rawTok = recMeta[recCoreIndices[ri]].raw;
    const isMiddle =
      recCoreIndices.length >= 3 &&
      ri > 0 &&
      ri < recCoreIndices.length - 1;
    if (isMiddle) {
      omittedMiddleTokens.push(rawTok);
    } else {
      otherUnmatchedTokens.push(rawTok);
    }
  }

  for (let ci = 0; ci < certCoreIndices.length; ci++) {
    if (matchedCertCore.has(ci)) continue;
    const rawTok = certMeta[certCoreIndices[ci]].raw;
    const isMiddle =
      certCoreIndices.length >= 3 &&
      ci > 0 &&
      ci < certCoreIndices.length - 1;
    if (isMiddle) {
      omittedMiddleTokens.push(rawTok);
    } else {
      otherUnmatchedTokens.push(rawTok);
    }
  }

  const recordTokens: NameDiffSegment[] = recMeta.map((m, i) => ({
    text: m.raw,
    status: recStatus[i],
  }));
  const certificateTokens: NameDiffSegment[] = certMeta.map((m, i) => ({
    text: m.raw,
    status: certStatus[i],
  }));

  let tag: NameDiffTag = 'EXACT';
  let hasDiscrepancy = false;
  let summary = 'Exact match';

  if (omittedMiddleTokens.length > 0) {
    tag = 'MIDDLE_NAME_OMISSION';
    hasDiscrepancy = true;
    const omittedPart = `Middle name omitted: ${omittedMiddleTokens
      .map((t) => `"${t}"`)
      .join(', ')}`;
    if (variations.length > 0) {
      summary = `${omittedPart}; spelling: ${variations
        .map((v) => `"${v.recRaw}" vs "${v.certRaw}"`)
        .join(', ')}`;
    } else {
      summary = omittedPart;
    }
  } else if (otherUnmatchedTokens.length > 0) {
    const compactRec = normalizePersonName(recordRaw).replace(/\s+/g, '');
    const compactCert = normalizePersonName(certificateRaw).replace(/\s+/g, '');
    if (compactRec && compactRec === compactCert) {
      tag = 'SPELLING_VARIATION';
      hasDiscrepancy = true;
      summary = 'Spacing difference';
    } else {
      tag = 'TOKEN_MISMATCH';
      hasDiscrepancy = true;
      const tokPart = `Extra/omitted token: ${otherUnmatchedTokens
        .map((t) => `"${t}"`)
        .join(', ')}`;
      summary =
        variations.length > 0
          ? `${tokPart}; spelling: ${variations
              .map((v) => `"${v.recRaw}" vs "${v.certRaw}"`)
              .join(', ')}`
          : tokPart;
    }
  } else if (variations.length > 0) {
    tag = 'SPELLING_VARIATION';
    hasDiscrepancy = true;
    summary = `Spelling: ${variations
      .map((v) => `"${v.recRaw}" vs "${v.certRaw}"`)
      .join(', ')}`;
  } else {
    const recHonorifics = recMeta
      .filter((m) => m.isHonorific)
      .map((m) => m.norm)
      .join(' ');
    const certHonorifics = certMeta
      .filter((m) => m.isHonorific)
      .map((m) => m.norm)
      .join(' ');
    const cleanRec = (recordRaw || '').trim();
    const cleanCert = (certificateRaw || '').trim();
    if (recHonorifics !== certHonorifics || cleanRec !== cleanCert) {
      tag = 'HONORIFIC_ONLY';
      hasDiscrepancy = false;
      summary =
        recHonorifics !== certHonorifics
          ? 'Honorific prefix differs only'
          : 'Punctuation / case difference only';
    }
  }

  return {
    tag,
    hasDiscrepancy,
    summary,
    recordTokens,
    certificateTokens,
  };
}

export function computeMatchDiscrepancyReport(params: {
  recordOwnerName: string;
  recordFatherName: string;
  matchedPersonName: string;
  matchedFatherName: string;
}): MatchDiscrepancyReport {
  const personDiff = analyzeNamePairDiff(
    params.recordOwnerName,
    params.matchedPersonName
  );
  const fatherDiff = analyzeNamePairDiff(
    params.recordFatherName,
    params.matchedFatherName
  );

  const discrepancyParts: string[] = [];
  if (personDiff.hasDiscrepancy) {
    discrepancyParts.push(`Name: ${personDiff.summary}`);
  }
  if (fatherDiff.hasDiscrepancy) {
    discrepancyParts.push(`Father: ${fatherDiff.summary}`);
  }

  const discrepancyCount =
    (personDiff.hasDiscrepancy ? 1 : 0) + (fatherDiff.hasDiscrepancy ? 1 : 0);

  let overallSeverity: MatchDiscrepancyReport['overallSeverity'] = 'NONE';
  let summaryLabel = 'Exact Match';

  if (discrepancyCount > 0) {
    overallSeverity = 'REVIEW';
    summaryLabel = discrepancyParts.join(' · ');
  } else if (
    personDiff.tag === 'HONORIFIC_ONLY' ||
    fatherDiff.tag === 'HONORIFIC_ONLY'
  ) {
    overallSeverity = 'LOW';
    summaryLabel = 'Honorific Difference Only';
  }

  return {
    overallSeverity,
    discrepancyCount,
    summaryLabel,
    personDiff,
    fatherDiff,
  };
}

export function buildGeographicalGroupKey(parts: {
  districtName?: string;
  upazilaName?: string;
  mouzaJlNo?: string;
  mouzaNameEn?: string;
}): string {
  const district = (parts.districtName || 'unknown').trim().toLowerCase();
  const upazila = (parts.upazilaName || 'unknown').trim().toLowerCase();
  const jl = (parts.mouzaJlNo || '').trim().toLowerCase();
  const mouza = (parts.mouzaNameEn || 'unknown').trim().toLowerCase();
  return `${district}::${upazila}::${jl || mouza}`;
}

export function formatGeographicalListName(parts: {
  districtName?: string;
  upazilaName?: string;
  mouzaNameBn?: string;
  mouzaNameEn?: string;
  mouzaJlNo?: string;
}): string {
  const district = (parts.districtName || '').trim();
  const upazila = (parts.upazilaName || '').trim();
  const mouzaBn = (parts.mouzaNameBn || '').trim();
  const mouzaEn = (parts.mouzaNameEn || '').trim();
  const jl = (parts.mouzaJlNo || '').trim();

  const mouzaPart =
    mouzaBn && mouzaEn && mouzaBn !== mouzaEn
      ? `${mouzaBn} (${mouzaEn})`
      : mouzaBn || mouzaEn || 'Unnamed Mouza';

  const segments = [
    district,
    upazila,
    jl ? `${mouzaPart} · JL-${jl}` : mouzaPart,
  ].filter(Boolean);

  return segments.join(' / ');
}

export function buildGeographicalRecordInventory(
  tasks: QueueTask[],
  khatianRecords: KhatianRecord[],
  verifiedBlobTaskIds: Set<string> = new Set()
): GeoRecordInventoryGroup[] {
  const groups = new Map<
    string,
    GeoRecordInventoryGroup & { surveySet: Set<SurveyType>; recordIds: Set<string> }
  >();

  const ensureGroup = (meta: {
    districtName: string;
    upazilaName: string;
    unionName: string;
    mouzaNameEn: string;
    mouzaNameBn: string;
    mouzaJlNo: string;
  }) => {
    const groupKey = buildGeographicalGroupKey(meta);
    let existing = groups.get(groupKey);
    if (!existing) {
      existing = {
        groupKey,
        geographicalName: formatGeographicalListName(meta),
        districtName: meta.districtName || 'Unknown District',
        upazilaName: meta.upazilaName || 'Unknown Upazila',
        unionName: meta.unionName || '',
        mouzaNameEn: meta.mouzaNameEn || '',
        mouzaNameBn: meta.mouzaNameBn || '',
        mouzaJlNo: meta.mouzaJlNo || '',
        surveys: [],
        downloadedFileCount: 0,
        khatianRecordCount: 0,
        records: [],
        downloadedFiles: [],
        surveySet: new Set<SurveyType>(),
        recordIds: new Set<string>(),
      };
      groups.set(groupKey, existing);
    }
    return existing;
  };

  for (const task of tasks) {
    const isDownloaded =
      task.status === 'CACHED_INDEXEDDB' ||
      task.status === 'HTML_INDEX_EXTRACTED' ||
      verifiedBlobTaskIds.has(task.id);

    if (!isDownloaded) continue;

    const grp = ensureGroup({
      districtName: task.districtNameEn || task.districtNameBn,
      upazilaName: task.upazilaNameEn || task.upazilaNameBn,
      unionName: task.unionNameEn || task.unionNameBn,
      mouzaNameEn: task.mouzaNameEn,
      mouzaNameBn: task.mouzaNameBn,
      mouzaJlNo: task.mouzaJlNo,
    });
    grp.downloadedFiles.push(task);
    grp.downloadedFileCount = grp.downloadedFiles.length;
    if (task.surveyType) {
      grp.surveySet.add(task.surveyType);
    }
  }

  for (const rec of khatianRecords) {
    const grp = ensureGroup({
      districtName: rec.districtName,
      upazilaName: rec.upazilaName,
      unionName: rec.unionName,
      mouzaNameEn: rec.mouzaNameEn,
      mouzaNameBn: rec.mouzaNameBn,
      mouzaJlNo: rec.mouzaJlNo,
    });
    if (!grp.recordIds.has(rec.recordId)) {
      grp.recordIds.add(rec.recordId);
      // Ensure inline father names are surfaced cleanly if needed
      const split = splitOwnerAndFatherName(rec.ownerName, rec.fatherName);
      grp.records.push({
        ...rec,
        ownerName: split.ownerName,
        ...(split.fatherName ? { fatherName: split.fatherName } : {}),
      });
      grp.khatianRecordCount = grp.records.length;
      if (rec.surveyType) {
        grp.surveySet.add(rec.surveyType);
      }
    }
  }

  return Array.from(groups.values())
    .map(({ surveySet, recordIds: _ids, ...rest }) => ({
      ...rest,
      surveys: Array.from(surveySet),
    }))
    .sort((a, b) => {
      if (b.khatianRecordCount !== a.khatianRecordCount) {
        return b.khatianRecordCount - a.khatianRecordCount;
      }
      if (b.downloadedFileCount !== a.downloadedFileCount) {
        return b.downloadedFileCount - a.downloadedFileCount;
      }
      return a.geographicalName.localeCompare(b.geographicalName);
    });
}

export function extractReadableTextFromBuffer(
  buffer: ArrayBuffer,
  _fileName?: string
): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength === 0) return '';

  // Check if binary PDF header
  const isPdf =
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d;

  if (!isPdf) {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }

  // Extract UTF-8 / Latin-1 readable parenthesized strings and text blocks from uncompressed PDF streams
  const latin = new TextDecoder('latin1').decode(bytes);
  const literalChunks: string[] = [];
  const tjRegex = /\(([^()\\]{2,240}|(?:\\.|[^()\\]){2,240})\)\s*(?:Tj|'|")/g;
  let match: RegExpExecArray | null;
  while ((match = tjRegex.exec(latin)) !== null) {
    const cleaned = match[1]
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, ' ')
      .replace(/\\([()\\])/g, '$1')
      .trim();
    if (cleaned) literalChunks.push(cleaned);
  }

  if (literalChunks.length > 0) {
    return literalChunks.join('\n');
  }

  // Fallback UTF-8 decode on text-oriented bytes
  const utfText = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  const printableLines = utfText
    .split(/\r?\n/)
    .map((line) => line.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').trim())
    .filter((line) => line.length >= 4 && /[a-zA-Z\u0980-\u09FF]/.test(line));

  return printableLines.join('\n');
}

export async function syncStoredDownloadBlobsToRecords(
  tasks: QueueTask[]
): Promise<{
  scannedBlobs: number;
  newlyIndexedRecords: KhatianRecord[];
}> {
  const blobs = await getAllVerifiedPdfBlobs();
  const taskMap = new Map<string, QueueTask>();
  for (const t of tasks) {
    taskMap.set(t.id, t);
  }

  const allExtracted: KhatianRecord[] = [];

  for (const blob of blobs) {
    if (!blob.buffer || blob.buffer.byteLength === 0) continue;
    const task = taskMap.get(blob.taskId);
    if (!task) continue;

    const text = extractReadableTextFromBuffer(blob.buffer, blob.fileName);
    if (!text) continue;

    const ctx = {
      districtName: task.districtNameEn || task.districtNameBn,
      upazilaName: task.upazilaNameEn || task.upazilaNameBn,
      unionName: task.unionNameEn || task.unionNameBn,
      mouzaNameEn: task.mouzaNameEn,
      mouzaNameBn: task.mouzaNameBn,
      mouzaJlNo: task.mouzaJlNo,
      surveyType: task.surveyType,
      sourceUrl: blob.finalUrl || task.finalUrl || task.targetUrl,
    };

    const structured = extractStructuredRecordsFromText(text, ctx);
    if (structured.length > 0) {
      allExtracted.push(...structured);
      continue;
    }

    // Try delimited/line-based record parsing if HTML/JSON didn't match
    const lineRecords = parseLandRecordsForAreaText(text, ctx);
    if (lineRecords.length > 0) {
      allExtracted.push(...lineRecords);
    }
  }

  if (allExtracted.length > 0) {
    await saveExtractedKhatianRecords(allExtracted);
  }

  return {
    scannedBlobs: blobs.length,
    newlyIndexedRecords: allExtracted,
  };
}

function splitCsvRow(line: string, delimiter = ','): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function parseLandRecordsForAreaText(
  rawText: string,
  area: {
    districtName: string;
    upazilaName: string;
    unionName: string;
    mouzaNameEn: string;
    mouzaNameBn: string;
    mouzaJlNo: string;
    surveyType: SurveyType;
    sourceUrl: string;
  }
): KhatianRecord[] {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  // 1. Try JSON or HTML table parser first
  const structured = extractStructuredRecordsFromText(trimmed, area);
  if (structured.length > 0) return structured;

  // 2. Parse CSV / TSV / Pipe-delimited lines:
  // Header or rows: Khatian, Owner, Father, Dag, Acres
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const records: KhatianRecord[] = [];
  const nowIso = new Date().toISOString();

  let headerIndices: {
    khatian: number;
    owner: number;
    father: number;
    dag: number;
    land: number;
  } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const delimiter = line.includes('\t')
      ? '\t'
      : line.includes('|')
      ? '|'
      : ',';
    if (!line.includes(delimiter)) continue;

    const cols = splitCsvRow(line, delimiter);
    if (cols.length < 2) continue;

    if (i === 0) {
      const lower = cols.map((c) => c.toLowerCase());
      const hasHeaderWords = lower.some((c) =>
        /khatian|খতিয়ান|owner|মালিক|father|পিতা|dag|দাগ/.test(c)
      );
      if (hasHeaderWords) {
        headerIndices = {
          khatian: lower.findIndex((c) => /khatian|খতিয়ান/.test(c)),
          owner: lower.findIndex((c) => /owner|malik|মালিক|name|নাম/.test(c)),
          father: lower.findIndex((c) => /father|pita|পিতা|husband|স্বামী/.test(c)),
          dag: lower.findIndex((c) => /dag|দাগ/.test(c)),
          land: lower.findIndex((c) => /land|acre|জমি|পরিমাণ/.test(c)),
        };
        continue;
      }
    }

    const khatianIdx = headerIndices && headerIndices.khatian >= 0 ? headerIndices.khatian : 0;
    const ownerIdx = headerIndices && headerIndices.owner >= 0 ? headerIndices.owner : 1;
    const fatherIdx = headerIndices && headerIndices.father >= 0 ? headerIndices.father : 2;
    const dagIdx = headerIndices && headerIndices.dag >= 0 ? headerIndices.dag : 3;
    const landIdx = headerIndices && headerIndices.land >= 0 ? headerIndices.land : 4;

    const khatianNo = (cols[khatianIdx] || '').trim();
    const rawOwner = (cols[ownerIdx] || '').trim();
    const rawFather = fatherIdx < cols.length ? (cols[fatherIdx] || '').trim() : '';
    const dagNo = dagIdx < cols.length ? (cols[dagIdx] || '').trim() : '';
    const totalLand = landIdx < cols.length ? (cols[landIdx] || '').trim() : '';

    const { ownerName, fatherName } = splitOwnerAndFatherName(rawOwner, rawFather);
    if (!rawOwner || ownerName === 'N/A') continue;

    records.push({
      recordId: `${area.mouzaJlNo || 'local'}_${area.surveyType}_${khatianNo || i}_${i}`,
      districtName: area.districtName,
      upazilaName: area.upazilaName,
      unionName: area.unionName,
      mouzaNameEn: area.mouzaNameEn,
      mouzaNameBn: area.mouzaNameBn,
      mouzaJlNo: area.mouzaJlNo,
      surveyType: area.surveyType,
      khatianNo: khatianNo || String(i + 1),
      ownerName,
      ...(fatherName ? { fatherName } : {}),
      dagNo: dagNo || 'N/A',
      totalLandAcres: totalLand || 'N/A',
      sourceUrl: area.sourceUrl,
      extractedAt: nowIso,
    });
  }

  return records;
}

export function parseInheritanceCertificateInput(
  rawText: string,
  meta: {
    certificateTitle?: string;
    fileName?: string;
    fileType?: InheritanceCertificate['fileType'];
    deceasedName?: string;
    deceasedFatherName?: string;
    issuingAuthority?: string;
  } = {}
): InheritanceCertificate | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  const certId = `cert_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const nowIso = new Date().toISOString();
  const baseTitle =
    meta.certificateTitle?.trim() ||
    meta.fileName?.replace(/\.[^.]+$/, '') ||
    `Inheritance Certificate (${new Date().toLocaleDateString()})`;

  let detectedDeceased = (meta.deceasedName || '').trim();
  let detectedDeceasedFather = (meta.deceasedFatherName || '').trim();
  let detectedAuthority = (meta.issuingAuthority || '').trim();
  const heirs: InheritanceHeirRecord[] = [];

  const pushHeir = (candidate: {
    heirName?: string;
    fatherOrHusbandName?: string;
    relation?: string;
    sharePortion?: string;
    nidOrNotes?: string;
  }) => {
    const rawName = (candidate.heirName || '').trim();
    const rawFather = (candidate.fatherOrHusbandName || '').trim();
    const split = splitOwnerAndFatherName(rawName, rawFather);
    const cleanName = split.ownerName === 'N/A' ? '' : split.ownerName;
    const cleanFather = (split.fatherName || '').trim();
    if (!cleanName) return;

    heirs.push({
      heirId: `${certId}_h_${heirs.length + 1}`,
      certificateId: certId,
      heirName: cleanName,
      fatherOrHusbandName: cleanFather,
      relation: (candidate.relation || 'Heir').trim(),
      sharePortion: (candidate.sharePortion || '').trim() || undefined,
      nidOrNotes: (candidate.nidOrNotes || '').trim() || undefined,
    });
  };

  // 1. JSON certificate payload
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed.heirs)
        ? parsed.heirs
        : Array.isArray(parsed.warish)
        ? parsed.warish
        : Array.isArray(parsed.inheritors)
        ? parsed.inheritors
        : [];

      if (!Array.isArray(parsed) && typeof parsed === 'object') {
        detectedDeceased =
          detectedDeceased ||
          String(
            parsed.deceasedName ??
              parsed.deceased_name ??
              parsed.deceased ??
              parsed['মৃত_ব্যক্তি'] ??
              ''
          ).trim();
        detectedDeceasedFather =
          detectedDeceasedFather ||
          String(
            parsed.deceasedFatherName ??
              parsed.deceased_father_name ??
              parsed.deceasedFather ??
              ''
          ).trim();
        detectedAuthority =
          detectedAuthority ||
          String(
            parsed.issuingAuthority ?? parsed.issuing_authority ?? parsed.authority ?? ''
          ).trim();
      }

      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        pushHeir({
          heirName: String(
            item.heirName ??
              item.heir_name ??
              item.name ??
              item.warish_name ??
              item['ওয়ারিশের_নাম'] ??
              item['নাম'] ??
              ''
          ),
          fatherOrHusbandName: String(
            item.fatherOrHusbandName ??
              item.father_or_husband ??
              item.fatherName ??
              item.father_name ??
              item.father ??
              item.pita ??
              item.husband ??
              item['পিতা'] ??
              item['পিতার_নাম'] ??
              ''
          ),
          relation: String(
            item.relation ?? item.relationship ?? item['সম্পর্ক'] ?? 'Heir'
          ),
          sharePortion: String(
            item.sharePortion ?? item.share_portion ?? item.share ?? item['অংশ'] ?? ''
          ),
          nidOrNotes: String(item.nid ?? item.nidOrNotes ?? item.notes ?? ''),
        });
      }

      if (heirs.length > 0) {
        return {
          certificateId: certId,
          certificateTitle:
            String((!Array.isArray(parsed) && parsed.certificateTitle) || '') ||
            baseTitle,
          fileName: meta.fileName || `${baseTitle}.json`,
          fileType: meta.fileType || 'JSON',
          deceasedName: detectedDeceased || 'Not Specified',
          deceasedFatherName: detectedDeceasedFather || undefined,
          issuingAuthority: detectedAuthority || undefined,
          uploadedAt: nowIso,
          heirs,
        };
      }
    } catch {
      // Fall through to HTML/CSV/Text
    }
  }

  // 2. HTML <table> parsing (if uploaded .html certificate)
  if (/<tr[^>]*>/i.test(trimmed)) {
    const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    const cellRegex = /<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi;
    const strip = (s: string) =>
      s
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    const rows: string[][] = [];
    let rm: RegExpExecArray | null;
    while ((rm = rowRegex.exec(trimmed)) !== null) {
      const cells: string[] = [];
      let cm: RegExpExecArray | null;
      cellRegex.lastIndex = 0;
      while ((cm = cellRegex.exec(rm[1])) !== null) {
        cells.push(strip(cm[1]));
      }
      if (cells.length >= 2) rows.push(cells);
    }

    if (rows.length > 0) {
      const firstLower = rows[0].map((c) => c.toLowerCase());
      const hasHeader = firstLower.some((c) =>
        /name|heir|নাম|ওয়ারিশ|ওয়ারিশ|father|পিতা|relation|সম্পর্ক/.test(c)
      );
      const startRow = hasHeader ? 1 : 0;
      const nameIdx = hasHeader
        ? Math.max(0, firstLower.findIndex((c) => /name|heir|নাম|ওয়ারিশ|ওয়ারিশ/.test(c)))
        : 0;
      const fatherIdx = hasHeader
        ? firstLower.findIndex((c) => /father|পিতা|husband|স্বামী/.test(c))
        : 1;
      const relIdx = hasHeader
        ? firstLower.findIndex((c) => /relation|সম্পর্ক/.test(c))
        : 2;
      const shareIdx = hasHeader
        ? firstLower.findIndex((c) => /share|অংশ/.test(c))
        : 3;

      for (let r = startRow; r < rows.length; r++) {
        const cols = rows[r];
        pushHeir({
          heirName: cols[nameIdx] || cols[0],
          fatherOrHusbandName:
            fatherIdx >= 0 ? cols[fatherIdx] : cols.length > 1 ? cols[1] : '',
          relation: relIdx >= 0 ? cols[relIdx] : cols[2] || 'Heir',
          sharePortion: shareIdx >= 0 ? cols[shareIdx] : cols[3] || '',
        });
      }

      if (heirs.length > 0) {
        return {
          certificateId: certId,
          certificateTitle: baseTitle,
          fileName: meta.fileName || `${baseTitle}.html`,
          fileType: meta.fileType || 'HTML',
          deceasedName: detectedDeceased || 'Not Specified',
          deceasedFatherName: detectedDeceasedFather || undefined,
          issuingAuthority: detectedAuthority || undefined,
          uploadedAt: nowIso,
          heirs,
        };
      }
    }
  }

  // 3. Parse lines: supports structured Bengali/English ওয়ারিশ সনদ key-value lines AND CSV/TSV/Pipe rows
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Extract metadata lines like "মৃত ব্যক্তি: ..." / "Deceased: ..."
  for (const line of lines) {
    if (!detectedDeceased) {
      const decMatch = line.match(
        /^(?:deceased(?:\s*person)?|মৃত\s*ব্যক্তি(?:র\s*নাম)?|মৃত|মরহুম)\s*[:ঃ\-–]+\s*(.+)$/i
      );
      if (decMatch) {
        const splitDec = splitOwnerAndFatherName(decMatch[1]);
        detectedDeceased = splitDec.ownerName;
        if (splitDec.fatherName && !detectedDeceasedFather) {
          detectedDeceasedFather = splitDec.fatherName;
        }
        continue;
      }
    }
    if (!detectedAuthority) {
      const authMatch = line.match(
        /^(?:issuing\s*authority|union\s*parishad|municipality|ইউনিয়ন\s*পরিষদ|চেয়ারম্যান|কর্তৃপক্ষ)\s*[:ঃ\-–]+\s*(.+)$/i
      );
      if (authMatch) {
        detectedAuthority = authMatch[1].trim();
      }
    }
  }

  // Check if CSV/TSV/Pipe header applies
  let tableHeader: {
    name: number;
    father: number;
    relation: number;
    share: number;
    deceased: number;
    notes: number;
  } | null = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];

    // Check explicit labeled pattern first: e.g. "1. নাম: করিম উদ্দিন, পিতা: রহিম উদ্দিন, সম্পর্ক: পুত্র, অংশ: 0.25"
    const hasLabeledFather =
      /(?:পিতার?\s*নাম|পিতা|স্বামী|father(?:'s)?\s*name|father|husband|s\/o|d\/o|w\/o)\s*[:ঃ\-–]/i.test(
        line
      );

    if (hasLabeledFather) {
      const cleanedLine = line.replace(/^[\d\u09E6-\u09EF]+[.)]\s*/, '').trim();
      const nameKv = cleanedLine.match(
        /(?:নাম|ওয়ারিশ(?:ের)?\s*নাম|ওয়ারিশ(?:ের)?\s*নাম|heir\s*name|name)\s*[:ঃ\-–]\s*([^,|;\n]+)/i
      );
      const fatherKv = cleanedLine.match(
        /(?:পিতার?\s*নাম|পিতা|স্বামীর?\s*নাম|স্বামী|father(?:'s)?\s*name|father|husband|s\/o|d\/o|w\/o)\s*[:ঃ\-–.]*\s*([^,|;\n]+)/i
      );
      const relKv = cleanedLine.match(
        /(?:সম্পর্ক|relation(?:ship)?)\s*[:ঃ\-–]\s*([^,|;\n]+)/i
      );
      const shareKv = cleanedLine.match(
        /(?:অংশ|হিস্যা|share(?:\s*portion)?)\s*[:ঃ\-–]\s*([^,|;\n]+)/i
      );

      let resolvedName = nameKv ? nameKv[1].trim() : '';
      const resolvedFather = fatherKv ? fatherKv[1].trim() : '';

      if (!resolvedName && fatherKv) {
        // E.g. "১. মোঃ করিম উদ্দিন | পিতা: রহিম উদ্দিন | পুত্র"
        const beforeFather = cleanedLine.slice(0, fatherKv.index).replace(/[|,;\-–]+$/g, '').trim();
        resolvedName = beforeFather;
      }

      if (resolvedName) {
        pushHeir({
          heirName: resolvedName,
          fatherOrHusbandName: resolvedFather,
          relation: relKv ? relKv[1].trim() : 'Heir',
          sharePortion: shareKv ? shareKv[1].trim() : '',
        });
        continue;
      }
    }

    // Delimited row (CSV / TSV / Pipe)
    const delimiter = line.includes('\t')
      ? '\t'
      : line.includes('|')
      ? '|'
      : line.includes(',')
      ? ','
      : '';

    if (!delimiter) continue;
    const cols = splitCsvRow(line, delimiter);
    if (cols.length < 2) continue;

    if (!tableHeader && heirs.length === 0) {
      const lower = cols.map((c) => c.toLowerCase());
      const looksLikeHeader = lower.some((c) =>
        /^(sl|no|name|heir|heir_name|father|father_name|relation|share|deceased|নাম|ওয়ারিশ|ওয়ারিশ|পিতা|সম্পর্ক)/.test(
          c.trim()
        )
      );
      if (looksLikeHeader) {
        let nameCol = lower.findIndex((c) =>
          /heir|ওয়ারিশ|ওয়ারিশ|^name$|নাম/.test(c)
        );
        if (nameCol < 0) nameCol = lower.findIndex((c) => /name/.test(c));
        tableHeader = {
          name: nameCol >= 0 ? nameCol : 0,
          father: lower.findIndex((c) =>
            /father|pita|পিতা|husband|স্বামী/.test(c)
          ),
          relation: lower.findIndex((c) => /relation|সম্পর্ক/.test(c)),
          share: lower.findIndex((c) => /share|অংশ|হিস্যা/.test(c)),
          deceased: lower.findIndex((c) => /deceased|মৃত/.test(c)),
          notes: lower.findIndex((c) => /nid|note|remark/.test(c)),
        };
        continue;
      }
    }

    const nameIdx = tableHeader ? Math.max(0, tableHeader.name) : 0;
    const fatherIdx =
      tableHeader && tableHeader.father >= 0 ? tableHeader.father : 1;
    const relIdx =
      tableHeader && tableHeader.relation >= 0 ? tableHeader.relation : 2;
    const shareIdx =
      tableHeader && tableHeader.share >= 0 ? tableHeader.share : 3;
    const decIdx = tableHeader ? tableHeader.deceased : -1;
    const notesIdx = tableHeader ? tableHeader.notes : -1;

    // Skip pure serial column if tableHeader not provided and col 0 is numeric like "1"
    const offsetShift =
      !tableHeader &&
      /^[\d\u09E6-\u09EF]+[.)]?$/.test(cols[0]) &&
      cols.length >= 3
        ? 1
        : 0;

    const candidateName = cols[nameIdx + offsetShift] || '';
    const candidateFather = cols[fatherIdx + offsetShift] || '';
    if (!candidateName) continue;

    if (!detectedDeceased && decIdx >= 0 && cols[decIdx]) {
      detectedDeceased = cols[decIdx].trim();
    }

    pushHeir({
      heirName: candidateName,
      fatherOrHusbandName: candidateFather,
      relation: cols[relIdx + offsetShift] || 'Heir',
      sharePortion: cols[shareIdx + offsetShift] || '',
      nidOrNotes: notesIdx >= 0 ? cols[notesIdx] || '' : '',
    });
  }

  if (heirs.length === 0) return null;

  return {
    certificateId: certId,
    certificateTitle: baseTitle,
    fileName: meta.fileName || `${baseTitle}.txt`,
    fileType: meta.fileType || 'TEXT',
    deceasedName: detectedDeceased || 'Not Specified',
    deceasedFatherName: detectedDeceasedFather || undefined,
    issuingAuthority: detectedAuthority || undefined,
    uploadedAt: nowIso,
    heirs,
  };
}

function detectGridDelimiter(sampleText: string): string {
  const firstLines = sampleText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 5);
  const candidates = ['\t', '|', ';', ','];
  let bestDelim = ',';
  let bestScore = 0;

  for (const delim of candidates) {
    let totalOutsideQuotes = 0;
    for (const line of firstLines) {
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          inQuotes = !inQuotes;
        } else if (!inQuotes && ch === delim) {
          totalOutsideQuotes++;
        }
      }
    }
    if (totalOutsideQuotes > bestScore) {
      bestScore = totalOutsideQuotes;
      bestDelim = delim;
    }
  }
  return bestDelim;
}

export function parseDelimitedSpreadsheetGrid(rawText: string): string[][] {
  const clean = rawText.replace(/^\uFEFF/, '').trim();
  if (!clean) return [];

  const delimiter = detectGridDelimiter(clean);
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"') {
      if (inQuotes && clean[i + 1] === '"') {
        currentCell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === delimiter) {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if (!inQuotes && (ch === '\n' || ch === '\r')) {
      if (ch === '\r' && clean[i + 1] === '\n') {
        i++;
      }
      currentRow.push(currentCell.trim());
      rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    rows.push(currentRow);
  }

  return rows;
}

interface BulkSheetColumnMap {
  headerRowIndex: number;
  certificateTitle: number;
  deceasedName: number;
  deceasedFatherName: number;
  issuingAuthority: number;
  heirName: number;
  fatherOrHusbandName: number;
  relation: number;
  sharePortion: number;
  nidOrNotes: number;
}

function classifyBulkHeaderCell(rawHeader: string): keyof Omit<BulkSheetColumnMap, 'headerRowIndex'> | 'serial' | null {
  const norm = rawHeader
    .toLowerCase()
    .replace(/[_/\-|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!norm) return null;

  if (/^(?:sl|no|serial|sl no|ক্রমিক|ক্রমিক নং|নং)\.?$/.test(norm)) {
    return 'serial';
  }
  if (
    /\bdeceased\s*(?:father|pita)\b|\bfather\s*of\s*deceased\b|মৃতের\s*পিতা|মৃত\s*ব্যক্তির\s*পিতা/.test(
      norm
    )
  ) {
    return 'deceasedFatherName';
  }
  if (
    /\bdeceased(?:\s*(?:name|person))?\b|\bestate\s*(?:of|name)\b|\bmrito\b|মৃত\s*ব্যক্তি|মৃতের\s*নাম|^মরহুম$|^মৃত$/.test(
      norm
    )
  ) {
    return 'deceasedName';
  }
  if (
    /\bfather(?:\s*or\s*husband)?(?:\s*name)?\b|\bhusband(?:\s*name)?\b|\bguardian\b|\bpita\b|\bswami\b|পিতা|পিতার\s*নাম|স্বামী|স্বামীর\s*নাম/.test(
      norm
    ) ||
    /\b[sdw]\s*\/\s*o\b/i.test(rawHeader)
  ) {
    return 'fatherOrHusbandName';
  }
  if (
    /\bcertificate(?:\s*(?:no|id|ref|title|number))?\b|\bcert\s*(?:no|id|ref|title)\b|\bwarish\s*(?:no|id|sonod|sanad|ref|number)\b|^(?:sonod|sanad)(?:\s*(?:no|id|ref|number))?$|\bfamily\s*(?:id|no|ref|code|group)\b|সনদ|ওয়ারিশ\s*নং|ওয়ারিশ\s*নং|পরিবার/.test(
      norm
    )
  ) {
    return 'certificateTitle';
  }
  if (
    /\bissuing\s*authority\b|\bauthority\b|\bunion\b|\bmouza\b|\bvillage\b|\bward\b|\bupazila\b|\bdistrict\b|\barea\b|\bgram\b|ইউনিয়ন|ইউনিয়ন|মৌজা|গ্রাম|ওয়ার্ড|ওয়ার্ড|কর্তৃপক্ষ|এলাকা/.test(
      norm
    )
  ) {
    return 'issuingAuthority';
  }
  if (/\brelation(?:ship)?\b|সম্পর্ক/.test(norm)) {
    return 'relation';
  }
  if (/\bshare(?:\s*portion)?\b|\bportion\b|\bhisya\b|\bpercent(?:age)?\b|অংশ|হিস্যা/.test(norm)) {
    return 'sharePortion';
  }
  if (
    /\bnid\b|\bnational\s*id\b|\bnotes?\b|\bremarks?\b|\bcomments?\b|\bmobile\b|\bphone\b|এনআইডি|মন্তব্য/.test(
      norm
    )
  ) {
    return 'nidOrNotes';
  }
  if (
    /\bheir(?:\s*name)?\b|^warish(?:\s*name)?$|\binheritor(?:\s*name)?\b|\bmember(?:\s*name)?\b|\bperson(?:\s*name)?\b|^name$|ওয়ারিশ(?:ের)?\s*নাম|ওয়ারিশ(?:ের)?\s*নাম|^নাম$/.test(
      norm
    )
  ) {
    return 'heirName';
  }
  return null;
}

function detectBulkSheetColumns(rows: string[][]): BulkSheetColumnMap | null {
  const scanLimit = Math.min(rows.length, 10);
  let bestMap: BulkSheetColumnMap | null = null;
  let bestScore = 0;

  for (let r = 0; r < scanLimit; r++) {
    const row = rows[r];
    if (!row || row.length < 2) continue;

    const map: BulkSheetColumnMap = {
      headerRowIndex: r,
      certificateTitle: -1,
      deceasedName: -1,
      deceasedFatherName: -1,
      issuingAuthority: -1,
      heirName: -1,
      fatherOrHusbandName: -1,
      relation: -1,
      sharePortion: -1,
      nidOrNotes: -1,
    };

    let matchedRoles = 0;
    for (let c = 0; c < row.length; c++) {
      const role = classifyBulkHeaderCell(row[c] || '');
      if (!role || role === 'serial') continue;
      if (map[role] === -1) {
        map[role] = c;
        matchedRoles++;
      }
    }

    const score =
      matchedRoles +
      (map.heirName >= 0 ? 2 : 0) +
      (map.fatherOrHusbandName >= 0 ? 2 : 0);
    if (matchedRoles >= 2 && score > bestScore) {
      bestScore = score;
      bestMap = map;
    }
  }

  return bestMap;
}

function isRepeatedBulkHeaderRow(row: string[], headerRow: string[]): boolean {
  let exactHeaderMatches = 0;
  const maxCols = Math.min(row.length, headerRow.length);
  for (let c = 0; c < maxCols; c++) {
    const a = (row[c] || '').trim().toLowerCase();
    const b = (headerRow[c] || '').trim().toLowerCase();
    if (a && b && a === b) {
      exactHeaderMatches++;
    }
  }
  return exactHeaderMatches >= 2;
}

function normalizeGridToStrings(grid: unknown[][]): string[][] {
  return grid.map((row) =>
    Array.isArray(row)
      ? row.map((cell) => (cell === undefined || cell === null ? '' : String(cell).trim()))
      : []
  );
}

function parseBulkGridCollection(
  sheets: Array<{ sheetName: string; rows: string[][] }>,
  meta: {
    fileName: string;
    fileType: InheritanceCertificate['fileType'];
    certificateTitle?: string;
    deceasedName?: string;
    deceasedFatherName?: string;
    issuingAuthority?: string;
    carryForwardFamilyCells?: boolean;
  }
): BulkInheritanceImportResult {
  const carryForward = meta.carryForwardFamilyCells ?? true;
  const baseFileName = meta.fileName.replace(/\.[^.]+$/, '').trim() || 'Bulk Import';
  const nowIso = new Date().toISOString();
  const batchSeed = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  const groupedCerts = new Map<string, InheritanceCertificate>();
  const warnings: BulkInheritanceImportWarning[] = [];
  let totalRowsScanned = 0;
  let importedHeirCount = 0;
  let skippedRowCount = 0;
  let missingFatherWarningCount = 0;
  let certSeq = 0;

  for (const sheet of sheets) {
    const rows = sheet.rows;
    if (rows.length === 0) continue;

    const detectedMap = detectBulkSheetColumns(rows);
    const startRowIdx = detectedMap ? detectedMap.headerRowIndex + 1 : 0;

    let carryCertTitle = '';
    let carryDeceasedName = '';
    let carryDeceasedFather = '';
    let carryAuthority = '';

    for (let r = startRowIdx; r < rows.length; r++) {
      const cols = rows[r];
      const hasAnyValue = cols.some((c) => c.trim().length > 0);
      if (!hasAnyValue) {
        // Blank separator row resets family carry-forward context
        carryCertTitle = '';
        carryDeceasedName = '';
        carryDeceasedFather = '';
        carryAuthority = '';
        continue;
      }

      if (
        detectedMap &&
        isRepeatedBulkHeaderRow(cols, rows[detectedMap.headerRowIndex])
      ) {
        carryCertTitle = '';
        carryDeceasedName = '';
        carryDeceasedFather = '';
        carryAuthority = '';
        continue;
      }

      totalRowsScanned++;

      let rawCertTitle = '';
      let rawDeceased = '';
      let rawDeceasedFather = '';
      let rawAuthority = '';
      let rawHeirName = '';
      let rawFatherName = '';
      let rawRelation = '';
      let rawShare = '';
      let rawNotes = '';

      if (detectedMap) {
        rawCertTitle =
          detectedMap.certificateTitle >= 0
            ? (cols[detectedMap.certificateTitle] || '').trim()
            : '';
        rawDeceased =
          detectedMap.deceasedName >= 0
            ? (cols[detectedMap.deceasedName] || '').trim()
            : '';
        rawDeceasedFather =
          detectedMap.deceasedFatherName >= 0
            ? (cols[detectedMap.deceasedFatherName] || '').trim()
            : '';
        rawAuthority =
          detectedMap.issuingAuthority >= 0
            ? (cols[detectedMap.issuingAuthority] || '').trim()
            : '';
        rawHeirName =
          detectedMap.heirName >= 0
            ? (cols[detectedMap.heirName] || '').trim()
            : '';
        rawFatherName =
          detectedMap.fatherOrHusbandName >= 0
            ? (cols[detectedMap.fatherOrHusbandName] || '').trim()
            : '';
        rawRelation =
          detectedMap.relation >= 0
            ? (cols[detectedMap.relation] || '').trim()
            : '';
        rawShare =
          detectedMap.sharePortion >= 0
            ? (cols[detectedMap.sharePortion] || '').trim()
            : '';
        rawNotes =
          detectedMap.nidOrNotes >= 0
            ? (cols[detectedMap.nidOrNotes] || '').trim()
            : '';
      } else {
        // Headerless positional fallback: [SL?], Heir, Father, Relation, Share, Notes
        const offsetShift =
          /^[\d\u09E6-\u09EF]+[.)]?$/.test(cols[0] || '') && cols.length >= 3
            ? 1
            : 0;
        rawHeirName = (cols[offsetShift] || '').trim();
        rawFatherName = (cols[offsetShift + 1] || '').trim();
        rawRelation = (cols[offsetShift + 2] || '').trim();
        rawShare = (cols[offsetShift + 3] || '').trim();
        rawNotes = (cols[offsetShift + 4] || '').trim();
      }

      // Skip spreadsheet totals/summary footer rows
      if (/^(?:total|sub\s*total|grand\s*total|মোট|সর্বমোট)$/i.test(rawHeirName)) {
        skippedRowCount++;
        continue;
      }

      // Apply smart carry-forward for grouped family-tree sheets
      if (carryForward) {
        const deceasedChanged =
          Boolean(rawDeceased) &&
          rawDeceased.toLowerCase() !== carryDeceasedName.toLowerCase();
        const certChanged =
          Boolean(rawCertTitle) &&
          rawCertTitle.toLowerCase() !== carryCertTitle.toLowerCase();

        if (certChanged) {
          carryCertTitle = rawCertTitle;
          if (!rawDeceased) carryDeceasedName = '';
          if (!rawDeceasedFather) carryDeceasedFather = '';
        }
        if (deceasedChanged) {
          carryDeceasedName = rawDeceased;
          if (!rawCertTitle) carryCertTitle = '';
          if (!rawDeceasedFather) carryDeceasedFather = '';
        }
        if (rawDeceasedFather) carryDeceasedFather = rawDeceasedFather;
        if (rawAuthority) carryAuthority = rawAuthority;

        if (!rawCertTitle && carryCertTitle) rawCertTitle = carryCertTitle;
        if (!rawDeceased && carryDeceasedName) rawDeceased = carryDeceasedName;
        if (!rawDeceasedFather && carryDeceasedFather) {
          rawDeceasedFather = carryDeceasedFather;
        }
        if (!rawAuthority && carryAuthority) rawAuthority = carryAuthority;
      }

      const split = splitOwnerAndFatherName(rawHeirName, rawFatherName);
      const cleanHeirName = split.ownerName === 'N/A' ? '' : split.ownerName;
      const cleanFatherName = (split.fatherName || '').trim();

      if (!cleanHeirName) {
        skippedRowCount++;
        continue;
      }

      if (!cleanFatherName) {
        missingFatherWarningCount++;
        if (warnings.length < 50) {
          warnings.push({
            sheetName: sheet.sheetName,
            rowNumber: r + 1,
            heirName: cleanHeirName,
            reason: 'Missing Father/Husband Name (flagged for Unresolved review)',
          });
        }
      }

      const effectiveDeceased =
        rawDeceased || (meta.deceasedName || '').trim() || 'Not Specified';
      const effectiveDeceasedFather =
        rawDeceasedFather || (meta.deceasedFatherName || '').trim() || undefined;
      const effectiveAuthority =
        rawAuthority ||
        (meta.issuingAuthority || '').trim() ||
        (sheets.length > 1 ? sheet.sheetName : undefined);

      const defaultTitle =
        rawCertTitle ||
        (rawDeceased
          ? meta.certificateTitle?.trim()
            ? `${meta.certificateTitle.trim()} — ${rawDeceased}`
            : `Warish — ${rawDeceased}`
          : meta.certificateTitle?.trim() ||
            (sheets.length > 1
              ? `${baseFileName} (${sheet.sheetName})`
              : baseFileName));

      const groupKey = [
        (effectiveAuthority || '').toLowerCase(),
        defaultTitle.toLowerCase(),
        effectiveDeceased.toLowerCase(),
        (effectiveDeceasedFather || '').toLowerCase(),
      ].join('::');

      let cert = groupedCerts.get(groupKey);
      if (!cert) {
        certSeq++;
        cert = {
          certificateId: `cert_bulk_${batchSeed}_${certSeq}`,
          certificateTitle: defaultTitle,
          fileName:
            sheets.length > 1 ? `${meta.fileName} [${sheet.sheetName}]` : meta.fileName,
          fileType: meta.fileType,
          deceasedName: effectiveDeceased,
          ...(effectiveDeceasedFather
            ? { deceasedFatherName: effectiveDeceasedFather }
            : {}),
          ...(effectiveAuthority
            ? { issuingAuthority: effectiveAuthority }
            : {}),
          uploadedAt: nowIso,
          heirs: [],
        };
        groupedCerts.set(groupKey, cert);
      }

      cert.heirs.push({
        heirId: `${cert.certificateId}_h_${cert.heirs.length + 1}`,
        certificateId: cert.certificateId,
        heirName: cleanHeirName,
        fatherOrHusbandName: cleanFatherName,
        relation: rawRelation || 'Heir',
        sharePortion: rawShare || undefined,
        nidOrNotes: rawNotes || undefined,
      });
      importedHeirCount++;
    }
  }

  return {
    certificates: Array.from(groupedCerts.values()),
    sheetCount: sheets.length,
    totalRowsScanned,
    importedHeirCount,
    skippedRowCount,
    missingFatherWarningCount,
    warnings,
  };
}

export function parseBulkInheritanceFromText(
  rawText: string,
  meta: {
    fileName?: string;
    certificateTitle?: string;
    deceasedName?: string;
    deceasedFatherName?: string;
    issuingAuthority?: string;
    carryForwardFamilyCells?: boolean;
  } = {}
): BulkInheritanceImportResult {
  const rows = parseDelimitedSpreadsheetGrid(rawText);
  return parseBulkGridCollection(
    [{ sheetName: 'CSV', rows }],
    {
      fileName: meta.fileName || 'bulk_inheritance.csv',
      fileType: 'CSV',
      certificateTitle: meta.certificateTitle,
      deceasedName: meta.deceasedName,
      deceasedFatherName: meta.deceasedFatherName,
      issuingAuthority: meta.issuingAuthority,
      carryForwardFamilyCells: meta.carryForwardFamilyCells,
    }
  );
}

export function parseInheritanceWorkbookBuffer(
  buffer: ArrayBuffer,
  meta: {
    fileName: string;
    certificateTitle?: string;
    deceasedName?: string;
    deceasedFatherName?: string;
    issuingAuthority?: string;
    carryForwardFamilyCells?: boolean;
  }
): BulkInheritanceImportResult {
  const lower = meta.fileName.toLowerCase();
  const isCsvOrTsv =
    lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt');

  if (isCsvOrTsv) {
    const decoded = new TextDecoder('utf-8', { fatal: false }).decode(
      new Uint8Array(buffer)
    );
    return parseBulkInheritanceFromText(decoded, meta);
  }

  const bytes = new Uint8Array(buffer);
  // Check if a ".xls" file is actually UTF-8 HTML table exported from a local portal
  const headSample = new TextDecoder('utf-8', { fatal: false })
    .decode(bytes.slice(0, 512))
    .trim()
    .toLowerCase();
  const workbook =
    headSample.startsWith('<html') ||
    headSample.startsWith('<!doctype') ||
    headSample.startsWith('<table')
      ? XLSX.read(new TextDecoder('utf-8', { fatal: false }).decode(bytes), {
          type: 'string',
        })
      : XLSX.read(bytes, { type: 'array' });

  const sheets: Array<{ sheetName: string; rows: string[][] }> = [];
  for (const sheetName of workbook.SheetNames) {
    const ws = workbook.Sheets[sheetName];
    if (!ws) continue;
    const rawGrid = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      raw: false,
      defval: '',
    });
    const normalized = normalizeGridToStrings(rawGrid);
    if (normalized.some((row) => row.some((cell) => cell.length > 0))) {
      sheets.push({ sheetName, rows: normalized });
    }
  }

  return parseBulkGridCollection(sheets, {
    fileName: meta.fileName,
    fileType: 'EXCEL',
    certificateTitle: meta.certificateTitle,
    deceasedName: meta.deceasedName,
    deceasedFatherName: meta.deceasedFatherName,
    issuingAuthority: meta.issuingAuthority,
    carryForwardFamilyCells: meta.carryForwardFamilyCells,
  });
}

const BULK_TEMPLATE_ROWS: string[][] = [
  [
    'Certificate_No',
    'Village_or_Union',
    'Deceased_Name',
    'Deceased_Father',
    'Heir_Name',
    'Father_or_Husband_Name',
    'Relation',
    'Share_Portion',
    'Notes',
  ],
  [
    'Warish-2026-101',
    'Goalai / Kaitala South UP',
    'মৃত রহিম উদ্দিন',
    'হাজী জব্বার আলী',
    'মোঃ করিম উদ্দিন',
    'মৃত রহিম উদ্দিন',
    'পুত্র / Son',
    '0.500',
    'Ward 03',
  ],
  [
    'Warish-2026-101',
    'Goalai / Kaitala South UP',
    'মৃত রহিম উদ্দিন',
    'হাজী জব্বার আলী',
    'সালমা বেগম',
    'মৃত রহিম উদ্দিন',
    'কন্যা / Daughter',
    '0.250',
    'Ward 03',
  ],
  [
    'Warish-2026-102',
    'Bangora / Muradnagar',
    'Late Sadek Ali',
    'Haji Mofiz Mia',
    'Rafiqul Islam',
    'Late Sadek Ali',
    'Son',
    '0.500',
    'Ward 01',
  ],
  [
    'Warish-2026-102',
    'Bangora / Muradnagar',
    'Late Sadek Ali',
    'Haji Mofiz Mia',
    'Nasrin Akter',
    'Late Sadek Ali',
    'Daughter',
    '0.250',
    'Ward 01',
  ],
];

export function generateBulkInheritanceTemplateCsv(): string {
  const esc = (v: string) =>
    v.includes(',') || v.includes('"') || v.includes('\n')
      ? `"${v.replace(/"/g, '""')}"`
      : v;
  const csvBody = BULK_TEMPLATE_ROWS.map((row) => row.map(esc).join(',')).join('\n');
  return `\uFEFF${csvBody}`;
}

export function generateBulkInheritanceTemplateWorkbookBlob(): Blob {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(BULK_TEMPLATE_ROWS);
  ws['!cols'] = [
    { wch: 18 },
    { wch: 24 },
    { wch: 22 },
    { wch: 20 },
    { wch: 22 },
    { wch: 22 },
    { wch: 18 },
    { wch: 14 },
    { wch: 16 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Village_Inheritance');
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
  return new Blob([out], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

export function matchInheritanceWithInventory(
  certificates: InheritanceCertificate[],
  inventoryGroups: GeoRecordInventoryGroup[],
  selectedGroupKeys?: string[],
  options?: AutoMatchOptions
): InheritanceMatchResult[] {
  const scopeGroups =
    selectedGroupKeys && selectedGroupKeys.length > 0
      ? inventoryGroups.filter((g) => selectedGroupKeys.includes(g.groupKey))
      : inventoryGroups;

  const matches: InheritanceMatchResult[] = [];
  const dedupe = new Set<string>();

  const isAutoMatchActive = options?.enableAutoMatch ?? false;
  const autoMatchThreshold = options?.similarityThreshold ?? 90;

  for (const group of scopeGroups) {
    for (const record of group.records) {
      const recSplit = splitOwnerAndFatherName(
        record.ownerName,
        record.fatherName
      );
      const resolvedOwner = recSplit.ownerName;
      const resolvedFather = recSplit.fatherName || '';

      if (!resolvedOwner || !resolvedFather) {
        // Strict: matching requires both name & father's name
        continue;
      }

      for (const cert of certificates) {
        // 1. Match each Heir + Heir's Father/Husband Name
        for (const heir of cert.heirs) {
          const evalRes = evaluatePersonAndFatherMatch({
            candidateName: heir.heirName,
            candidateFather: heir.fatherOrHusbandName,
            recordName: resolvedOwner,
            recordFather: resolvedFather,
            confirmedThreshold: isAutoMatchActive ? autoMatchThreshold : undefined,
          });

          if (!evalRes.matched) continue;

          const dedupeKey = `${record.recordId}::${cert.certificateId}::HEIR::${heir.heirId}`;
          if (dedupe.has(dedupeKey)) continue;
          dedupe.add(dedupeKey);

          const matchType: InheritanceMatchType = evalRes.isExact
            ? 'EXACT_NAME_AND_FATHER'
            : 'FUZZY_NAME_AND_FATHER';
          const diffReport = computeMatchDiscrepancyReport({
            recordOwnerName: resolvedOwner,
            recordFatherName: resolvedFather,
            matchedPersonName: heir.heirName,
            matchedFatherName: heir.fatherOrHusbandName,
          });

          const isAutoMatchConfirmed =
            isAutoMatchActive &&
            (evalRes.score > autoMatchThreshold || evalRes.score >= autoMatchThreshold);

          const matchCategory: MatchCategory =
            isAutoMatchConfirmed ||
            (evalRes.category === 'CONFIRMED' &&
              diffReport.overallSeverity !== 'REVIEW')
              ? 'CONFIRMED'
              : 'PARTIAL';
          const matchCategoryReason =
            matchCategory === 'CONFIRMED'
              ? isAutoMatchConfirmed
                ? `Auto-Matched heuristic (>90% similarity: ${evalRes.score}%)`
                : 'Confirmed exact/normalized match on both name & father'
              : diffReport.overallSeverity === 'REVIEW'
              ? diffReport.summaryLabel
              : `Fuzzy Levenshtein match (edit dist ${evalRes.levenshteinDistance})`;

          matches.push({
            matchId: `m_${dedupeKey}`,
            geographicalName: group.geographicalName,
            districtName: group.districtName,
            upazilaName: group.upazilaName,
            unionName: group.unionName,
            mouzaNameEn: group.mouzaNameEn,
            mouzaNameBn: group.mouzaNameBn,
            mouzaJlNo: group.mouzaJlNo,
            surveyType: record.surveyType,
            khatianNo: record.khatianNo,
            dagNo: record.dagNo,
            totalLandAcres: record.totalLandAcres,
            recordId: record.recordId,
            recordOwnerName: resolvedOwner,
            recordFatherName: resolvedFather,
            certificateId: cert.certificateId,
            certificateTitle: cert.certificateTitle,
            deceasedName: cert.deceasedName,
            matchedRole: 'HEIR',
            matchedPersonName: heir.heirName,
            matchedFatherName: heir.fatherOrHusbandName,
            relation: heir.relation || 'Heir',
            sharePortion: heir.sharePortion || '—',
            matchScore: evalRes.score,
            matchType,
            matchCategory,
            matchCategoryReason,
            nameSimilarityPct: evalRes.nameSimilarityPct,
            fatherSimilarityPct: evalRes.fatherSimilarityPct,
            levenshteinEditDistance: evalRes.levenshteinDistance,
            diffReport,
            sourceUrl: record.sourceUrl,
          });
        }

        // 2. Also check Deceased + Deceased Father Name (ancestral land held in deceased's name)
        if (cert.deceasedName && cert.deceasedFatherName) {
          const decEval = evaluatePersonAndFatherMatch({
            candidateName: cert.deceasedName,
            candidateFather: cert.deceasedFatherName,
            recordName: resolvedOwner,
            recordFather: resolvedFather,
            confirmedThreshold: isAutoMatchActive ? autoMatchThreshold : undefined,
          });

          if (decEval.matched) {
            const dedupeKey = `${record.recordId}::${cert.certificateId}::DECEASED`;
            if (!dedupe.has(dedupeKey)) {
              dedupe.add(dedupeKey);
              const diffReport = computeMatchDiscrepancyReport({
                recordOwnerName: resolvedOwner,
                recordFatherName: resolvedFather,
                matchedPersonName: cert.deceasedName,
                matchedFatherName: cert.deceasedFatherName,
              });
              const isAutoMatchConfirmed =
                isAutoMatchActive &&
                (decEval.score > autoMatchThreshold || decEval.score >= autoMatchThreshold);

              const matchCategory: MatchCategory =
                isAutoMatchConfirmed ||
                (decEval.category === 'CONFIRMED' &&
                  diffReport.overallSeverity !== 'REVIEW')
                  ? 'CONFIRMED'
                  : 'PARTIAL';
              const matchCategoryReason =
                matchCategory === 'CONFIRMED'
                  ? isAutoMatchConfirmed
                    ? `Auto-Matched ancestral estate (>90% similarity: ${decEval.score}%)`
                    : 'Confirmed ancestral estate match (deceased & father)'
                  : diffReport.overallSeverity === 'REVIEW'
                  ? diffReport.summaryLabel
                  : `Fuzzy Levenshtein estate match (edit dist ${decEval.levenshteinDistance})`;
              matches.push({
                matchId: `m_${dedupeKey}`,
                geographicalName: group.geographicalName,
                districtName: group.districtName,
                upazilaName: group.upazilaName,
                unionName: group.unionName,
                mouzaNameEn: group.mouzaNameEn,
                mouzaNameBn: group.mouzaNameBn,
                mouzaJlNo: group.mouzaJlNo,
                surveyType: record.surveyType,
                khatianNo: record.khatianNo,
                dagNo: record.dagNo,
                totalLandAcres: record.totalLandAcres,
                recordId: record.recordId,
                recordOwnerName: resolvedOwner,
                recordFatherName: resolvedFather,
                certificateId: cert.certificateId,
                certificateTitle: cert.certificateTitle,
                deceasedName: cert.deceasedName,
                matchedRole: 'DECEASED',
                matchedPersonName: cert.deceasedName,
                matchedFatherName: cert.deceasedFatherName,
                relation: 'Deceased Landowner',
                sharePortion: 'Ancestral Estate',
                matchScore: decEval.score,
                matchType: 'DECEASED_AND_FATHER',
                matchCategory,
                matchCategoryReason,
                nameSimilarityPct: decEval.nameSimilarityPct,
                fatherSimilarityPct: decEval.fatherSimilarityPct,
                levenshteinEditDistance: decEval.levenshteinDistance,
                diffReport,
                sourceUrl: record.sourceUrl,
              });
            }
          }
        }
      }
    }
  }

  return matches.sort((a, b) => {
    if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
    const geoCmp = a.geographicalName.localeCompare(b.geographicalName);
    if (geoCmp !== 0) return geoCmp;
    return a.khatianNo.localeCompare(b.khatianNo, undefined, { numeric: true });
  });
}

function parseNumericAcres(val: string | undefined): number {
  if (!val) return 0;
  const bnToEn = val.replace(/[০-৯]/g, (d) =>
    String('০১২৩৪৫৬৭৮৯'.indexOf(d))
  );
  const num = parseFloat(bnToEn.replace(/[^0-9.]/g, ''));
  return Number.isFinite(num) ? num : 0;
}

export function categorizeInheritanceResults(
  certificates: InheritanceCertificate[],
  inventoryGroups: GeoRecordInventoryGroup[],
  selectedGroupKeys?: string[],
  options?: AutoMatchOptions
): CategorizedInheritanceResults {
  const scopeGroups =
    selectedGroupKeys && selectedGroupKeys.length > 0
      ? inventoryGroups.filter((g) => selectedGroupKeys.includes(g.groupKey))
      : inventoryGroups;

  const baseMatches = matchInheritanceWithInventory(
    certificates,
    scopeGroups,
    selectedGroupKeys,
    options
  );

  const allMatches: InheritanceMatchResult[] = [...baseMatches];
  const matchedPairKeys = new Set<string>(
    baseMatches.map(
      (m) =>
        `${m.recordId}::${m.certificateId}::${m.matchedRole}::${normalizePersonName(
          m.matchedPersonName
        )}`
    )
  );
  const matchedSubjectKeys = new Set<string>();
  const matchedRecordIds = new Set<string>();

  for (const m of baseMatches) {
    matchedRecordIds.add(m.recordId);
    const subjKey = `${m.certificateId}::${m.matchedRole}::${normalizePersonName(
      m.matchedPersonName
    )}::${normalizePersonName(m.matchedFatherName)}`;
    matchedSubjectKeys.add(subjKey);
  }

  const scopedRecordEntries: Array<{
    group: GeoRecordInventoryGroup;
    record: KhatianRecord;
    resolvedOwner: string;
    resolvedFather: string;
  }> = [];

  for (const group of scopeGroups) {
    for (const record of group.records) {
      const split = splitOwnerAndFatherName(record.ownerName, record.fatherName);
      scopedRecordEntries.push({
        group,
        record,
        resolvedOwner: split.ownerName,
        resolvedFather: split.fatherName || '',
      });
    }
  }

  // Detect Partial Matches where one side lacks Father's Name but person name matches strongly (>= 84%)
  for (const entry of scopedRecordEntries) {
    if (!entry.resolvedOwner || entry.resolvedOwner === 'N/A') continue;

    for (const cert of certificates) {
      for (const heir of cert.heirs) {
        const hasMissingFather =
          !normalizePersonName(entry.resolvedFather) ||
          !normalizePersonName(heir.fatherOrHusbandName);
        if (!hasMissingFather) continue;

        const nameSim = computeNameSimilarity(
          heir.heirName,
          entry.resolvedOwner
        );
        if (nameSim < 0.84) continue;

        const pairKey = `${entry.record.recordId}::${cert.certificateId}::HEIR::${normalizePersonName(
          heir.heirName
        )}`;
        if (matchedPairKeys.has(pairKey)) continue;
        matchedPairKeys.add(pairKey);

        const levDist = computeLevenshteinDistance(
          normalizePersonName(heir.heirName),
          normalizePersonName(entry.resolvedOwner)
        );
        const diffReport = computeMatchDiscrepancyReport({
          recordOwnerName: entry.resolvedOwner,
          recordFatherName: entry.resolvedFather || 'N/A',
          matchedPersonName: heir.heirName,
          matchedFatherName: heir.fatherOrHusbandName || 'N/A',
        });

        const score = Number((nameSim * 78).toFixed(1));
        allMatches.push({
          matchId: `m_partial_${entry.record.recordId}_${cert.certificateId}_${heir.heirId}`,
          geographicalName: entry.group.geographicalName,
          districtName: entry.group.districtName,
          upazilaName: entry.group.upazilaName,
          unionName: entry.group.unionName,
          mouzaNameEn: entry.group.mouzaNameEn,
          mouzaNameBn: entry.group.mouzaNameBn,
          mouzaJlNo: entry.group.mouzaJlNo,
          surveyType: entry.record.surveyType,
          khatianNo: entry.record.khatianNo,
          dagNo: entry.record.dagNo,
          totalLandAcres: entry.record.totalLandAcres,
          recordId: entry.record.recordId,
          recordOwnerName: entry.resolvedOwner,
          recordFatherName: entry.resolvedFather || '— (Missing)',
          certificateId: cert.certificateId,
          certificateTitle: cert.certificateTitle,
          deceasedName: cert.deceasedName,
          matchedRole: 'HEIR',
          matchedPersonName: heir.heirName,
          matchedFatherName: heir.fatherOrHusbandName || '— (Missing)',
          relation: heir.relation || 'Heir',
          sharePortion: heir.sharePortion || '—',
          matchScore: score,
          matchType: 'PARTIAL_NAME_ONLY',
          matchCategory: 'PARTIAL',
          matchCategoryReason:
            "Name matched but father's name is missing on one record — verify manually",
          nameSimilarityPct: Number((nameSim * 100).toFixed(1)),
          fatherSimilarityPct: 0,
          levenshteinEditDistance: levDist,
          diffReport,
          sourceUrl: entry.record.sourceUrl,
        });

        matchedRecordIds.add(entry.record.recordId);
        matchedSubjectKeys.add(
          `${cert.certificateId}::HEIR::${normalizePersonName(
            heir.heirName
          )}::${normalizePersonName(heir.fatherOrHusbandName)}`
        );
      }
    }
  }

  allMatches.sort((a, b) => {
    const rank = (c?: MatchCategory) =>
      c === 'CONFIRMED' ? 0 : c === 'PARTIAL' ? 1 : 2;
    const rDiff = rank(a.matchCategory) - rank(b.matchCategory);
    if (rDiff !== 0) return rDiff;
    if (b.matchScore !== a.matchScore) return b.matchScore - a.matchScore;
    return a.geographicalName.localeCompare(b.geographicalName);
  });

  const confirmedMatches = allMatches.filter(
    (m) => m.matchCategory === 'CONFIRMED'
  );
  const partialMatches = allMatches.filter(
    (m) => m.matchCategory !== 'CONFIRMED'
  );

  // Automatically group potential matches by Subject (Heir or Deceased per certificate)
  const groupMap = new Map<string, PotentialMatchGroup>();
  for (const m of allMatches) {
    const groupId = `${m.certificateId}::${m.matchedRole}::${normalizePersonName(
      m.matchedPersonName
    )}::${normalizePersonName(m.matchedFatherName)}`;
    let existing = groupMap.get(groupId);
    if (!existing) {
      existing = {
        groupId,
        category: m.matchCategory || 'PARTIAL',
        subjectName: m.matchedPersonName,
        subjectFatherName: m.matchedFatherName,
        subjectRole: m.matchedRole,
        certificateId: m.certificateId,
        certificateTitle: m.certificateTitle,
        deceasedName: m.deceasedName,
        relation: m.relation,
        sharePortion: m.sharePortion,
        bestScore: m.matchScore,
        minLevenshteinDistance: m.levenshteinEditDistance ?? 0,
        matchedRecordCount: 0,
        totalLandAcresSum: '0.00',
        matches: [],
      };
      groupMap.set(groupId, existing);
    }
    existing.matches.push(m);
    existing.matchedRecordCount = existing.matches.length;
    if (m.matchScore > existing.bestScore) existing.bestScore = m.matchScore;
    if (
      m.levenshteinEditDistance !== undefined &&
      m.levenshteinEditDistance < existing.minLevenshteinDistance
    ) {
      existing.minLevenshteinDistance = m.levenshteinEditDistance;
    }
    if (m.matchCategory === 'CONFIRMED') {
      existing.category = 'CONFIRMED';
    }
    const acreSum = existing.matches.reduce(
      (sum, row) => sum + parseNumericAcres(row.totalLandAcres),
      0
    );
    existing.totalLandAcresSum = acreSum.toFixed(2);
  }

  const groupedPotentialMatches = Array.from(groupMap.values()).sort((a, b) => {
    const rank = (c: MatchCategory) =>
      c === 'CONFIRMED' ? 0 : c === 'PARTIAL' ? 1 : 2;
    const rDiff = rank(a.category) - rank(b.category);
    if (rDiff !== 0) return rDiff;
    return b.bestScore - a.bestScore;
  });

  // Build Unresolved items:
  // 1) Certificate subjects (heirs / deceased) that yielded 0 confirmed or partial matches
  const unresolvedItems: UnresolvedInheritanceItem[] = [];
  let evaluatedHeirs = 0;

  const inspectBestCandidate = (
    subjectName: string,
    subjectFather: string
  ): {
    reason: UnresolvedReason;
    reasonLabel: string;
    bestCandidateName?: string;
    bestCandidateFather?: string;
    bestCandidateKhatian?: string;
    bestScore?: number;
    levenshteinDistance?: number;
    geographicalName?: string;
    sourceUrl?: string;
  } => {
    let bestScore = 0;
    let bestNameSim = 0;
    let bestFatherSim = 0;
    let bestLev = 0;
    let bestEntry: (typeof scopedRecordEntries)[number] | null = null;

    const normSubName = normalizePersonName(subjectName);
    const normSubFather = normalizePersonName(subjectFather);

    for (const entry of scopedRecordEntries) {
      const nameSim = computeNameSimilarity(normSubName, entry.resolvedOwner);
      const fatherSim =
        normSubFather && normalizePersonName(entry.resolvedFather)
          ? computeNameSimilarity(normSubFather, entry.resolvedFather)
          : 0;
      const combined = Number(
        (
          (normSubFather && entry.resolvedFather
            ? nameSim * 0.55 + fatherSim * 0.45
            : nameSim * 0.65) * 100
        ).toFixed(1)
      );

      if (combined > bestScore || (nameSim >= 0.75 && nameSim > bestNameSim)) {
        bestScore = combined;
        bestNameSim = nameSim;
        bestFatherSim = fatherSim;
        bestEntry = entry;
        bestLev =
          computeLevenshteinDistance(
            normSubName,
            normalizePersonName(entry.resolvedOwner)
          ) +
          (normSubFather && entry.resolvedFather
            ? computeLevenshteinDistance(
                normSubFather,
                normalizePersonName(entry.resolvedFather)
              )
            : 0);
      }
    }

    if (!normSubFather) {
      return {
        reason: 'MISSING_FATHER_FIELD',
        reasonLabel: "Father's name missing on certificate — unable to confirm identity",
        ...(bestEntry && bestScore >= 40
          ? {
              bestCandidateName: bestEntry.resolvedOwner,
              bestCandidateFather: bestEntry.resolvedFather || '—',
              bestCandidateKhatian: `${bestEntry.record.surveyType} #${bestEntry.record.khatianNo}`,
              bestScore,
              levenshteinDistance: bestLev,
              geographicalName: bestEntry.group.geographicalName,
              sourceUrl: bestEntry.record.sourceUrl,
            }
          : {}),
      };
    }

    if (bestEntry && bestNameSim >= 0.72 && bestFatherSim < 0.62) {
      return {
        reason: 'FATHER_NAME_CONFLICT',
        reasonLabel: `Father's name conflict ("${bestEntry.resolvedFather || '—'}" vs "${subjectFather}")`,
        bestCandidateName: bestEntry.resolvedOwner,
        bestCandidateFather: bestEntry.resolvedFather || '—',
        bestCandidateKhatian: `${bestEntry.record.surveyType} #${bestEntry.record.khatianNo}`,
        bestScore,
        levenshteinDistance: bestLev,
        geographicalName: bestEntry.group.geographicalName,
        sourceUrl: bestEntry.record.sourceUrl,
      };
    }

    if (bestEntry && bestScore >= 40) {
      return {
        reason: 'LOW_FUZZY_SCORE',
        reasonLabel: `Low Levenshtein similarity (${bestScore}%) — manual check needed`,
        bestCandidateName: bestEntry.resolvedOwner,
        bestCandidateFather: bestEntry.resolvedFather || '—',
        bestCandidateKhatian: `${bestEntry.record.surveyType} #${bestEntry.record.khatianNo}`,
        bestScore,
        levenshteinDistance: bestLev,
        geographicalName: bestEntry.group.geographicalName,
        sourceUrl: bestEntry.record.sourceUrl,
      };
    }

    return {
      reason: 'NO_KHATIAN_CANDIDATE',
      reasonLabel: 'No matching Khatian owner found in scoped geographical library',
    };
  };

  for (const cert of certificates) {
    for (const heir of cert.heirs) {
      evaluatedHeirs++;
      const subjKey = `${cert.certificateId}::HEIR::${normalizePersonName(
        heir.heirName
      )}::${normalizePersonName(heir.fatherOrHusbandName)}`;
      if (matchedSubjectKeys.has(subjKey)) continue;

      const diag = inspectBestCandidate(heir.heirName, heir.fatherOrHusbandName);
      unresolvedItems.push({
        unresolvedId: `unres_heir_${cert.certificateId}_${heir.heirId}`,
        itemSource: 'CERTIFICATE_SUBJECT',
        reason: diag.reason,
        reasonLabel: diag.reasonLabel,
        subjectName: heir.heirName,
        subjectFatherName: heir.fatherOrHusbandName || '—',
        certificateId: cert.certificateId,
        certificateTitle: cert.certificateTitle,
        deceasedName: cert.deceasedName,
        relation: heir.relation || 'Heir',
        geographicalName: diag.geographicalName,
        bestCandidateName: diag.bestCandidateName,
        bestCandidateFather: diag.bestCandidateFather,
        bestCandidateKhatian: diag.bestCandidateKhatian,
        bestScore: diag.bestScore,
        levenshteinDistance: diag.levenshteinDistance,
        sourceUrl: diag.sourceUrl,
      });
    }

    if (cert.deceasedName && cert.deceasedFatherName) {
      const decKey = `${cert.certificateId}::DECEASED::${normalizePersonName(
        cert.deceasedName
      )}::${normalizePersonName(cert.deceasedFatherName)}`;
      if (!matchedSubjectKeys.has(decKey)) {
        const diag = inspectBestCandidate(
          cert.deceasedName,
          cert.deceasedFatherName
        );
        unresolvedItems.push({
          unresolvedId: `unres_dec_${cert.certificateId}`,
          itemSource: 'CERTIFICATE_SUBJECT',
          reason: diag.reason,
          reasonLabel: diag.reasonLabel,
          subjectName: cert.deceasedName,
          subjectFatherName: cert.deceasedFatherName,
          certificateId: cert.certificateId,
          certificateTitle: cert.certificateTitle,
          deceasedName: cert.deceasedName,
          relation: 'Deceased Landowner',
          geographicalName: diag.geographicalName,
          bestCandidateName: diag.bestCandidateName,
          bestCandidateFather: diag.bestCandidateFather,
          bestCandidateKhatian: diag.bestCandidateKhatian,
          bestScore: diag.bestScore,
          levenshteinDistance: diag.levenshteinDistance,
          sourceUrl: diag.sourceUrl,
        });
      }
    }
  }

  // 2) Scoped Khatian records with no Confirmed or Partial match
  if (certificates.length > 0) {
    for (const entry of scopedRecordEntries) {
      if (matchedRecordIds.has(entry.record.recordId)) continue;
      unresolvedItems.push({
        unresolvedId: `unres_rec_${entry.record.recordId}`,
        itemSource: 'KHATIAN_RECORD',
        reason: !entry.resolvedFather
          ? 'MISSING_FATHER_FIELD'
          : 'UNCLAIMED_KHATIAN_RECORD',
        reasonLabel: !entry.resolvedFather
          ? "Father's name missing in Khatian record"
          : 'No matching heir or deceased found in uploaded certificates',
        subjectName: entry.resolvedOwner,
        subjectFatherName: entry.resolvedFather || '—',
        geographicalName: entry.group.geographicalName,
        surveyType: entry.record.surveyType,
        khatianNo: entry.record.khatianNo,
        dagNo: entry.record.dagNo,
        totalLandAcres: entry.record.totalLandAcres,
        sourceUrl: entry.record.sourceUrl,
      });
    }
  }

  return {
    confirmedMatches,
    partialMatches,
    allMatches,
    groupedPotentialMatches,
    unresolvedItems,
    summary: {
      confirmedCount: confirmedMatches.length,
      partialCount: partialMatches.length,
      unresolvedCount: unresolvedItems.length,
      groupedCount: groupedPotentialMatches.length,
      evaluatedHeirs,
      evaluatedRecords: scopedRecordEntries.length,
      autoMatchedCount: confirmedMatches.filter(
        (m) =>
          m.matchScore > (options?.similarityThreshold ?? 90) ||
          m.matchScore >= (options?.similarityThreshold ?? 90)
      ).length,
    },
  };
}

/**
 * Simple heuristic-based evaluator that compares 'Inheritor Name' and 'Father Name'
 * fields from an inheritance certificate candidate against a tabular record.
 * Moves them to 'Confirmed' if the similarity score is above 90% (or specified threshold).
 */
export function evaluateInheritorRecordHeuristic(
  candidate: { inheritorName?: string; heirName?: string; fatherName?: string; fatherOrHusbandName?: string },
  record: { ownerName: string; fatherName?: string },
  threshold: number = 90
): {
  isConfirmed: boolean;
  similarityScore: number;
  nameSimilarityPct: number;
  fatherSimilarityPct: number;
  levenshteinDistance: number;
  category: MatchCategory;
  reason: string;
} {
  const candidateName = candidate.inheritorName || candidate.heirName || '';
  const candidateFather = candidate.fatherName || candidate.fatherOrHusbandName || '';

  const evalRes = evaluatePersonAndFatherMatch({
    candidateName,
    candidateFather,
    recordName: record.ownerName,
    recordFather: record.fatherName,
    confirmedThreshold: threshold,
  });

  const isConfirmed = evalRes.score > threshold || evalRes.score >= threshold;

  return {
    isConfirmed,
    similarityScore: evalRes.score,
    nameSimilarityPct: evalRes.nameSimilarityPct,
    fatherSimilarityPct: evalRes.fatherSimilarityPct,
    levenshteinDistance: evalRes.levenshteinDistance,
    category: isConfirmed ? 'CONFIRMED' : evalRes.category,
    reason: isConfirmed
      ? `Auto-Matched heuristic (> ${threshold}% similarity: ${evalRes.score}%)`
      : evalRes.reason,
  };
}

/**
 * Heuristic-based 'Auto-Match' function that compares 'Inheritor Name' and 'Father Name'
 * fields in the tabular records against inheritance certificates and moves them to
 * 'Confirmed' if the similarity score is above 90%.
 */
export function autoMatchInheritanceRecords(
  certificates: InheritanceCertificate[],
  tabularRecordsOrInventory: KhatianRecord[] | GeoRecordInventoryGroup[],
  options?: AutoMatchOptions
): AutoMatchExecutionResult {
  const threshold = options?.similarityThreshold ?? 90;

  const inventoryGroups: GeoRecordInventoryGroup[] =
    tabularRecordsOrInventory.length > 0 &&
    'groupKey' in (tabularRecordsOrInventory[0] as unknown as object)
      ? (tabularRecordsOrInventory as GeoRecordInventoryGroup[])
      : buildGeographicalRecordInventory(
          [],
          tabularRecordsOrInventory as KhatianRecord[]
        );

  const baseline = categorizeInheritanceResults(
    certificates,
    inventoryGroups,
    options?.selectedGroupKeys
  );

  const autoMatched = categorizeInheritanceResults(
    certificates,
    inventoryGroups,
    options?.selectedGroupKeys,
    { similarityThreshold: threshold, enableAutoMatch: true }
  );

  const baselineConfirmedIds = new Set(
    baseline.confirmedMatches.map((m) => m.matchId)
  );

  const newlyPromoted = autoMatched.confirmedMatches.filter(
    (m) => !baselineConfirmedIds.has(m.matchId)
  );

  const autoMatchedAboveThreshold = autoMatched.confirmedMatches.filter(
    (m) => m.matchScore > threshold || m.matchScore >= threshold
  );

  const summary: AutoMatchEvaluationSummary = {
    totalEvaluated: autoMatched.summary.evaluatedRecords,
    autoMatchedCount: autoMatchedAboveThreshold.length,
    promotedToConfirmedCount: newlyPromoted.length,
    confirmedCount: autoMatched.summary.confirmedCount,
    partialCount: autoMatched.summary.partialCount,
    unresolvedCount: autoMatched.summary.unresolvedCount,
    thresholdApplied: threshold,
  };

  const feedbackMessage =
    newlyPromoted.length > 0
      ? `Auto-Match completed: ${newlyPromoted.length} record(s) moved to 'Confirmed' (similarity score > ${threshold}%). Total confirmed: ${autoMatched.summary.confirmedCount}.`
      : autoMatched.summary.confirmedCount > 0
      ? `Auto-Match completed: ${autoMatched.summary.confirmedCount} record(s) confirmed with > ${threshold}% similarity score.`
      : `Auto-Match completed: 0 records met the > ${threshold}% similarity threshold.`;

  return {
    categorizedResults: autoMatched,
    summary,
    confirmedMatches: autoMatched.confirmedMatches,
    feedbackMessage,
  };
}

const MATCH_EXPORT_COLUMNS_KEY = 'lr_match_export_columns_v1';
const MATCH_EXPORT_OPTIONS_KEY = 'lr_match_export_options_v1';

export const DEFAULT_MATCH_EXPORT_COLUMNS: MatchExportColumnConfig[] = [
  {
    key: 'geographicalName',
    defaultHeader: 'Geographical List',
    customHeader: 'Geographical List',
    enabled: true,
    weight: 2.2,
  },
  {
    key: 'surveyType',
    defaultHeader: 'Survey',
    customHeader: 'Survey',
    enabled: true,
    weight: 0.75,
  },
  {
    key: 'khatianNo',
    defaultHeader: 'Khatian No',
    customHeader: 'Khatian No',
    enabled: true,
    weight: 0.9,
  },
  {
    key: 'dagNo',
    defaultHeader: 'Dag No',
    customHeader: 'Dag No',
    enabled: true,
    weight: 1.0,
  },
  {
    key: 'totalLandAcres',
    defaultHeader: 'Land (Acres)',
    customHeader: 'Land (Acres)',
    enabled: true,
    weight: 0.9,
  },
  {
    key: 'recordOwnerName',
    defaultHeader: 'Record Owner Name',
    customHeader: 'Record Owner Name',
    enabled: true,
    weight: 1.6,
  },
  {
    key: 'recordFatherName',
    defaultHeader: 'Record Father Name',
    customHeader: 'Record Father Name',
    enabled: true,
    weight: 1.6,
  },
  {
    key: 'matchedPersonName',
    defaultHeader: 'Matched Heir / Person',
    customHeader: 'Matched Heir / Person',
    enabled: true,
    weight: 1.6,
  },
  {
    key: 'matchedFatherName',
    defaultHeader: 'Matched Father Name',
    customHeader: 'Matched Father Name',
    enabled: true,
    weight: 1.6,
  },
  {
    key: 'certificateTitle',
    defaultHeader: 'Certificate Ref',
    customHeader: 'Certificate Ref',
    enabled: true,
    weight: 1.4,
  },
  {
    key: 'deceasedName',
    defaultHeader: 'Deceased Person',
    customHeader: 'Deceased Person',
    enabled: true,
    weight: 1.4,
  },
  {
    key: 'relation',
    defaultHeader: 'Relation',
    customHeader: 'Relation',
    enabled: true,
    weight: 1.0,
  },
  {
    key: 'sharePortion',
    defaultHeader: 'Share Portion',
    customHeader: 'Share Portion',
    enabled: true,
    weight: 0.9,
  },
  {
    key: 'matchScore',
    defaultHeader: 'Match %',
    customHeader: 'Match %',
    enabled: true,
    weight: 0.75,
  },
  {
    key: 'districtName',
    defaultHeader: 'District',
    customHeader: 'District',
    enabled: false,
    weight: 1.1,
  },
  {
    key: 'upazilaName',
    defaultHeader: 'Upazila',
    customHeader: 'Upazila',
    enabled: false,
    weight: 1.1,
  },
  {
    key: 'mouzaNameBn',
    defaultHeader: 'Mouza (BN)',
    customHeader: 'Mouza (BN)',
    enabled: false,
    weight: 1.2,
  },
  {
    key: 'mouzaNameEn',
    defaultHeader: 'Mouza (EN)',
    customHeader: 'Mouza (EN)',
    enabled: false,
    weight: 1.2,
  },
  {
    key: 'mouzaJlNo',
    defaultHeader: 'JL No',
    customHeader: 'JL No',
    enabled: false,
    weight: 0.75,
  },
  {
    key: 'matchedRole',
    defaultHeader: 'Matched Role',
    customHeader: 'Matched Role',
    enabled: false,
    weight: 0.9,
  },
  {
    key: 'matchCategory',
    defaultHeader: 'Match Category',
    customHeader: 'Match Category',
    enabled: true,
    weight: 1.15,
  },
  {
    key: 'matchType',
    defaultHeader: 'Match Type',
    customHeader: 'Match Type',
    enabled: false,
    weight: 1.3,
  },
  {
    key: 'diffSummary',
    defaultHeader: 'Diff Discrepancy',
    customHeader: 'Diff Discrepancy',
    enabled: false,
    weight: 1.5,
  },
  {
    key: 'sourceUrl',
    defaultHeader: 'Source URL',
    customHeader: 'Source URL',
    enabled: false,
    weight: 1.8,
  },
];

export const DEFAULT_MATCH_EXPORT_OPTIONS: MatchExportOptions = {
  reportTitle: 'Matched Inheritance & Land Records Report',
  orientation: 'landscape',
  includeSummaryHeader: true,
};

export function cloneDefaultMatchExportColumns(): MatchExportColumnConfig[] {
  return DEFAULT_MATCH_EXPORT_COLUMNS.map((c) => ({ ...c }));
}

export function loadMatchExportColumns(): MatchExportColumnConfig[] {
  try {
    if (typeof localStorage === 'undefined') {
      return cloneDefaultMatchExportColumns();
    }
    const raw = localStorage.getItem(MATCH_EXPORT_COLUMNS_KEY);
    if (!raw) return cloneDefaultMatchExportColumns();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return cloneDefaultMatchExportColumns();
    }
    const defaultByKey = new Map(
      DEFAULT_MATCH_EXPORT_COLUMNS.map((c) => [c.key, c])
    );
    const seen = new Set<MatchExportColumnKey>();
    const restored: MatchExportColumnConfig[] = [];

    for (const item of parsed) {
      if (!item || !defaultByKey.has(item.key) || seen.has(item.key)) continue;
      const base = defaultByKey.get(item.key)!;
      seen.add(item.key);
      restored.push({
        key: base.key,
        defaultHeader: base.defaultHeader,
        customHeader:
          typeof item.customHeader === 'string' && item.customHeader.trim()
            ? item.customHeader
            : base.defaultHeader,
        enabled: typeof item.enabled === 'boolean' ? item.enabled : base.enabled,
        weight: base.weight,
      });
    }

    for (const base of DEFAULT_MATCH_EXPORT_COLUMNS) {
      if (!seen.has(base.key)) {
        restored.push({ ...base });
      }
    }

    return restored;
  } catch {
    return cloneDefaultMatchExportColumns();
  }
}

export function saveMatchExportColumns(
  columns: MatchExportColumnConfig[]
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(MATCH_EXPORT_COLUMNS_KEY, JSON.stringify(columns));
  } catch {
    // Ignore quota errors
  }
}

export function loadMatchExportOptions(): MatchExportOptions {
  try {
    if (typeof localStorage === 'undefined') {
      return { ...DEFAULT_MATCH_EXPORT_OPTIONS };
    }
    const raw = localStorage.getItem(MATCH_EXPORT_OPTIONS_KEY);
    if (!raw) return { ...DEFAULT_MATCH_EXPORT_OPTIONS };
    const parsed = JSON.parse(raw);
    return {
      reportTitle:
        typeof parsed.reportTitle === 'string' && parsed.reportTitle.trim()
          ? parsed.reportTitle
          : DEFAULT_MATCH_EXPORT_OPTIONS.reportTitle,
      orientation:
        parsed.orientation === 'portrait' ? 'portrait' : 'landscape',
      includeSummaryHeader:
        typeof parsed.includeSummaryHeader === 'boolean'
          ? parsed.includeSummaryHeader
          : true,
    };
  } catch {
    return { ...DEFAULT_MATCH_EXPORT_OPTIONS };
  }
}

export function saveMatchExportOptions(options: MatchExportOptions): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(MATCH_EXPORT_OPTIONS_KEY, JSON.stringify(options));
  } catch {
    // Ignore quota errors
  }
}

export function getMatchResultFieldValue(
  match: InheritanceMatchResult,
  key: MatchExportColumnKey
): string {
  switch (key) {
    case 'geographicalName':
      return match.geographicalName;
    case 'districtName':
      return match.districtName;
    case 'upazilaName':
      return match.upazilaName;
    case 'mouzaNameBn':
      return match.mouzaNameBn;
    case 'mouzaNameEn':
      return match.mouzaNameEn;
    case 'mouzaJlNo':
      return match.mouzaJlNo;
    case 'surveyType':
      return match.surveyType;
    case 'khatianNo':
      return match.khatianNo;
    case 'dagNo':
      return match.dagNo;
    case 'totalLandAcres':
      return match.totalLandAcres;
    case 'recordOwnerName':
      return match.recordOwnerName;
    case 'recordFatherName':
      return match.recordFatherName;
    case 'certificateTitle':
      return match.certificateTitle;
    case 'deceasedName':
      return match.deceasedName;
    case 'matchedRole':
      return match.matchedRole;
    case 'matchedPersonName':
      return match.matchedPersonName;
    case 'matchedFatherName':
      return match.matchedFatherName;
    case 'relation':
      return match.relation;
    case 'sharePortion':
      return match.sharePortion;
    case 'matchCategory':
      return match.matchCategory === 'CONFIRMED'
        ? 'Confirmed Matches'
        : match.matchCategory === 'PARTIAL'
        ? 'Partial Matches'
        : 'Unresolved';
    case 'matchType':
      return match.matchType === 'EXACT_NAME_AND_FATHER'
        ? 'Exact Name + Father'
        : match.matchType === 'DECEASED_AND_FATHER'
        ? 'Deceased Estate'
        : match.matchType === 'PARTIAL_NAME_ONLY'
        ? 'Partial (Missing Father)'
        : 'Fuzzy Match';
    case 'matchScore':
      return `${match.matchScore}%`;
    case 'diffSummary':
      return match.diffReport?.summaryLabel || 'Exact Match';
    case 'sourceUrl':
      return match.sourceUrl;
    default:
      return '';
  }
}

export function resolveActiveExportColumns(
  customColumns?: MatchExportColumnConfig[]
): MatchExportColumnConfig[] {
  const source =
    customColumns && customColumns.length > 0
      ? customColumns
      : DEFAULT_MATCH_EXPORT_COLUMNS;
  const enabled = source.filter((c) => c.enabled);
  return enabled.length > 0 ? enabled : DEFAULT_MATCH_EXPORT_COLUMNS.filter((c) => c.enabled);
}

export function generateMatchedResultsCsv(
  matches: InheritanceMatchResult[],
  customColumns?: MatchExportColumnConfig[]
): string {
  const esc = (v: string | number | undefined) => {
    const str = v === undefined || v === null ? '' : String(v);
    if (str.includes(',') || str.includes('"') || str.includes('\n')) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  if (customColumns && customColumns.length > 0) {
    const activeCols = resolveActiveExportColumns(customColumns);
    const headers = activeCols.map((c) =>
      esc((c.customHeader || c.defaultHeader).trim() || c.defaultHeader)
    );
    const rows = matches.map((m) =>
      activeCols
        .map((c) => esc(getMatchResultFieldValue(m, c.key)))
        .join(',')
    );
    return `\uFEFF${[headers.join(','), ...rows].join('\n')}`;
  }

  const headers = [
    'Match_ID',
    'Geographical_List_Name',
    'District',
    'Upazila',
    'Mouza_BN',
    'Mouza_EN',
    'JL_No',
    'Survey',
    'Khatian_No',
    'Dag_No',
    'Total_Land_Acres',
    'Record_Owner_Name',
    'Record_Father_Name',
    'Certificate_Title',
    'Deceased_Name',
    'Matched_Role',
    'Matched_Name',
    'Matched_Father_Name',
    'Relation',
    'Share_Portion',
    'Match_Type',
    'Match_Score_Pct',
    'Source_URL',
  ];

  const rows = matches.map((m) =>
    [
      m.matchId,
      m.geographicalName,
      m.districtName,
      m.upazilaName,
      m.mouzaNameBn,
      m.mouzaNameEn,
      m.mouzaJlNo,
      m.surveyType,
      m.khatianNo,
      m.dagNo,
      m.totalLandAcres,
      m.recordOwnerName,
      m.recordFatherName,
      m.certificateTitle,
      m.deceasedName,
      m.matchedRole,
      m.matchedPersonName,
      m.matchedFatherName,
      m.relation,
      m.sharePortion,
      m.matchType,
      m.matchScore,
      m.sourceUrl,
    ]
      .map(esc)
      .join(',')
  );

  return `\uFEFF${[headers.join(','), ...rows].join('\n')}`;
}

function wrapCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const clean = (text || '—').replace(/\s+/g, ' ').trim();
  if (!clean) return ['—'];
  const words = clean.split(' ');
  const lines: string[] = [];
  let currentLine = '';

  const pushWrappedToken = (token: string) => {
    let chunk = '';
    for (const ch of token) {
      const candidate = chunk + ch;
      if (ctx.measureText(candidate).width > maxWidth && chunk.length > 0) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk = candidate;
      }
    }
    if (chunk) currentLine = chunk;
  };

  for (const word of words) {
    const candidate = currentLine ? `${currentLine} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      currentLine = candidate;
    } else {
      if (currentLine) {
        lines.push(currentLine);
        currentLine = '';
      }
      if (ctx.measureText(word).width > maxWidth) {
        pushWrappedToken(word);
      } else {
        currentLine = word;
      }
    }
  }
  if (currentLine) lines.push(currentLine);

  return lines.length > 0 ? lines : ['—'];
}

export function filterConfirmedMatchesOnly(
  matches: InheritanceMatchResult[]
): InheritanceMatchResult[] {
  return matches.filter((m) =>
    m.matchCategory
      ? m.matchCategory === 'CONFIRMED'
      : m.matchScore >= 94 && m.diffReport?.overallSeverity !== 'REVIEW'
  );
}

export async function generateMatchedResultsPdfBlob(
  matches: InheritanceMatchResult[],
  customColumns?: MatchExportColumnConfig[],
  options: Partial<MatchExportOptions> & { confirmedOnly?: boolean } = {}
): Promise<Blob> {
  const activeCols = resolveActiveExportColumns(customColumns);
  const orientation = options.orientation || 'landscape';
  const confirmedOnly = Boolean(options.confirmedOnly);
  const reportTitle =
    (options.reportTitle || '').trim() ||
    (confirmedOnly
      ? 'Confirmed Inheritance Matches Report'
      : DEFAULT_MATCH_EXPORT_OPTIONS.reportTitle);
  const includeSummaryHeader = options.includeSummaryHeader ?? true;

  const doc = new jsPDF({
    orientation,
    unit: 'pt',
    format: 'a4',
    compress: true,
  });

  const pageWidthPt = doc.internal.pageSize.getWidth();
  const pageHeightPt = doc.internal.pageSize.getHeight();
  const generatedLabel = new Date().toLocaleString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

  const canUseCanvas =
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function';

  let renderedWithCanvas = false;

  if (canUseCanvas) {
    const probeCanvas = document.createElement('canvas');
    const probeCtx = probeCanvas.getContext('2d');

    if (probeCtx) {
      renderedWithCanvas = true;
      // Render at crisp ~2x A4 print resolution (1684x1190 landscape / 1190x1684 portrait)
      const scale = 2;
      const canvasWidth = Math.round(pageWidthPt * scale);
      const canvasHeight = Math.round(pageHeightPt * scale);
      const margin = 56;
      const usableWidth = canvasWidth - margin * 2;
      const footerHeight = 48;
      const maxBodyBottom = canvasHeight - margin - footerHeight;

      const fontSans = `'Hind Siliguri', 'Poppins', 'Noto Sans Bengali', system-ui, -apple-system, sans-serif`;
      const totalWeight = activeCols.reduce(
        (acc, c) => acc + (c.weight || 1.2),
        0
      );
      const colWidths = activeCols.map(
        (c) => ((c.weight || 1.2) / totalWeight) * usableWidth
      );
      const cellPadX = 10;
      const cellPadY = 10;
      const headerFontSize = activeCols.length > 11 ? 15 : 17;
      const bodyFontSize = activeCols.length > 11 ? 14 : 16;
      const lineHeight = bodyFontSize + 6;
      const headerLineHeight = headerFontSize + 6;

      // Pre-measure header height
      probeCtx.font = `700 ${headerFontSize}px ${fontSans}`;
      const headerWrapped = activeCols.map((col, idx) =>
        wrapCanvasText(
          probeCtx,
          (col.customHeader || col.defaultHeader).trim() || col.defaultHeader,
          Math.max(40, colWidths[idx] - cellPadX * 2)
        )
      );
      const maxHeaderLines = Math.max(1, ...headerWrapped.map((l) => l.length));
      const tableHeaderHeight = maxHeaderLines * headerLineHeight + cellPadY * 2;

      // Pre-measure every row
      probeCtx.font = `400 ${bodyFontSize}px ${fontSans}`;
      const measuredRows = matches.map((match) => {
        const cellLines = activeCols.map((col, idx) =>
          wrapCanvasText(
            probeCtx,
            getMatchResultFieldValue(match, col.key),
            Math.max(40, colWidths[idx] - cellPadX * 2)
          )
        );
        const maxLines = Math.max(1, ...cellLines.map((l) => l.length));
        const rowHeight = maxLines * lineHeight + cellPadY * 2;
        return { cellLines, rowHeight };
      });

      const pageCanvasList: HTMLCanvasElement[] = [];

      const createPageCanvas = (pageIndex: number) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvasWidth;
        canvas.height = canvasHeight;
        const ctx = canvas.getContext('2d')!;

        // Clean white print canvas
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvasWidth, canvasHeight);

        let y = margin;

        // Top report banner on Page 1 (or compact continuation header on pages 2+)
        if (pageIndex === 0 && includeSummaryHeader) {
          ctx.fillStyle = '#0F172A';
          ctx.fillRect(margin, y, usableWidth, 96);
          if (confirmedOnly) {
            ctx.fillStyle = '#10B981';
            ctx.fillRect(margin, y + 92, usableWidth, 4);
          }

          ctx.fillStyle = '#FFFFFF';
          ctx.font = `700 28px ${fontSans}`;
          ctx.fillText(reportTitle, margin + 20, y + 38, usableWidth - 40);

          ctx.fillStyle = '#CBD5E1';
          ctx.font = `400 17px ${fontSans}`;
          const geoCount = new Set(matches.map((m) => m.geographicalName)).size;
          const certCount = new Set(matches.map((m) => m.certificateId)).size;
          const confirmedCount = matches.filter(
            (m) => m.matchCategory === 'CONFIRMED'
          ).length;
          const partialCount = matches.length - confirmedCount;
          const summaryMetrics = confirmedOnly
            ? `Generated: ${generatedLabel}  |  Confirmed Matches: ${confirmedCount}  |  Areas: ${geoCount}  |  Certificates: ${certCount}`
            : `Generated: ${generatedLabel}  |  Rows: ${matches.length} (Confirmed: ${confirmedCount}, Partial: ${partialCount})  |  Areas: ${geoCount}  |  Certificates: ${certCount}`;
          ctx.fillText(summaryMetrics, margin + 20, y + 70, usableWidth - 40);
          y += 114;
        } else {
          ctx.fillStyle = '#0F172A';
          ctx.font = `700 21px ${fontSans}`;
          ctx.fillText(reportTitle, margin, y + 24, usableWidth - 220);

          ctx.fillStyle = '#64748B';
          ctx.font = `400 16px ${fontSans}`;
          ctx.fillText(generatedLabel, canvasWidth - margin - 200, y + 24, 200);

          ctx.strokeStyle = confirmedOnly ? '#10B981' : '#CBD5E1';
          ctx.lineWidth = confirmedOnly ? 2 : 1.5;
          ctx.beginPath();
          ctx.moveTo(margin, y + 36);
          ctx.lineTo(canvasWidth - margin, y + 36);
          ctx.stroke();
          y += 52;
        }

        // Draw Table Header
        ctx.fillStyle = confirmedOnly ? '#ECFDF5' : '#E2E8F0';
        ctx.fillRect(margin, y, usableWidth, tableHeaderHeight);
        ctx.strokeStyle = confirmedOnly ? '#6EE7B7' : '#94A3B8';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(margin, y, usableWidth, tableHeaderHeight);

        ctx.fillStyle = '#0F172A';
        ctx.font = `700 ${headerFontSize}px ${fontSans}`;
        let xCursor = margin;
        for (let c = 0; c < activeCols.length; c++) {
          if (c > 0) {
            ctx.beginPath();
            ctx.moveTo(xCursor, y);
            ctx.lineTo(xCursor, y + tableHeaderHeight);
            ctx.stroke();
          }
          const lines = headerWrapped[c];
          lines.forEach((lineText, lineIdx) => {
            ctx.fillText(
              lineText,
              xCursor + cellPadX,
              y + cellPadY + headerFontSize + lineIdx * headerLineHeight - 2
            );
          });
          xCursor += colWidths[c];
        }

        y += tableHeaderHeight;
        return { canvas, ctx, y };
      };

      let pageIdx = 0;
      let currentPage = createPageCanvas(pageIdx);
      pageCanvasList.push(currentPage.canvas);

      if (measuredRows.length === 0) {
        currentPage.ctx.fillStyle = '#475569';
        currentPage.ctx.font = `400 18px ${fontSans}`;
        currentPage.ctx.fillText(
          confirmedOnly
            ? 'No Confirmed Matches available to include in this report.'
            : 'No matched inheritance or land records found for export.',
          margin + 16,
          currentPage.y + 40
        );
      } else {
        for (let r = 0; r < measuredRows.length; r++) {
          const row = measuredRows[r];
          if (currentPage.y + row.rowHeight > maxBodyBottom) {
            pageIdx++;
            currentPage = createPageCanvas(pageIdx);
            pageCanvasList.push(currentPage.canvas);
          }

          const { ctx, y } = currentPage;
          if (r % 2 === 1) {
            ctx.fillStyle = '#F8FAFC';
            ctx.fillRect(margin, y, usableWidth, row.rowHeight);
          }

          ctx.strokeStyle = '#CBD5E1';
          ctx.lineWidth = 1;
          ctx.strokeRect(margin, y, usableWidth, row.rowHeight);

          ctx.fillStyle = '#0F172A';
          ctx.font = `400 ${bodyFontSize}px ${fontSans}`;
          let xCursor = margin;
          for (let c = 0; c < activeCols.length; c++) {
            if (c > 0) {
              ctx.beginPath();
              ctx.moveTo(xCursor, y);
              ctx.lineTo(xCursor, y + row.rowHeight);
              ctx.stroke();
            }
            const cellLines = row.cellLines[c];
            cellLines.forEach((lineText, lineIdx) => {
              ctx.fillText(
                lineText,
                xCursor + cellPadX,
                y + cellPadY + bodyFontSize + lineIdx * lineHeight - 2
              );
            });
            xCursor += colWidths[c];
          }

          currentPage.y += row.rowHeight;
        }
      }

      // Draw Page Footers & Embed Each Lossless High-DPI Canvas Page into jsPDF
      const totalPages = pageCanvasList.length;
      for (let i = 0; i < totalPages; i++) {
        const canvas = pageCanvasList[i];
        const ctx = canvas.getContext('2d')!;
        const footerY = canvasHeight - margin + 12;

        ctx.strokeStyle = '#CBD5E1';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(margin, footerY - 22);
        ctx.lineTo(canvasWidth - margin, footerY - 22);
        ctx.stroke();

        ctx.fillStyle = '#64748B';
        ctx.font = `400 15px ${fontSans}`;
        ctx.fillText(
          confirmedOnly
            ? 'LRgetBD-Pro · Confirmed Inheritance Matches Report'
            : 'LRgetBD-Pro · Inheritance & Land Record Archive Match Report',
          margin,
          footerY
        );
        const pageLabel = `Page ${i + 1} of ${totalPages}`;
        const labelWidth = ctx.measureText(pageLabel).width;
        ctx.fillText(pageLabel, canvasWidth - margin - labelWidth, footerY);

        if (i > 0) {
          doc.addPage('a4', orientation);
        }
        const imgData = canvas.toDataURL('image/png');
        doc.addImage(
          imgData,
          'PNG',
          0,
          0,
          pageWidthPt,
          pageHeightPt,
          undefined,
          'FAST'
        );
      }
    }
  }

  // Headless / Node fallback (unit tests or non-canvas environments)
  if (!renderedWithCanvas) {
    const margin = 36;
    const usableWidth = pageWidthPt - margin * 2;
    const totalWeight = activeCols.reduce((acc, c) => acc + (c.weight || 1.2), 0);
    const colWidths = activeCols.map(
      (c) => ((c.weight || 1.2) / totalWeight) * usableWidth
    );

    let y = margin;
    doc.setFontSize(13);
    doc.setTextColor(15, 23, 42);
    doc.text(reportTitle, margin, y);
    y += 16;

    if (includeSummaryHeader) {
      const confirmedCount = matches.filter(
        (m) => m.matchCategory === 'CONFIRMED'
      ).length;
      const partialCount = matches.length - confirmedCount;
      doc.setFontSize(8.5);
      doc.setTextColor(71, 85, 105);
      const summaryLine = confirmedOnly
        ? `Generated: ${generatedLabel} | Confirmed Matches: ${confirmedCount}`
        : `Generated: ${generatedLabel} | Rows: ${matches.length} (Confirmed: ${confirmedCount}, Partial: ${partialCount})`;
      doc.text(summaryLine, margin, y);
      y += 14;
    }

    const drawHeaderRow = (startY: number) => {
      doc.setFillColor(
        confirmedOnly ? 236 : 226,
        confirmedOnly ? 253 : 232,
        confirmedOnly ? 245 : 240
      );
      doc.setDrawColor(148, 163, 184);
      doc.rect(margin, startY, usableWidth, 20, 'FD');
      doc.setFontSize(8);
      doc.setTextColor(15, 23, 42);
      let x = margin;
      for (let i = 0; i < activeCols.length; i++) {
        if (i > 0) {
          doc.line(x, startY, x, startY + 20);
        }
        const label =
          (activeCols[i].customHeader || activeCols[i].defaultHeader).trim() ||
          activeCols[i].defaultHeader;
        doc.text(label.slice(0, 22), x + 4, startY + 13);
        x += colWidths[i];
      }
      return startY + 20;
    };

    y = drawHeaderRow(y);
    doc.setFontSize(7.5);
    doc.setTextColor(15, 23, 42);

    for (let r = 0; r < matches.length; r++) {
      if (y > pageHeightPt - margin - 26) {
        doc.addPage('a4', orientation);
        y = drawHeaderRow(margin);
        doc.setFontSize(7.5);
      }
      if (r % 2 === 1) {
        doc.setFillColor(248, 250, 252);
        doc.rect(margin, y, usableWidth, 18, 'FD');
      } else {
        doc.setDrawColor(203, 213, 225);
        doc.rect(margin, y, usableWidth, 18, 'D');
      }
      let x = margin;
      for (let c = 0; c < activeCols.length; c++) {
        if (c > 0) {
          doc.line(x, y, x, y + 18);
        }
        const val = getMatchResultFieldValue(matches[r], activeCols[c].key);
        doc.text(val.slice(0, 24), x + 4, y + 12);
        x += colWidths[c];
      }
      y += 18;
    }
  }

  const arrayBuffer = doc.output('arraybuffer');
  return new Blob([arrayBuffer], { type: 'application/pdf' });
}

export async function generateConfirmedMatchesReportPdfBlob(
  matches: InheritanceMatchResult[],
  customColumns?: MatchExportColumnConfig[],
  options: Partial<MatchExportOptions> = {}
): Promise<Blob> {
  const confirmedOnly = filterConfirmedMatchesOnly(matches);
  const trimmedTitle = (options.reportTitle || '').trim();
  const reportTitle =
    trimmedTitle && trimmedTitle !== DEFAULT_MATCH_EXPORT_OPTIONS.reportTitle
      ? trimmedTitle
      : 'Confirmed Inheritance Matches Report';

  return generateMatchedResultsPdfBlob(confirmedOnly, customColumns, {
    ...options,
    reportTitle,
    confirmedOnly: true,
  });
}

export function triggerMatchExportDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);

  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 3000);
}

const MATCH_REVIEW_TRIAGE_KEY = 'lr_match_review_triage_v1';

export interface MatchReviewTriageState {
  flaggedIds: string[];
  removedIds: string[];
}

export function loadMatchReviewTriageState(): MatchReviewTriageState {
  try {
    if (typeof localStorage === 'undefined') {
      return { flaggedIds: [], removedIds: [] };
    }
    const raw = localStorage.getItem(MATCH_REVIEW_TRIAGE_KEY);
    if (!raw) return { flaggedIds: [], removedIds: [] };
    const parsed = JSON.parse(raw);
    return {
      flaggedIds: Array.isArray(parsed?.flaggedIds)
        ? parsed.flaggedIds.map(String)
        : [],
      removedIds: Array.isArray(parsed?.removedIds)
        ? parsed.removedIds.map(String)
        : [],
    };
  } catch {
    return { flaggedIds: [], removedIds: [] };
  }
}

export function saveMatchReviewTriageState(
  state: MatchReviewTriageState
): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(MATCH_REVIEW_TRIAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota warnings
  }
}

export function applyMatchReviewRemoval(
  categorized: CategorizedInheritanceResults,
  removedIds: Set<string>
): CategorizedInheritanceResults {
  if (!removedIds || removedIds.size === 0) {
    return categorized;
  }

  const confirmedMatches = categorized.confirmedMatches.filter(
    (m) => !removedIds.has(m.matchId)
  );
  const partialMatches = categorized.partialMatches.filter(
    (m) => !removedIds.has(m.matchId)
  );
  const allMatches = categorized.allMatches.filter(
    (m) => !removedIds.has(m.matchId)
  );
  const unresolvedItems = categorized.unresolvedItems.filter(
    (u) => !removedIds.has(u.unresolvedId)
  );

  const groupedPotentialMatches: PotentialMatchGroup[] = [];
  for (const grp of categorized.groupedPotentialMatches) {
    const remaining = grp.matches.filter((m) => !removedIds.has(m.matchId));
    if (remaining.length === 0) continue;

    let acresSum = 0;
    let hasNumericAcres = false;
    let bestScore = 0;
    let minEdit = Number.POSITIVE_INFINITY;
    for (const m of remaining) {
      if (m.matchScore > bestScore) bestScore = m.matchScore;
      const dist = m.levenshteinEditDistance ?? 0;
      if (dist < minEdit) minEdit = dist;
      const parsedAc = Number.parseFloat(
        String(m.totalLandAcres || '').replace(/[^\d.]/g, '')
      );
      if (!Number.isNaN(parsedAc) && Number.isFinite(parsedAc)) {
        acresSum += parsedAc;
        hasNumericAcres = true;
      }
    }

    const hasConfirmed = remaining.some(
      (m) => m.matchCategory === 'CONFIRMED'
    );
    groupedPotentialMatches.push({
      ...grp,
      category: hasConfirmed ? 'CONFIRMED' : 'PARTIAL',
      bestScore,
      minLevenshteinDistance: Number.isFinite(minEdit) ? minEdit : 0,
      matchedRecordCount: remaining.length,
      totalLandAcresSum: hasNumericAcres ? acresSum.toFixed(2) : 'N/A',
      matches: remaining,
    });
  }

  return {
    confirmedMatches,
    partialMatches,
    allMatches,
    groupedPotentialMatches,
    unresolvedItems,
    summary: {
      ...categorized.summary,
      confirmedCount: confirmedMatches.length,
      partialCount: partialMatches.length,
      unresolvedCount: unresolvedItems.length,
      groupedCount: groupedPotentialMatches.length,
    },
  };
}

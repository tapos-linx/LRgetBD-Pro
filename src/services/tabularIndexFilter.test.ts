import assert from 'node:assert/strict';
import test from 'node:test';
import { KhatianRecord } from '../types/land';
import { filterTabularIndexRecords } from './tabularIndexFilter';

const SAMPLE_RECORDS: KhatianRecord[] = [
  {
    recordId: 'REC-NBG-RS-101',
    districtName: 'Brahmanbaria',
    upazilaName: 'Nabinagar',
    unionName: 'Kaitala South',
    mouzaNameEn: 'Goalai',
    mouzaNameBn: 'গোয়ালী',
    mouzaJlNo: '114',
    surveyType: 'RS',
    khatianNo: '101',
    ownerName: 'Tarek Hasan',
    fatherName: 'Abul Kalam',
    dagNo: '1420, 1421',
    totalLandAcres: '1.45',
    sourceUrl: 'https://eporcha.tech/survey-khatian?mouza_jl=114',
    extractedAt: '2026-11-28T00:00:00.000Z',
  },
  {
    recordId: 'REC-MRD-BS-205',
    districtName: 'Cumilla',
    upazilaName: 'Muradnagar',
    unionName: 'Dhanpatikhola',
    mouzaNameEn: 'Dhanpatikhola',
    mouzaNameBn: 'ধনপতিখোলা',
    mouzaJlNo: '72',
    surveyType: 'BS',
    khatianNo: '205',
    ownerName: 'আব্দুল করিম মিয়া',
    fatherName: 'রহিম উদ্দিন',
    dagNo: '880',
    totalLandAcres: '0.85',
    sourceUrl: 'https://eporcha.tech/survey-khatian?mouza_jl=72',
    extractedAt: '2026-11-28T00:00:00.000Z',
  },
  {
    recordId: 'REC-MRD-MUT-309',
    districtName: 'Cumilla',
    upazilaName: 'Muradnagar',
    unionName: 'Dhanpatikhola',
    mouzaNameEn: 'Dhanpatikhola',
    mouzaNameBn: 'ধনপতিখোলা',
    mouzaJlNo: '72',
    surveyType: 'MUTATION',
    khatianNo: '309',
    ownerName: 'Salma Khatun',
    fatherName: 'Tarek Hasan',
    dagNo: '912',
    totalLandAcres: '0.40',
    sourceUrl: 'https://eporcha.tech/namjari-khatian?mouza_jl=72',
    extractedAt: '2026-11-28T00:00:00.000Z',
  },
];

test('filterTabularIndexRecords filters strictly by Record ID when searchField is RECORD_ID', () => {
  const byFullId = filterTabularIndexRecords(SAMPLE_RECORDS, {
    searchQuery: '  rec-mrd-bs-205 ',
    searchField: 'RECORD_ID',
    surveyFilter: 'ALL',
  });
  assert.equal(byFullId.length, 1);
  assert.equal(byFullId[0].recordId, 'REC-MRD-BS-205');

  // Must not match ownerName or fatherName when scoped to RECORD_ID
  const noOwnerMatch = filterTabularIndexRecords(SAMPLE_RECORDS, {
    searchQuery: 'Tarek Hasan',
    searchField: 'RECORD_ID',
    surveyFilter: 'ALL',
  });
  assert.equal(noOwnerMatch.length, 0);
});

test('filterTabularIndexRecords filters strictly by Inheritor Name (English and Bengali) when searchField is INHERITOR_NAME', () => {
  const byEnglishInheritor = filterTabularIndexRecords(SAMPLE_RECORDS, {
    searchQuery: 'tarek hasan',
    searchField: 'INHERITOR_NAME',
    surveyFilter: 'ALL',
  });
  // Only REC-NBG-RS-101 has Tarek Hasan as ownerName (REC-MRD-MUT-309 has it in fatherName)
  assert.equal(byEnglishInheritor.length, 1);
  assert.equal(byEnglishInheritor[0].recordId, 'REC-NBG-RS-101');

  const byBengaliInheritor = filterTabularIndexRecords(SAMPLE_RECORDS, {
    searchQuery: 'আব্দুল করিম',
    searchField: 'INHERITOR_NAME',
    surveyFilter: 'ALL',
  });
  assert.equal(byBengaliInheritor.length, 1);
  assert.equal(byBengaliInheritor[0].recordId, 'REC-MRD-BS-205');
});

test('filterTabularIndexRecords searches across Record ID, Inheritor Name, Khatian, Dag, and Mouza in ALL mode', () => {
  const byRecordId = filterTabularIndexRecords(SAMPLE_RECORDS, {
    searchQuery: 'MUT-309',
    searchField: 'ALL',
    surveyFilter: 'ALL',
  });
  assert.equal(byRecordId.length, 1);
  assert.equal(byRecordId[0].ownerName, 'Salma Khatun');

  const byMouzaBn = filterTabularIndexRecords(SAMPLE_RECORDS, {
    searchQuery: 'ধনপতিখোলা',
    searchField: 'ALL',
    surveyFilter: 'ALL',
  });
  assert.equal(byMouzaBn.length, 2);
});

test('filterTabularIndexRecords combines searchField with surveyFilter accurately', () => {
  const combined = filterTabularIndexRecords(SAMPLE_RECORDS, {
    searchQuery: 'REC-MRD',
    searchField: 'RECORD_ID',
    surveyFilter: 'MUTATION',
  });
  assert.equal(combined.length, 1);
  assert.equal(combined[0].recordId, 'REC-MRD-MUT-309');

  const blankSearch = filterTabularIndexRecords(SAMPLE_RECORDS, {
    searchQuery: '   ',
    searchField: 'INHERITOR_NAME',
    surveyFilter: 'RS',
  });
  assert.equal(blankSearch.length, 1);
  assert.equal(blankSearch[0].recordId, 'REC-NBG-RS-101');
});

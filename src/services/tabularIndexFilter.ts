import { KhatianRecord } from '../types/land';

export type TabularIndexSearchField = 'ALL' | 'INHERITOR_NAME' | 'RECORD_ID';

export interface TabularIndexFilterCriteria {
  searchQuery: string;
  searchField?: TabularIndexSearchField;
  surveyFilter?: string;
}

function normalizeSearchText(value: string | undefined | null): string {
  return (value || '').normalize('NFC').toLowerCase().trim();
}

/**
 * Pure filter helper for the Offline Khatian & Dag Tabular Index table.
 * Supports filtering by 'Inheritor Name' (ownerName), 'Record ID' (recordId),
 * or across all indexed fields, combined with optional Survey Type filtering.
 */
export function filterTabularIndexRecords(
  records: KhatianRecord[],
  criteria: TabularIndexFilterCriteria
): KhatianRecord[] {
  const surveyFilter = criteria.surveyFilter || 'ALL';
  const searchField: TabularIndexSearchField = criteria.searchField || 'ALL';
  const q = normalizeSearchText(criteria.searchQuery);

  return records.filter((record) => {
    if (surveyFilter !== 'ALL' && record.surveyType !== surveyFilter) {
      return false;
    }

    if (!q) {
      return true;
    }

    const recordIdNorm = normalizeSearchText(record.recordId);
    const ownerNameNorm = normalizeSearchText(record.ownerName);

    if (searchField === 'RECORD_ID') {
      return recordIdNorm.includes(q);
    }

    if (searchField === 'INHERITOR_NAME') {
      return ownerNameNorm.includes(q);
    }

    // 'ALL': search Record ID, Inheritor/Owner Name, Father Name, Khatian, Dag, and Mouza
    return (
      recordIdNorm.includes(q) ||
      ownerNameNorm.includes(q) ||
      normalizeSearchText(record.fatherName).includes(q) ||
      normalizeSearchText(record.khatianNo).includes(q) ||
      normalizeSearchText(record.dagNo).includes(q) ||
      normalizeSearchText(record.mouzaNameEn).includes(q) ||
      normalizeSearchText(record.mouzaNameBn).includes(q) ||
      normalizeSearchText(record.mouzaJlNo).includes(q)
    );
  });
}

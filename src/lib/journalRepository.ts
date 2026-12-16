import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import type { JournalRecord } from '../shared/types';
import {
  OperationType,
  db,
  handleFirestoreError,
} from './firebaseClient';
import {
  buildJournalCreateFields,
  buildJournalMonitoringUpdateFields,
  sanitizeAnalysisId,
  validateJournalCreatePayload,
  validateJournalRecordIntegrity,
} from './journalEngine';

function getJournalCollectionPath(uid: string): string {
  return `users/${uid}/journalEntries`;
}

function getJournalDocPath(uid: string, analysisId: string): string {
  return `users/${uid}/journalEntries/${analysisId}`;
}

export function serializeJournalPayloadForCreate(
  record: JournalRecord,
  uid: string,
): Record<string, unknown> {
  return {
    ...buildJournalCreateFields(record, uid),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

export function serializeMonitoringUpdate(record: JournalRecord): Record<string, unknown> {
  return {
    ...buildJournalMonitoringUpdateFields(record),
    updatedAt: serverTimestamp(),
  };
}

export async function loadJournalRecordsFromFirestore(
  uid: string,
): Promise<JournalRecord[]> {
  const path = getJournalCollectionPath(uid);
  try {
    const q = query(
      collection(db, 'users', uid, 'journalEntries'),
      where('ownerUid', '==', uid),
      limit(500),
    );
    const snap = await getDocs(q);
    const records: JournalRecord[] = [];
    for (const d of snap.docs) {
      const validated = validateJournalRecordIntegrity(d.data(), uid);
      if (validated) {
        records.push(validated);
      }
    }
    records.sort((a, b) => b.analyzedAtUtcMs - a.analyzedAtUtcMs);
    return records;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createJournalRecordInFirestore(
  uid: string,
  record: JournalRecord,
): Promise<{ created: boolean; duplicate: boolean }> {
  const safeId = sanitizeAnalysisId(
    record.analysisId,
    Number.isFinite(record.analyzedAtUtcMs) ? record.analyzedAtUtcMs : Date.now(),
  );
  const docPath = getJournalDocPath(uid, safeId);
  const docRef = doc(db, 'users', uid, 'journalEntries', safeId);

  // Duplicate prevention: verify no existing record is overwritten
  try {
    const existing = await getDoc(docRef);
    if (existing.exists()) {
      return { created: false, duplicate: true };
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, docPath);
  }

  const payload = serializeJournalPayloadForCreate({ ...record, analysisId: safeId }, uid);
  const preflight = validateJournalCreatePayload(payload, uid, safeId);
  if (!preflight.valid) {
    console.warn('[Journal] Pre-flight payload validation warning:', preflight.errors);
  }

  try {
    await setDoc(docRef, payload);
    return { created: true, duplicate: false };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, docPath);
  }
}

export async function fetchJournalRecordFromFirestore(
  uid: string,
  analysisId: string,
): Promise<JournalRecord | null> {
  const safeId = sanitizeAnalysisId(analysisId, Date.now());
  const docPath = getJournalDocPath(uid, safeId);
  const docRef = doc(db, 'users', uid, 'journalEntries', safeId);
  try {
    const snap = await getDoc(docRef);
    if (!snap.exists()) return null;
    return validateJournalRecordIntegrity(snap.data(), uid);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, docPath);
  }
}

export async function updateJournalRecordOutcomeInFirestore(
  uid: string,
  record: JournalRecord,
): Promise<void> {
  const safeId = sanitizeAnalysisId(
    record.analysisId,
    Number.isFinite(record.analyzedAtUtcMs) ? record.analyzedAtUtcMs : Date.now(),
  );
  const docPath = getJournalDocPath(uid, safeId);
  const docRef = doc(db, 'users', uid, 'journalEntries', safeId);
  try {
    await updateDoc(docRef, serializeMonitoringUpdate(record));
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, docPath);
  }
}

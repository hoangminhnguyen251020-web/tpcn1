import { useEffect, useRef } from 'react';
import { useAuth } from '../contexts/AuthContext';
import {
  buildClientSyncSnapshot,
  fetchSyncDiff,
  fetchSyncManifest,
  hydrateServerRowsToFirestore,
  loadSyncWatermark,
  pushSyncBatches,
  saveSyncWatermark,
  type ClientSyncSnapshot,
} from '../lib/postgresSync';
import { SYNC_TABLE_KEYS, type SyncTableKey } from '../lib/syncNormalize';
import type { WorkspaceData } from './useWorkspaceData';

const BOOTSTRAP_SETTLE_MS = 1400;
const MUTATION_DEBOUNCE_MS = 1800;
const MANIFEST_REFRESH_INTERVAL_MS = 90_000;

export function usePostgresSync(data: WorkspaceData): void {
  const {
    firebaseUser,
    account,
    staffList,
    workspaceMeta,
    authReady,
    isActiveMember,
    isAdmin,
    hasPerm,
  } = useAuth();

  const snapshotRef = useRef<ClientSyncSnapshot | null>(null);
  const sessionHashesRef = useRef<Partial<Record<SyncTableKey, Map<string, string>>>>({});
  const bootstrappedUidRef = useRef<string | null>(null);
  const inFlightRef = useRef(false);
  const pendingDeltaRef = useRef(false);
  const lastManifestAtRef = useRef(0);
  const debounceTimerRef = useRef<number | null>(null);

  const canRun = Boolean(authReady && firebaseUser && isActiveMember && !data.loading);

  if (canRun) {
    snapshotRef.current = buildClientSyncSnapshot({
      data,
      account,
      staffList,
      workspaceMeta,
      isAdmin,
      hasPerm,
    });
  } else {
    snapshotRef.current = null;
  }

  useEffect(() => {
    if (!authReady || !firebaseUser || !isActiveMember) {
      bootstrappedUidRef.current = null;
      sessionHashesRef.current = {};
      lastManifestAtRef.current = 0;
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      return;
    }

    if (data.loading || !snapshotRef.current) {
      return;
    }

    const user = firebaseUser;
    const uid = user.uid;

    const persistWatermark = () => {
      const hashes: Partial<Record<SyncTableKey, Record<string, string>>> = {};
      for (const key of SYNC_TABLE_KEYS) {
        const map = sessionHashesRef.current[key];
        if (!map) continue;
        hashes[key] = Object.fromEntries(map.entries());
      }
      saveSyncWatermark(uid, {
        hashes,
        lastManifestAt: lastManifestAtRef.current || Date.now(),
      });
    };

    const runReconcile = async () => {
      const snap = snapshotRef.current;
      if (!snap || inFlightRef.current) return;
      inFlightRef.current = true;

      try {
        const manifest = await fetchSyncManifest(user);
        lastManifestAtRef.current = Date.now();
        if (!manifest?.ok) return;

        const watermark = loadSyncWatermark(uid);
        const mismatchedKeys: SyncTableKey[] = [];

        for (const key of SYNC_TABLE_KEYS) {
          if (!snap.enabledTables.has(key)) continue;
          const serverFp = manifest.tables?.[key]?.fingerprint ?? '0:0000000000000000';
          if (snap.fingerprints[key] !== serverFp) {
            mismatchedKeys.push(key);
          }
        }

        if (mismatchedKeys.length === 0) {
          for (const key of SYNC_TABLE_KEYS) {
            if (!snap.enabledTables.has(key)) continue;
            const nextMap = new Map<string, string>();
            for (const entry of snap.tables[key].values()) {
              nextMap.set(entry.id, entry.rowHash);
            }
            sessionHashesRef.current[key] = nextMap;
          }
          bootstrappedUidRef.current = uid;
          persistWatermark();
          return;
        }

        const diffRequest: Partial<Record<SyncTableKey, Array<{ id: string; rowHash: string }>>> =
          {};
        for (const key of mismatchedKeys) {
          diffRequest[key] = Array.from(snap.tables[key].values()).map((entry) => ({
            id: entry.id,
            rowHash: entry.rowHash,
          }));
        }

        const diffRes = await fetchSyncDiff(user, diffRequest);
        if (!diffRes?.ok) return;

        const upserts: Partial<Record<SyncTableKey, Record<string, unknown>[]>> = {};
        const toHydrate: Partial<Record<SyncTableKey, Record<string, unknown>[]>> = {};

        for (const key of mismatchedKeys) {
          const tableDiff = diffRes.diff?.[key];
          if (!tableDiff) continue;
          const clientTable = snap.tables[key];
          const prevWatermarkTable = watermark.hashes?.[key] || {};

          for (const missingId of tableDiff.missingOnServerIds || []) {
            const clientEntry = clientTable.get(missingId);
            if (!clientEntry) continue;
            upserts[key] = upserts[key] || [];
            upserts[key]!.push(clientEntry.normalized);
          }

          for (const mismatch of tableDiff.mismatchedRows || []) {
            const clientEntry = clientTable.get(mismatch.id);
            if (!clientEntry) continue;
            const lastSyncedHash = prevWatermarkTable[mismatch.id];
            const clientChangedLocally =
              Boolean(lastSyncedHash) && lastSyncedHash !== clientEntry.rowHash;

            if (clientChangedLocally) {
              upserts[key] = upserts[key] || [];
              upserts[key]!.push(clientEntry.normalized);
            } else if (
              clientEntry.updatedMs > 0 &&
              mismatch.serverUpdatedMs > clientEntry.updatedMs + 2000
            ) {
              toHydrate[key] = toHydrate[key] || [];
              toHydrate[key]!.push(mismatch.serverRow);
            } else if (
              lastSyncedHash === clientEntry.rowHash &&
              mismatch.serverUpdatedMs > 0
            ) {
              toHydrate[key] = toHydrate[key] || [];
              toHydrate[key]!.push(mismatch.serverRow);
            } else {
              upserts[key] = upserts[key] || [];
              upserts[key]!.push(clientEntry.normalized);
            }
          }

          if (Array.isArray(tableDiff.pullRows) && tableDiff.pullRows.length > 0) {
            toHydrate[key] = [...(toHydrate[key] || []), ...tableDiff.pullRows];
          }
        }

        // Seed session map with current snapshot before hydration/push
        for (const key of SYNC_TABLE_KEYS) {
          if (!snap.enabledTables.has(key)) continue;
          const nextMap = new Map<string, string>();
          for (const entry of snap.tables[key].values()) {
            nextMap.set(entry.id, entry.rowHash);
          }
          sessionHashesRef.current[key] = nextMap;
        }

        if (Object.keys(upserts).length > 0) {
          const pushRes = await pushSyncBatches(user, upserts, {});
          for (const [k, syncedMap] of Object.entries(pushRes.synced)) {
            if (!syncedMap) continue;
            const tableKey = k as SyncTableKey;
            const target = sessionHashesRef.current[tableKey] || new Map<string, string>();
            for (const [id, hash] of Object.entries(syncedMap)) {
              target.set(id, hash);
            }
            sessionHashesRef.current[tableKey] = target;
          }
        }

        if (Object.keys(toHydrate).length > 0) {
          const hydratedMap = await hydrateServerRowsToFirestore({
            callerUid: uid,
            isAdmin,
            hasPerm,
            pulledByTable: toHydrate,
          });
          for (const [k, map] of Object.entries(hydratedMap)) {
            if (!map) continue;
            const tableKey = k as SyncTableKey;
            const target = sessionHashesRef.current[tableKey] || new Map<string, string>();
            for (const [id, hash] of Object.entries(map)) {
              target.set(id, hash);
            }
            sessionHashesRef.current[tableKey] = target;
          }
        }

        bootstrappedUidRef.current = uid;
        persistWatermark();
      } catch (err) {
        console.warn('Background PostgreSQL reconcile warning:', err);
      } finally {
        inFlightRef.current = false;
        if (pendingDeltaRef.current) {
          pendingDeltaRef.current = false;
          window.setTimeout(() => {
            void runDeltaPush();
          }, 500);
        }
      }
    };

    const runDeltaPush = async () => {
      const snap = snapshotRef.current;
      if (!snap || bootstrappedUidRef.current !== uid) return;
      if (inFlightRef.current) {
        pendingDeltaRef.current = true;
        return;
      }

      const upserts: Partial<Record<SyncTableKey, Record<string, unknown>[]>> = {};
      const deletes: Partial<Record<SyncTableKey, string[]>> = {};

      for (const key of SYNC_TABLE_KEYS) {
        if (!snap.enabledTables.has(key)) continue;
        const currMap = snap.tables[key];
        const prevMap = sessionHashesRef.current[key] || new Map<string, string>();

        for (const [id, entry] of currMap.entries()) {
          if (prevMap.get(id) !== entry.rowHash) {
            upserts[key] = upserts[key] || [];
            upserts[key]!.push(entry.normalized);
          }
        }

        if (key !== 'workspaceSettings' && prevMap.size > 0) {
          for (const prevId of prevMap.keys()) {
            if (!currMap.has(prevId)) {
              if (key === 'users' && prevId === uid) continue;
              deletes[key] = deletes[key] || [];
              deletes[key]!.push(prevId);
            }
          }
        }
      }

      if (Object.keys(upserts).length === 0 && Object.keys(deletes).length === 0) {
        return;
      }

      inFlightRef.current = true;
      try {
        const res = await pushSyncBatches(user, upserts, deletes);
        for (const [k, syncedMap] of Object.entries(res.synced)) {
          if (!syncedMap) continue;
          const tableKey = k as SyncTableKey;
          const target = sessionHashesRef.current[tableKey] || new Map<string, string>();
          for (const [id, hash] of Object.entries(syncedMap)) {
            target.set(id, hash);
          }
          sessionHashesRef.current[tableKey] = target;
        }
        for (const [k, deletedIds] of Object.entries(res.deleted)) {
          if (!deletedIds) continue;
          const tableKey = k as SyncTableKey;
          const target = sessionHashesRef.current[tableKey];
          if (!target) continue;
          for (const id of deletedIds) {
            target.delete(id);
          }
        }
        persistWatermark();
      } catch (err) {
        console.warn('Background PostgreSQL delta push warning:', err);
      } finally {
        inFlightRef.current = false;
        if (pendingDeltaRef.current) {
          pendingDeltaRef.current = false;
          window.setTimeout(() => {
            void runDeltaPush();
          }, 500);
        }
      }
    };

    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }

    if (bootstrappedUidRef.current !== uid) {
      debounceTimerRef.current = window.setTimeout(() => {
        void runReconcile();
      }, BOOTSTRAP_SETTLE_MS);
    } else {
      debounceTimerRef.current = window.setTimeout(() => {
        void runDeltaPush();
      }, MUTATION_DEBOUNCE_MS);
    }

    const handleVisibilityOrOnline = () => {
      if (document.visibilityState !== 'visible') return;
      if (bootstrappedUidRef.current !== uid) return;
      if (Date.now() - lastManifestAtRef.current < MANIFEST_REFRESH_INTERVAL_MS) return;
      void runReconcile();
    };

    document.addEventListener('visibilitychange', handleVisibilityOrOnline);
    window.addEventListener('online', handleVisibilityOrOnline);

    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      document.removeEventListener('visibilitychange', handleVisibilityOrOnline);
      window.removeEventListener('online', handleVisibilityOrOnline);
    };
  }, [
    authReady,
    firebaseUser,
    isActiveMember,
    isAdmin,
    hasPerm,
    data,
    account,
    staffList,
    workspaceMeta,
  ]);
}

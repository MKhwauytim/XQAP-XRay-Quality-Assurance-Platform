import { useEffect, useState } from "react";

import type { AdhocIndexEntry } from "../../data/adhocImport/adhocImportModel";
import { loadAdhocImportIndex } from "../../data/adhocImport/adhocImportStorage";
import { getAdhocScope, isolatedImportsOf, setAdhocScope } from "../../data/month/adhocScope";
import { subscribeToDataRefresh } from "../../data/workspace/dataRefreshSignal";
import { useWorkspace } from "../../data/workspace/useWorkspace";
import type { DirectoryHandleLike } from "../../data/storage/fileSystemAccess";
import { logError } from "../../data/storage/errorLogger";

/**
 * The isolated imports the month selector offers, re-read on every data
 * refresh so a new import shows up without a reload. A picked import that is
 * no longer listed (another workspace, or the import was removed) is dropped,
 * so a view is never left filtering to rows that do not exist.
 */
export function useIsolatedImports(): AdhocIndexEntry[] {
  const { directoryHandle } = useWorkspace();
  // Tagged with the handle it was read from, so a closed or switched
  // workspace shows nothing until its own read lands.
  const [loaded, setLoaded] = useState<{ from: DirectoryHandleLike; imports: AdhocIndexEntry[] } | null>(null);

  useEffect(() => {
    if (!directoryHandle) {
      setAdhocScope(null);
      return;
    }
    let cancelled = false;
    const load = () => {
      loadAdhocImportIndex(directoryHandle)
        .then((index) => {
          if (cancelled) return;
          const isolated = isolatedImportsOf(index);
          setLoaded({ from: directoryHandle, imports: isolated });
          const picked = getAdhocScope();
          if (picked && !isolated.some((entry) => entry.importId === picked)) setAdhocScope(null);
        })
        .catch((err) => logError("globalMonthSelector:loadIsolatedImports", err));
    };
    load();
    const unsubscribe = subscribeToDataRefresh(load);
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [directoryHandle]);

  return loaded && loaded.from === directoryHandle ? loaded.imports : NO_IMPORTS;
}

const NO_IMPORTS: AdhocIndexEntry[] = [];

import { useCallback, useEffect, useState } from "react";
import { getServerInfo, getVersionStatus } from "../api.js";
import { VERSION_POLL_MS } from "../utils/constants.js";
import {
  readDismissedUpdate,
  writeDismissedUpdate,
} from "../utils/storage.js";

export function useVersionPolling() {
  const [version, setVersion] = useState(null);
  const [serverInfo, setServerInfo] = useState(null);
  const [dismissedUpdate, setDismissedUpdate] = useState(readDismissedUpdate);

  const refreshServerInfo = useCallback(async () => {
    try {
      const nextServer = await getServerInfo();
      setServerInfo(nextServer);
      return nextServer;
    } catch (error) {
      if (error?.status !== 404) {
        console.warn("server status check failed:", error);
      }
      setServerInfo(null);
      return null;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer = 0;

    const loadVersion = async () => {
      try {
        const next = await getVersionStatus();
        if (!cancelled) setVersion(next);
      } catch (error) {
        console.warn("version check failed:", error);
      }
      try {
        const nextServer = await getServerInfo();
        if (!cancelled) setServerInfo(nextServer);
      } catch (error) {
        if (error?.status !== 404) {
          console.warn("server status check failed:", error);
        }
        if (!cancelled) setServerInfo(null);
      }
      if (!cancelled) {
        timer = window.setTimeout(loadVersion, VERSION_POLL_MS);
      }
    };

    loadVersion();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  const visibleUpdate =
    version?.update_available &&
    version.latest &&
    version.latest !== dismissedUpdate
      ? version
      : null;

  const dismissUpdate = useCallback(() => {
    if (!version?.latest) return;
    writeDismissedUpdate(version.latest);
    setDismissedUpdate(version.latest);
  }, [version]);

  return { version, serverInfo, refreshServerInfo, visibleUpdate, dismissUpdate };
}

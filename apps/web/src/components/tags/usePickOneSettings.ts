import { useCallback, useEffect, useState } from "react";
import {
  categoryKey,
  loadPickOne,
  PICK_ONE_STORAGE_KEY,
  savePickOne,
  type PickOneOverrides,
} from "./tagGroupCategories";

function browserStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}

export function usePickOneSettings() {
  const [settings, setSettings] = useState<PickOneOverrides>(() => loadPickOne(browserStorage()));

  useEffect(() => {
    const reload = (event: StorageEvent) => {
      if (event.key === PICK_ONE_STORAGE_KEY || event.key === null) {
        setSettings(loadPickOne(browserStorage()));
      }
    };
    window.addEventListener("storage", reload);
    return () => window.removeEventListener("storage", reload);
  }, []);

  const isPickOne = useCallback((category: string) => settings[categoryKey(category)] ?? false, [settings]);
  const setPickOne = useCallback((category: string, value: boolean) => {
    setSettings((current) => {
      const next = { ...current, [categoryKey(category)]: value };
      savePickOne(browserStorage(), next);
      return next;
    });
  }, []);
  const dropCategory = useCallback((category: string) => {
    setSettings((current) => {
      const next = { ...current };
      delete next[categoryKey(category)];
      savePickOne(browserStorage(), next);
      return next;
    });
  }, []);

  return { isPickOne, setPickOne, dropCategory };
}

import { useState } from "react";

export function useGalleryBatchSelection() {
  const [selectMode, setSelectMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  function clearSelection() {
    setSelectedKeys(new Set());
  }

  function toggleKey(key: string) {
    setSelectedKeys(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  function replaceSelection(keys: Iterable<string>) {
    setSelectedKeys(new Set(keys));
  }

  return { selectMode, setSelectMode, selectedKeys, setSelectedKeys, clearSelection, toggleKey, replaceSelection };
}

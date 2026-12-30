import { useEffect, useState, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

export type OrderType = "delivery" | "pickup";

// iOS only: one choice shared by the home screen and checkout, and kept across launches.
// Other platforms keep their own per-screen state, exactly as before.
const STORAGE_KEY = "rawabi_order_type";

let shared: OrderType | null = null;
const listeners = new Set<() => void>();

function publish(next: OrderType) {
  shared = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => shared;

export function useOrderType(): [OrderType, (next: OrderType) => void] {
  const [local, setLocal] = useState<OrderType>("delivery");
  const saved = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (Platform.OS !== "ios" || shared !== null) return;
    AsyncStorage.getItem(STORAGE_KEY)
      .then((value) => {
        // A tap made while loading wins over the stored value
        if (shared === null && (value === "pickup" || value === "delivery")) publish(value);
      })
      .catch(() => {});
  }, []);

  if (Platform.OS !== "ios") return [local, setLocal];

  const setShared = (next: OrderType) => {
    publish(next);
    AsyncStorage.setItem(STORAGE_KEY, next).catch(() => {});
  };
  return [saved ?? "delivery", setShared];
}

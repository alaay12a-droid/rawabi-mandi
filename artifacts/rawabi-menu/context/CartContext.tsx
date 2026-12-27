import React, { createContext, useContext, useState, useCallback, useMemo, useRef } from "react";
import type { MenuItem } from "@/constants/menu";
import { addOrMergeCartLine, createCartKey, getCartUnitPrice } from "@/utils/cartPricing";
import { decrementItemLines, findSingleLineKey, incrementLine } from "@/utils/cartQuantity";

export { createCartKey, getCartUnitPrice } from "@/utils/cartPricing";

export interface CartCustomization {
  size?: string;
  riceType?: string;
  addon?: string;
  extraPrice?: number;
  variantId?: string;
  variantName?: string;
  variantPrice?: number;
  unitPrice?: number;
  selectedOptions?: { groupName: string; choice: string }[];
}

export interface CartItem {
  cartKey: string;
  item: MenuItem;
  quantity: number;
  unitPrice: number;
  customization?: CartCustomization;
}

interface CartActions {
  addItem: (item: MenuItem, qty?: number, customization?: CartCustomization, unitPrice?: number) => void;
  removeItem: (itemId: string) => void;
  updateQuantity: (itemId: string, quantity: number) => void;
  /** Lowers the total quantity of a menu item by one (works for items on several cart lines). */
  decrementItem: (itemId: string) => void;
  /** Raises the item's only cart line by one. Returns false when it has none or several lines. */
  incrementSingleLine: (itemId: string) => boolean;
  clearCart: () => void;
}

interface CartState {
  items: CartItem[];
  totalItems: number;
  totalPrice: number;
}

const CartActionsContext = createContext<CartActions | undefined>(undefined);
const CartStateContext = createContext<CartState | undefined>(undefined);

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);

  const addItem = useCallback((item: MenuItem, qty: number = 1, customization?: CartCustomization, unitPrice?: number) => {
    setItems((prev) => addOrMergeCartLine(prev, item, qty, customization, unitPrice));
  }, []);

  const removeItem = useCallback((cartKey: string) => {
    setItems((prev) => {
      const exactMatch = prev.some((c) => c.cartKey === cartKey);
      if (exactMatch) return prev.filter((c) => c.cartKey !== cartKey);

      const matchingItems = prev.filter((c) => c.item.id === cartKey);
      if (matchingItems.length === 1) {
        return prev.filter((c) => c.cartKey !== matchingItems[0].cartKey);
      }
      return prev;
    });
  }, []);

  const updateQuantity = useCallback((cartKey: string, quantity: number) => {
    setItems((prev) => {
      const exactMatch = prev.find((c) => c.cartKey === cartKey);
      const matchingItems = exactMatch ? [] : prev.filter((c) => c.item.id === cartKey);
      const targetKey = exactMatch?.cartKey ?? (matchingItems.length === 1 ? matchingItems[0].cartKey : null);
      if (!targetKey) return prev;

      if (quantity <= 0) return prev.filter((c) => c.cartKey !== targetKey);
      return prev.map((c) => (c.cartKey === targetKey ? { ...c, quantity } : c));
    });
  }, []);

  const clearCart = useCallback(() => setItems([]), []);

  // Read the latest lines without subscribing menu cards to the cart state.
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const decrementItem = useCallback((itemId: string) => {
    setItems((prev) => decrementItemLines(prev, itemId));
  }, []);

  const incrementSingleLine = useCallback((itemId: string) => {
    const cartKey = findSingleLineKey(itemsRef.current, itemId);
    if (cartKey === null) return false;
    setItems((prev) => incrementLine(prev, cartKey));
    return true;
  }, []);

  const actions = useMemo<CartActions>(
    () => ({ addItem, removeItem, updateQuantity, decrementItem, incrementSingleLine, clearCart }),
    [addItem, removeItem, updateQuantity, decrementItem, incrementSingleLine, clearCart]
  );

  const totalItems = useMemo(() => items.reduce((s, c) => s + c.quantity, 0), [items]);
  const totalPrice = useMemo(
    () => items.reduce((s, c) => s + getCartUnitPrice(c.item, c.customization, c.unitPrice) * c.quantity, 0),
    [items]
  );

  const state = useMemo<CartState>(
    () => ({ items, totalItems, totalPrice }),
    [items, totalItems, totalPrice]
  );

  return (
    <CartActionsContext.Provider value={actions}>
      <CartStateContext.Provider value={state}>
        {children}
      </CartStateContext.Provider>
    </CartActionsContext.Provider>
  );
}

export function useCartActions(): CartActions {
  const ctx = useContext(CartActionsContext);
  if (!ctx) throw new Error("useCartActions must be used within CartProvider");
  return ctx;
}

export function useCartState(): CartState {
  const ctx = useContext(CartStateContext);
  if (!ctx) throw new Error("useCartState must be used within CartProvider");
  return ctx;
}

export function useCart(): CartActions & CartState {
  return { ...useCartActions(), ...useCartState() };
}

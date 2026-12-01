"use client";

import Link from "next/link";
import type { KeyboardEvent } from "react";
import { cn } from "@/lib/utils";

export interface SnUnderlineTabItem<K extends string = string> {
  key: K;
  label: string;
  href?: string;
  badge?: number | string | null;
}

export interface SnUnderlineTabsProps<K extends string = string> {
  items: readonly SnUnderlineTabItem<K>[];
  activeKey: K;
  onSelect?: (key: K) => void;
  ariaLabel: string;
  className?: string;
}

/**
 * Bilah tab horizontal tipis bergaris bawah gaya halaman riset Pluang dengan warna Tampilan A.
 * Mendukung navigasi URL (`href` dengan `<Link prefetch={false}>`) maupun tombol interaktif (`onSelect`).
 */
export function SnUnderlineTabs<K extends string = string>({
  items,
  activeKey,
  onSelect,
  ariaLabel,
  className,
}: SnUnderlineTabsProps<K>) {
  const isButtonMode = items.every((item) => !item.href) && Boolean(onSelect);

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (!onSelect || items.length < 2) return;
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % items.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = items.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    onSelect(items[nextIndex].key);
    const tabs = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('button[role="tab"]');
    tabs?.[nextIndex]?.focus();
  };

  const renderBadge = (badge: number | string | null | undefined, isActive: boolean) => {
    if (badge === null || badge === undefined || badge === "") return null;
    const text = typeof badge === "number" ? badge.toLocaleString("id-ID") : badge;
    return (
      <span
        className={cn(
          "rounded-full px-1.5 py-0.5 text-[11px] font-bold leading-none tabular-nums",
          isActive ? "bg-lemon text-navy-900" : "bg-cream-200 text-navy-700",
        )}
      >
        {text}
      </span>
    );
  };

  const tabClass = (isActive: boolean) =>
    cn(
      "-mb-px inline-flex shrink-0 items-center gap-1.5 border-b-[3px] pb-2.5 pt-1 text-[13px] transition-colors whitespace-nowrap",
      isActive
        ? "border-navy-900 font-semibold text-navy-900"
        : "border-transparent font-medium text-navy-500 hover:border-cream-300 hover:text-navy-800",
    );

  const inner = (
    <div
      role={isButtonMode ? "tablist" : undefined}
      aria-label={isButtonMode ? ariaLabel : undefined}
      className={cn(
        "flex min-w-0 max-w-full items-center gap-3.5 overflow-x-auto no-scrollbar border-b border-cream-300 whitespace-nowrap sm:gap-4",
        className,
      )}
    >
      {items.map((item, idx) => {
        const isActive = item.key === activeKey;
        if (item.href) {
          return (
            <Link
              key={item.key}
              href={item.href}
              prefetch={false}
              aria-current={isActive ? "page" : undefined}
              className={tabClass(isActive)}
            >
              <span>{item.label}</span>
              {renderBadge(item.badge, isActive)}
            </Link>
          );
        }
        return (
          <button
            key={item.key}
            type="button"
            role={isButtonMode ? "tab" : undefined}
            aria-selected={isButtonMode ? isActive : undefined}
            aria-pressed={isButtonMode ? undefined : isActive}
            tabIndex={isButtonMode ? (isActive ? 0 : -1) : 0}
            onClick={() => onSelect?.(item.key)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
            className={tabClass(isActive)}
          >
            <span>{item.label}</span>
            {renderBadge(item.badge, isActive)}
          </button>
        );
      })}
    </div>
  );

  if (isButtonMode) return inner;
  return <nav aria-label={ariaLabel}>{inner}</nav>;
}

import * as React from "react"
import { useState, useRef, useEffect, useMemo, useCallback } from "react"
import { createPortal } from "react-dom"
import { ChevronDown, Search, X } from "lucide-react"
import { Label } from "./Label"
import { cn } from "@/lib/utils"
import { dsFieldClass, dsFieldErrorClass, dsFieldLabelClass, dsFieldErrorTextClass } from "./field-styles"

export interface SearchableSelectOption {
  value: string
  label: string
  description?: string
}

interface SearchableSelectProps {
  label?: string
  placeholder?: string
  value?: string
  defaultValue?: string
  options: SearchableSelectOption[]
  onChange?: (value: string) => void
  disabled?: boolean
  error?: string
  size?: "default" | "sm"
  className?: string
  "aria-label"?: string
  clearable?: boolean
  // Form usage (e.g. an Astro island inside a GET form): renders a hidden input
  // with this name, and optionally submits the enclosing form on every change.
  name?: string
  submitOnChange?: boolean
}

interface PanelPosition {
  left: number
  width: number
  top?: number
  bottom?: number
  maxHeight: number
}

const VIEWPORT_MARGIN = 8
const PANEL_GAP = 4
const PANEL_MAX_HEIGHT = 320
const PANEL_MIN_WIDTH = 260

export function SearchableSelect({
  label,
  placeholder = "Select...",
  value: controlledValue,
  defaultValue = "",
  options,
  onChange,
  disabled = false,
  error,
  size = "default",
  className,
  "aria-label": ariaLabel,
  clearable = true,
  name,
  submitOnChange = false,
}: SearchableSelectProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [search, setSearch] = useState("")
  const [active, setActive] = useState(0)
  const [pos, setPos] = useState<PanelPosition | null>(null)
  const [innerValue, setInnerValue] = useState(defaultValue)
  const value = controlledValue ?? innerValue
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const hiddenRef = useRef<HTMLInputElement>(null)

  const selectedOption = options.find(o => o.value === value)

  const filtered = useMemo(() => {
    if (!search) return options
    const q = search.toLowerCase()
    return options.filter(
      o => o.label.toLowerCase().includes(q) || o.description?.toLowerCase().includes(q)
    )
  }, [options, search])

  // Render the panel in a body portal with fixed positioning so it escapes any
  // scroll container (e.g. the Dialog's overflow-y-auto body) instead of growing it.
  const computePosition = useCallback(() => {
    const el = triggerRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom - VIEWPORT_MARGIN
    const spaceAbove = rect.top - VIEWPORT_MARGIN
    const openUp = spaceBelow < Math.min(PANEL_MAX_HEIGHT, 200) && spaceAbove > spaceBelow
    const available = (openUp ? spaceAbove : spaceBelow) - PANEL_GAP
    const viewportWidth = window.innerWidth - VIEWPORT_MARGIN * 2
    const width = Math.min(viewportWidth, Math.max(rect.width, PANEL_MIN_WIDTH))
    const left = Math.max(VIEWPORT_MARGIN, Math.min(rect.left, window.innerWidth - VIEWPORT_MARGIN - width))
    setPos({
      left,
      width,
      top: openUp ? undefined : rect.bottom + PANEL_GAP,
      bottom: openUp ? window.innerHeight - rect.top + PANEL_GAP : undefined,
      maxHeight: Math.max(160, Math.min(PANEL_MAX_HEIGHT, available)),
    })
  }, [])

  useEffect(() => {
    if (!isOpen) return
    computePosition()
    const onReflow = () => computePosition()
    window.addEventListener("resize", onReflow)
    window.addEventListener("scroll", onReflow, true)
    return () => {
      window.removeEventListener("resize", onReflow)
      window.removeEventListener("scroll", onReflow, true)
    }
  }, [isOpen, computePosition])

  const close = useCallback(() => {
    setIsOpen(false)
    setSearch("")
  }, [])

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as Node
      if (containerRef.current?.contains(target)) return
      if (panelRef.current?.contains(target)) return
      close()
    }
    document.addEventListener("mousedown", handler)
    return () => document.removeEventListener("mousedown", handler)
  }, [close])

  // The panel is portaled out of the Dialog's focus scope; Radix would otherwise
  // yank focus back to the dialog on focusin/out. Intercept in the capture phase
  // (before Radix's bubble-phase document listeners) for events touching the panel.
  useEffect(() => {
    if (!isOpen) return
    const guard = (e: FocusEvent) => {
      const panel = panelRef.current
      if (!panel) return
      const t = e.target as Node | null
      const rt = e.relatedTarget as Node | null
      if ((t && panel.contains(t)) || (rt && panel.contains(rt))) {
        e.stopImmediatePropagation()
      }
    }
    document.addEventListener("focusin", guard, true)
    document.addEventListener("focusout", guard, true)
    return () => {
      document.removeEventListener("focusin", guard, true)
      document.removeEventListener("focusout", guard, true)
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    const idx = filtered.findIndex(o => o.value === value)
    setActive(idx >= 0 ? idx : 0)
    // Only reset the highlight when the list changes, not while navigating.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, filtered])

  useEffect(() => {
    if (!isOpen) return
    const row = listRef.current?.children[active] as HTMLElement | undefined
    row?.scrollIntoView({ block: "nearest" })
  }, [active, isOpen])

  const commit = (val: string) => {
    if (controlledValue === undefined) setInnerValue(val)
    if (hiddenRef.current) hiddenRef.current.value = val
    onChange?.(val)
    if (submitOnChange && val !== value) {
      const form = triggerRef.current?.closest("form")
      if (form) {
        if (typeof form.requestSubmit === "function") form.requestSubmit()
        else form.submit()
      }
    }
  }

  const handleSelect = (val: string) => {
    commit(val)
    close()
    triggerRef.current?.focus()
  }

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation()
    commit("")
    setSearch("")
  }

  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault()
      close()
      triggerRef.current?.focus()
    } else if (e.key === "ArrowDown") {
      e.preventDefault()
      setActive(i => Math.min(filtered.length - 1, i + 1))
    } else if (e.key === "ArrowUp") {
      e.preventDefault()
      setActive(i => Math.max(0, i - 1))
    } else if (e.key === "Enter") {
      e.preventDefault()
      const option = filtered[active] ?? filtered[0]
      if (option) handleSelect(option.value)
    } else if (e.key === "Tab") {
      close()
    }
  }

  const selectId = label?.toLowerCase().replace(/\s+/g, "-")
  const showClear = clearable && value && !disabled

  return (
    <div className={cn("w-full min-w-0", className)} ref={containerRef}>
      {label && (
        <Label htmlFor={selectId} className={dsFieldLabelClass}>
          {label}
        </Label>
      )}
      {name && <input ref={hiddenRef} type="hidden" name={name} value={value} />}
      <button
        id={selectId}
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        title={selectedOption?.label}
        onClick={() => { if (!disabled) setIsOpen(!isOpen) }}
        onKeyDown={e => {
          if (!isOpen && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault()
            setIsOpen(true)
          }
        }}
        className={cn(
          dsFieldClass,
          "min-w-0 overflow-hidden items-center justify-between text-left",
          size === "sm" && "h-8 px-2.5 text-[13px]",
          error && dsFieldErrorClass,
          isOpen && "border-ds-accent ring-2 ring-ds-accent/25"
        )}
      >
        <span className={cn("truncate min-w-0", !selectedOption && "text-ds-faint")}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <span className="flex items-center gap-1 ml-2 shrink-0">
          {showClear && (
            <X className="h-4 w-4 text-ds-muted hover:text-ds-ink" onClick={handleClear} />
          )}
          <ChevronDown className={cn("h-4 w-4 text-ds-muted transition-transform", isOpen && "rotate-180")} />
        </span>
      </button>

      {isOpen && pos && typeof document !== "undefined" &&
        createPortal(
          <div
            ref={panelRef}
            className="fixed z-[1000] pointer-events-auto flex flex-col rounded-[8px] border border-ds-line bg-ds-card shadow-lg overflow-hidden"
            style={{
              left: pos.left,
              width: pos.width,
              top: pos.top,
              bottom: pos.bottom,
              maxHeight: pos.maxHeight,
            }}
          >
            <div className="flex items-center gap-2 px-3 py-2 border-b border-ds-line shrink-0">
              <Search className="h-4 w-4 text-ds-muted shrink-0" />
              <input
                type="text"
                autoFocus
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search..."
                aria-label="Search options"
                className="w-full bg-transparent text-sm text-ds-ink outline-none placeholder:text-ds-faint"
                onKeyDown={onSearchKeyDown}
              />
            </div>
            <div ref={listRef} role="listbox" className="flex-1 min-h-0 overflow-y-auto p-1">
              {filtered.length === 0 ? (
                <div className="px-3 py-4 text-sm text-ds-muted text-center">
                  No results found
                </div>
              ) : (
                filtered.map((option, i) => (
                  <button
                    key={option.value}
                    type="button"
                    role="option"
                    aria-selected={option.value === value}
                    title={option.label}
                    onClick={() => handleSelect(option.value)}
                    onMouseMove={() => setActive(i)}
                    className={cn(
                      "flex flex-col w-full min-w-0 text-left rounded-[5px] px-3 py-2 text-sm cursor-pointer transition-colors text-ds-ink",
                      i === active && "bg-ds-surface2",
                      option.value === value && "font-medium"
                    )}
                  >
                    <span className="truncate w-full">{option.label}</span>
                    {option.description && (
                      <span className="text-xs text-ds-muted truncate w-full">{option.description}</span>
                    )}
                  </button>
                ))
              )}
            </div>
          </div>,
          document.body
        )}

      {error && <p className={dsFieldErrorTextClass}>{error}</p>}
    </div>
  )
}

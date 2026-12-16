import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, X } from 'lucide-react';

export interface SearchDropdownOption {
  value: string;
  label: string;
  sublabel?: string;
  keywords?: string;
  disabled?: boolean;
}

interface SearchDropdownProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: SearchDropdownOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  allowCustom?: boolean;
  searchable?: boolean;
  clearable?: boolean;
  disabled?: boolean;
  required?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  ariaLabel?: string;
}

interface MenuCoords {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  openUpward: boolean;
}

export function SearchDropdown({
  id,
  value,
  onChange,
  options,
  placeholder = 'Pilih opsi...',
  searchPlaceholder = 'Cari...',
  emptyText = 'Tidak ada pilihan yang cocok',
  allowCustom = false,
  searchable,
  clearable = false,
  disabled = false,
  required = false,
  size = 'md',
  className = '',
  ariaLabel,
}: SearchDropdownProps) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const listboxId = `${inputId}-listbox`;

  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const comboInputRef = useRef<HTMLInputElement>(null);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [coords, setCoords] = useState<MenuCoords | null>(null);

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value]
  );

  const showSearchInput = useMemo(() => {
    if (allowCustom) return false;
    if (typeof searchable === 'boolean') return searchable;
    return options.length >= 4;
  }, [allowCustom, searchable, options.length]);

  const filteredOptions = useMemo(() => {
    const raw = (allowCustom ? query : query).trim().toLowerCase();
    if (!raw) return options;
    return options.filter((opt) => {
      const haystack = `${opt.label} ${opt.value} ${opt.sublabel ?? ''} ${opt.keywords ?? ''}`.toLowerCase();
      return haystack.includes(raw);
    });
  }, [options, query, allowCustom]);

  const updatePosition = () => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const spaceBelow = viewportH - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openUpward = spaceBelow < 210 && spaceAbove > spaceBelow;
    const availableSpace = openUpward ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(140, Math.min(280, availableSpace));
    const minWidth = size === 'sm' ? 230 : 200;
    const width = Math.min(viewportW - 16, Math.max(rect.width, minWidth));
    const left = Math.max(8, Math.min(rect.left, viewportW - width - 8));
    const top = openUpward ? rect.top - 6 : rect.bottom + 6;

    setCoords({ top, left, width, maxHeight, openUpward });
  };

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(-1);
      return;
    }

    updatePosition();

    const handleReposition = () => updatePosition();
    window.addEventListener('resize', handleReposition);
    window.addEventListener('scroll', handleReposition, true);

    return () => {
      window.removeEventListener('resize', handleReposition);
      window.removeEventListener('scroll', handleReposition, true);
    };
  }, [open, size]);

  useEffect(() => {
    if (!open) return;
    if (showSearchInput) {
      const t = window.setTimeout(() => searchInputRef.current?.focus(), 10);
      return () => window.clearTimeout(t);
    }
  }, [open, showSearchInput]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        containerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  const handleSelectOption = (opt: SearchDropdownOption) => {
    if (opt.disabled) return;
    onChange(opt.value);
    setQuery('');
    setOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled) return;

    if (!open) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || (!allowCustom && (e.key === 'Enter' || e.key === ' '))) {
        e.preventDefault();
        setOpen(true);
        setActiveIndex(0);
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => {
        if (filteredOptions.length === 0) return -1;
        return prev + 1 >= filteredOptions.length ? 0 : prev + 1;
      });
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => {
        if (filteredOptions.length === 0) return -1;
        return prev <= 0 ? filteredOptions.length - 1 : prev - 1;
      });
      return;
    }

    if (e.key === 'Enter') {
      if (activeIndex >= 0 && activeIndex < filteredOptions.length) {
        e.preventDefault();
        handleSelectOption(filteredOptions[activeIndex]);
      } else if (allowCustom) {
        setOpen(false);
      }
    }
  };

  const sizeClasses =
    size === 'sm'
      ? 'py-1.5 pl-2.5 text-xs rounded-lg'
      : 'py-2 pl-3.5 text-sm rounded-xl';

  const hasClearButton = clearable && Boolean(value) && !disabled;
  const rightPadding = hasClearButton ? 'pr-14' : 'pr-9';

  const portalMenu =
    open && coords && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: coords.width,
              transform: coords.openUpward ? 'translateY(-100%)' : undefined,
            }}
            className="z-[90] bg-white border border-[#CBD9E6] rounded-xl shadow-lg overflow-hidden flex flex-col"
          >
            {showSearchInput && (
              <div className="p-2 border-b border-[#EAF1F7] bg-[#F4F8FB]/70">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    ref={searchInputRef}
                    type="text"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setActiveIndex(0);
                    }}
                    onKeyDown={handleKeyDown}
                    placeholder={searchPlaceholder}
                    className="w-full pl-8 pr-7 py-1.5 text-xs bg-white border border-[#CBD9E6] rounded-lg text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#00A2E8]"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => {
                        setQuery('');
                        searchInputRef.current?.focus();
                      }}
                      aria-label="Hapus pencarian"
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0F172A]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            )}

            <div
              style={{ maxHeight: coords.maxHeight }}
              className="overflow-y-auto py-1 divide-y divide-[#F1F5F9]"
            >
              {filteredOptions.length === 0 ? (
                <div className="px-3.5 py-3 text-xs text-[#64748B] text-center">
                  {allowCustom && value.trim() ? (
                    <span>
                      Tekan Enter untuk gunakan{' '}
                      <strong className="text-[#0F172A]">&ldquo;{value.trim()}&rdquo;</strong>
                    </span>
                  ) : (
                    emptyText
                  )}
                </div>
              ) : (
                filteredOptions.map((opt, idx) => {
                  const isSelected = opt.value === value;
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={`${opt.value}-${idx}`}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      disabled={opt.disabled}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => handleSelectOption(opt)}
                      className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 transition-colors ${
                        opt.disabled
                          ? 'opacity-50 cursor-not-allowed'
                          : isSelected
                            ? 'bg-[#E8F7FE] text-[#0077AD]'
                            : isActive
                              ? 'bg-[#F4F8FB] text-[#0F172A]'
                              : 'text-[#0F172A] hover:bg-[#F4F8FB]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <span
                          className={`block truncate ${
                            size === 'sm' ? 'text-xs' : 'text-sm'
                          } ${isSelected ? 'font-semibold text-[#0077AD]' : 'font-medium text-[#0F172A]'}`}
                        >
                          {opt.label}
                        </span>
                        {opt.sublabel && (
                          <span className="block text-[11px] text-[#64748B] truncate mt-0.5">
                            {opt.sublabel}
                          </span>
                        )}
                      </div>
                      {isSelected && <Check className="w-4 h-4 text-[#00A2E8] shrink-0" />}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      {allowCustom ? (
        <div className="relative flex items-center">
          <input
            ref={comboInputRef}
            id={inputId}
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-controls={open ? listboxId : undefined}
            aria-label={ariaLabel}
            autoComplete="off"
            required={required}
            disabled={disabled}
            value={value}
            onFocus={() => {
              if (!disabled) {
                setQuery('');
                setOpen(true);
              }
            }}
            onClick={() => {
              if (!disabled && !open) {
                setQuery('');
                setOpen(true);
              }
            }}
            onChange={(e) => {
              const next = e.target.value;
              onChange(next);
              setQuery(next);
              if (!open) setOpen(true);
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            className={`w-full ${sizeClasses} ${rightPadding} bg-[#F4F8FB] border border-[#CBD9E6] text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:bg-white focus:border-[#00A2E8] disabled:opacity-60 disabled:cursor-not-allowed`}
          />
          {hasClearButton && (
            <button
              type="button"
              tabIndex={-1}
              onClick={() => {
                onChange('');
                setQuery('');
                comboInputRef.current?.focus();
              }}
              aria-label="Hapus pilihan"
              className="absolute right-8 top-1/2 -translate-y-1/2 p-0.5 text-[#64748B] hover:text-[#0F172A]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            tabIndex={-1}
            disabled={disabled}
            onClick={() => {
              if (disabled) return;
              setQuery('');
              setOpen((prev) => !prev);
              comboInputRef.current?.focus();
            }}
            aria-label="Buka daftar pilihan"
            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-[#64748B] hover:text-[#0F172A] disabled:opacity-50"
          >
            <ChevronDown
              className={`w-4 h-4 transition-transform ${open ? 'rotate-180 text-[#00A2E8]' : ''}`}
            />
          </button>
        </div>
      ) : (
        <div className="relative flex items-center">
          {required && (
            <input
              tabIndex={-1}
              aria-hidden="true"
              value={value}
              required
              onChange={() => {}}
              className="sr-only"
            />
          )}
          <button
            id={inputId}
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-controls={open ? listboxId : undefined}
            aria-label={ariaLabel}
            disabled={disabled}
            onClick={() => !disabled && setOpen((prev) => !prev)}
            onKeyDown={handleKeyDown}
            className={`w-full text-left ${sizeClasses} ${rightPadding} bg-[#F4F8FB] border transition-colors flex items-center justify-between gap-2 focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed ${
              open
                ? 'bg-white border-[#00A2E8]'
                : 'border-[#CBD9E6] hover:border-[#9BB8D3]'
            }`}
          >
            <span
              className={`block truncate ${
                selectedOption ? 'text-[#0F172A] font-medium' : 'text-[#94A3B8]'
              }`}
            >
              {selectedOption ? selectedOption.label : placeholder}
            </span>
          </button>
          {hasClearButton && (
            <button
              type="button"
              tabIndex={-1}
              onClick={(e) => {
                e.stopPropagation();
                onChange('');
              }}
              aria-label="Hapus pilihan"
              className="absolute right-8 top-1/2 -translate-y-1/2 p-0.5 text-[#64748B] hover:text-[#0F172A]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B]">
            <ChevronDown
              className={`w-4 h-4 transition-transform ${open ? 'rotate-180 text-[#00A2E8]' : ''}`}
            />
          </span>
        </div>
      )}
      {portalMenu}
    </div>
  );
}

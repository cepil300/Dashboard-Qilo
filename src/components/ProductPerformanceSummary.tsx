import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowUpDown,
  ArrowUpNarrowWide,
  Award,
  Download,
  Flame,
  ListOrdered,
  Package,
  Search,
  TrendingUp,
  X,
} from 'lucide-react';
import { isMenuAvailable, type BahanBaku, type MenuItem, type ResepMenu, type Transaksi } from '../lib/supabase';
import {
  computeTransaksiFinancials,
  downloadCsv,
  formatNumber,
  formatRupiah,
  parseTransaksiItems,
} from '../utils/format';
import { computeMenuAvailability } from '../utils/menuAvailability';

export interface ProductPerformanceSummaryProps {
  transaksi: Transaksi[];
  menus: MenuItem[];
  resepMenu?: ResepMenu[];
  bahanBaku?: BahanBaku[];
  periodLabel?: string;
  loading?: boolean;
}

interface ProductPerformanceItem {
  key: string;
  nama: string;
  kategori: string;
  qty: number;
  omzetBersih: number;
  totalHpp: number;
  profitBersih: number;
  marginPct: number;
  isZeroHpp: boolean;
  isActive: boolean;
}

type AllMenuSortMode = 'qty_desc' | 'qty_asc' | 'profit_desc' | 'profit_asc';
type AllMenuSalesFilter = 'all' | 'sold' | 'unsold';

function isCompletedTransaction(t: Transaksi): boolean {
  if (t.is_void) return false;
  const raw = t as Transaksi & {
    status?: string | null;
    status_transaksi?: string | null;
    is_hold?: boolean | number | string | null;
  };
  if (raw.is_hold === true || raw.is_hold === 1 || raw.is_hold === '1' || raw.is_hold === 'true') {
    return false;
  }
  const st = (raw.status ?? raw.status_transaksi ?? '').trim().toLowerCase();
  if (
    st &&
    ['void', 'batal', 'cancelled', 'canceled', 'hold', 'pending', 'draft', 'open_bill', 'open'].includes(
      st
    )
  ) {
    return false;
  }
  return true;
}

export function ProductPerformanceSummary({
  transaksi,
  menus,
  resepMenu = [],
  bahanBaku = [],
  periodLabel,
  loading = false,
}: ProductPerformanceSummaryProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [sortMode, setSortMode] = useState<AllMenuSortMode>('qty_desc');
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [salesFilter, setSalesFilter] = useState<AllMenuSalesFilter>('all');

  useEffect(() => {
    if (!modalOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModalOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [modalOpen]);

  const menuLookup = useMemo(() => {
    const byId = new Map<string, MenuItem>();
    const byLocalId = new Map<number, MenuItem>();
    const byName = new Map<string, MenuItem>();
    const currentHppById = new Map<string, number>();

    for (const m of menus) {
      byId.set(m.id, m);
      if (m.cloud_id) byId.set(m.cloud_id, m);
      if (m.local_id !== null && m.local_id !== undefined && m.local_id > 0) {
        byLocalId.set(m.local_id, m);
      }
      const normName = (m.nama || '').trim().toLowerCase();
      if (normName && !byName.has(normName)) {
        byName.set(normName, m);
      }

      const directHpp = Math.max(0, Number(m.hpp ?? m.harga_modal ?? 0));
      const avail = computeMenuAvailability(m, resepMenu, bahanBaku);
      const recipeHpp = Math.max(0, Number(avail.totalHppFromRecipe ?? 0));
      currentHppById.set(m.id, recipeHpp > 0 ? recipeHpp : directHpp);
    }

    return { byId, byLocalId, byName, currentHppById };
  }, [menus, resepMenu, bahanBaku]);

  const { topByQty, topByProfit, allMenuItems, soldCount, unsoldCount } = useMemo(() => {
    const map = new Map<
      string,
      {
        key: string;
        nama: string;
        kategori: string;
        qty: number;
        omzetBersih: number;
        totalHpp: number;
        hasPositiveHpp: boolean;
        isActive: boolean;
      }
    >();
    const matchedMenuIds = new Set<string>();

    for (const trx of transaksi) {
      if (!isCompletedTransaction(trx)) continue;
      const { items } = parseTransaksiItems(trx.items_json);
      if (items.length === 0) continue;

      const fin = computeTransaksiFinancials(trx);
      const rawItemsSubtotalSum = items.reduce((sum, it) => {
        const q = Math.max(0, Number(it.qty ?? 0));
        const sub = Number(it.subtotal ?? it.harga * q);
        return sum + Math.max(0, Number.isFinite(sub) ? sub : 0);
      }, 0);
      const effectiveGrossSubtotal = rawItemsSubtotalSum > 0 ? rawItemsSubtotalSum : fin.subtotal;
      const trxDiskon = Math.max(0, fin.diskon);

      for (const item of items) {
        const qty = Math.max(0, Number(item.qty ?? 0));
        if (qty <= 0) continue;

        const rawItemSub = Math.max(
          0,
          Number.isFinite(Number(item.subtotal)) ? Number(item.subtotal) : Number(item.harga ?? 0) * qty
        );

        const matchedMenu =
          (item.menu_id ? menuLookup.byId.get(item.menu_id) : undefined) ??
          (item.menu_local_id ? menuLookup.byLocalId.get(item.menu_local_id) : undefined) ??
          menuLookup.byName.get(item.nama.trim().toLowerCase());

        if (matchedMenu) {
          matchedMenuIds.add(matchedMenu.id);
        }

        const nama = (matchedMenu?.nama ?? item.nama ?? 'Menu').trim() || 'Menu';
        const kategori = (matchedMenu?.kategori || 'Umum').trim() || 'Umum';
        const groupKey = matchedMenu
          ? `menu:${matchedMenu.id}`
          : item.menu_id?.trim()
            ? `menu-id:${item.menu_id.trim()}`
            : item.menu_local_id
              ? `menu-local:${item.menu_local_id}`
              : `snapshot:${nama.toLowerCase()}`;

        const proportionalDiscount =
          trxDiskon > 0 && effectiveGrossSubtotal > 0
            ? Math.min(rawItemSub, (trxDiskon * rawItemSub) / effectiveGrossSubtotal)
            : 0;
        const netItemRevenue = Math.max(0, rawItemSub - proportionalDiscount);

        const snapshotUnitHpp =
          item.hpp !== undefined && Number.isFinite(Number(item.hpp)) && Number(item.hpp) > 0
            ? Number(item.hpp)
            : 0;
        const fallbackMenuHpp = matchedMenu ? (menuLookup.currentHppById.get(matchedMenu.id) ?? 0) : 0;
        const unitHpp = snapshotUnitHpp > 0 ? snapshotUnitHpp : fallbackMenuHpp;
        const itemTotalHpp = Math.max(0, unitHpp * qty);

        const existing = map.get(groupKey) ?? {
          key: groupKey,
          nama,
          kategori,
          qty: 0,
          omzetBersih: 0,
          totalHpp: 0,
          hasPositiveHpp: false,
          isActive: matchedMenu ? isMenuAvailable(matchedMenu) : true,
        };
        existing.qty += qty;
        existing.omzetBersih += netItemRevenue;
        existing.totalHpp += itemTotalHpp;
        if (unitHpp > 0) existing.hasPositiveHpp = true;
        map.set(groupKey, existing);
      }
    }

    const soldItems: ProductPerformanceItem[] = Array.from(map.values()).map((entry) => {
      const omzetBersih = Math.round(entry.omzetBersih);
      const totalHpp = Math.round(entry.totalHpp);
      const profitBersih = omzetBersih - totalHpp;
      const marginPct = omzetBersih > 0 ? (profitBersih / omzetBersih) * 100 : 0;
      return {
        key: entry.key,
        nama: entry.nama,
        kategori: entry.kategori,
        qty: entry.qty,
        omzetBersih,
        totalHpp,
        profitBersih,
        marginPct,
        isZeroHpp: !entry.hasPositiveHpp || totalHpp === 0,
        isActive: entry.isActive,
      };
    });

    const unsoldItems: ProductPerformanceItem[] = [];
    for (const m of menus) {
      if (matchedMenuIds.has(m.id)) continue;
      const unitHpp = menuLookup.currentHppById.get(m.id) ?? 0;
      unsoldItems.push({
        key: `menu:${m.id}`,
        nama: (m.nama || 'Menu').trim() || 'Menu',
        kategori: (m.kategori || 'Umum').trim() || 'Umum',
        qty: 0,
        omzetBersih: 0,
        totalHpp: 0,
        profitBersih: 0,
        marginPct: 0,
        isZeroHpp: unitHpp <= 0,
        isActive: isMenuAvailable(m),
      });
    }

    const sortedQty = [...soldItems]
      .sort((a, b) => b.qty - a.qty || b.omzetBersih - a.omzetBersih)
      .slice(0, 5);

    const sortedProfit = [...soldItems]
      .sort((a, b) => b.profitBersih - a.profitBersih || b.omzetBersih - a.omzetBersih)
      .slice(0, 5);

    return {
      topByQty: sortedQty,
      topByProfit: sortedProfit,
      allMenuItems: [...soldItems, ...unsoldItems],
      soldCount: soldItems.length,
      unsoldCount: unsoldItems.length,
    };
  }, [transaksi, menus, menuLookup]);

  const categoryOptions = useMemo(() => {
    const set = new Set<string>();
    for (const item of allMenuItems) {
      if (item.kategori) set.add(item.kategori);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'id'));
  }, [allMenuItems]);

  const filteredAndSortedAllMenus = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = allMenuItems.filter((item) => {
      if (salesFilter === 'sold' && item.qty <= 0) return false;
      if (salesFilter === 'unsold' && item.qty > 0) return false;
      if (categoryFilter !== 'ALL' && item.kategori !== categoryFilter) return false;
      if (!q) return true;
      return item.nama.toLowerCase().includes(q) || item.kategori.toLowerCase().includes(q);
    });

    return filtered.sort((a, b) => {
      if (sortMode === 'qty_desc') {
        return (
          b.qty - a.qty ||
          b.omzetBersih - a.omzetBersih ||
          b.profitBersih - a.profitBersih ||
          a.nama.localeCompare(b.nama, 'id')
        );
      }
      if (sortMode === 'qty_asc') {
        return (
          a.qty - b.qty ||
          a.omzetBersih - b.omzetBersih ||
          a.profitBersih - b.profitBersih ||
          a.nama.localeCompare(b.nama, 'id')
        );
      }
      if (sortMode === 'profit_desc') {
        return (
          b.profitBersih - a.profitBersih ||
          b.omzetBersih - a.omzetBersih ||
          b.qty - a.qty ||
          a.nama.localeCompare(b.nama, 'id')
        );
      }
      return (
        a.profitBersih - b.profitBersih ||
        a.omzetBersih - b.omzetBersih ||
        a.qty - b.qty ||
        a.nama.localeCompare(b.nama, 'id')
      );
    });
  }, [allMenuItems, searchQuery, categoryFilter, salesFilter, sortMode]);

  const modalSummary = useMemo(() => {
    let totalQty = 0;
    let totalOmzet = 0;
    let totalHpp = 0;
    let totalProfit = 0;
    let maxModalQty = 0;
    let maxAbsModalProfit = 0;

    for (const item of filteredAndSortedAllMenus) {
      totalQty += item.qty;
      totalOmzet += item.omzetBersih;
      totalHpp += item.totalHpp;
      totalProfit += item.profitBersih;
      if (item.qty > maxModalQty) maxModalQty = item.qty;
      if (Math.abs(item.profitBersih) > maxAbsModalProfit) {
        maxAbsModalProfit = Math.abs(item.profitBersih);
      }
    }

    return { totalQty, totalOmzet, totalHpp, totalProfit, maxModalQty, maxAbsModalProfit };
  }, [filteredAndSortedAllMenus]);

  const openAllMenuModal = (initialSort: AllMenuSortMode) => {
    setSortMode(initialSort);
    setModalOpen(true);
  };

  const handleExportAllMenuCsv = () => {
    if (filteredAndSortedAllMenus.length === 0) return;
    const headers = [
      'Peringkat',
      'Nama Menu',
      'Kategori',
      'Status Menu',
      'Unit Terjual',
      'Omzet Bersih (Rp)',
      'Total HPP (Rp)',
      'Keuntungan Bersih (Rp)',
      'Margin (%)',
    ];
    const rows = filteredAndSortedAllMenus.map((item, idx) => [
      idx + 1,
      item.nama,
      item.kategori,
      item.qty > 0 ? 'Terjual' : 'Belum Terjual',
      item.qty,
      item.omzetBersih,
      item.totalHpp,
      item.profitBersih,
      Number(item.marginPct.toFixed(1)),
    ]);
    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`ringkasan-semua-menu-qilo-${sortMode}-${stamp}.csv`, headers, rows);
  };

  const maxQty = topByQty[0]?.qty ?? 0;
  const maxProfit = Math.max(0, topByProfit[0]?.profitBersih ?? 0);

  return (
    <>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-5">
        {/* Card 1: Produk Terlaris (Top Qty) */}
        <div className="bg-[#F4F8FB] rounded-2xl p-4 sm:p-5 flex flex-col gap-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[#E8F7FE] flex items-center justify-center shrink-0 text-[#00A2E8]">
                <Flame className="w-4.5 h-4.5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-[#0F172A] truncate">Produk Terlaris</h3>
                <p className="text-xs text-[#64748B] truncate">
                  Top 5 unit terjual terbanyak{periodLabel ? ` · ${periodLabel}` : ''}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {topByQty.length > 0 && (
                <span className="px-2 py-0.5 text-[11px] font-semibold bg-[#E8F7FE] text-[#0077AD] rounded-md">
                  Top {topByQty.length}
                </span>
              )}
              {allMenuItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => openAllMenuModal('qty_desc')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-white hover:bg-[#E8F7FE] text-[#0077AD] border border-[#CBEAF9] rounded-lg transition-colors no-print"
                >
                  <ListOrdered className="w-3 h-3" />
                  Semua ({allMenuItems.length})
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <div className="space-y-2.5 animate-pulse">
              <div className="h-24 rounded-xl bg-white" />
              <div className="h-14 rounded-xl bg-white" />
              <div className="h-14 rounded-xl bg-white" />
            </div>
          ) : topByQty.length === 0 ? (
            <div className="bg-white rounded-xl py-10 px-5 text-center flex flex-col items-center justify-center gap-2">
              <div className="w-10 h-10 rounded-full bg-[#F4F8FB] flex items-center justify-center text-[#94A3B8]">
                <Package className="w-5 h-5" />
              </div>
              <p className="text-xs font-semibold text-[#475569]">Belum ada produk terjual</p>
              <p className="text-[11px] text-[#94A3B8]">
                Data produk terlaris muncul setelah ada transaksi selesai pada periode ini.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {/* Rank #1 Highlight */}
              {(() => {
                const first = topByQty[0];
                return (
                  <div className="bg-white rounded-xl p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-bold bg-[#E8F7FE] text-[#0077AD] rounded-md">
                            <Award className="w-3 h-3" />
                            #1 TERLARIS
                          </span>
                          <span className="text-[11px] font-medium text-[#64748B]">
                            {first.kategori}
                          </span>
                          {first.isZeroHpp && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 text-amber-700 rounded">
                              HPP 0
                            </span>
                          )}
                        </div>
                        <p className="text-sm sm:text-base font-bold text-[#0F172A] truncate">
                          {first.nama}
                        </p>
                      </div>

                      <div className="text-right shrink-0">
                        <p className="text-base sm:text-lg font-mono font-bold tabular-nums text-[#0077AD]">
                          {formatNumber(first.qty)} unit
                        </p>
                        <p className="text-xs font-mono tabular-nums text-[#475569]">
                          {formatRupiah(first.omzetBersih)}
                        </p>
                      </div>
                    </div>

                    <div className="h-2 w-full bg-[#EDF4FA] rounded-full overflow-hidden">
                      <div className="h-full bg-[#00A2E8] rounded-full w-full" />
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-[#64748B]">
                      <span>Omzet bersih setelah diskon</span>
                      <span
                        className={`font-mono font-semibold ${
                          first.marginPct >= 0 ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        Margin {first.marginPct.toFixed(1)}%
                      </span>
                    </div>
                  </div>
                );
              })()}

              {/* Ranks #2 - #5 */}
              {topByQty.length > 1 && (
                <div className="space-y-2">
                  {topByQty.slice(1).map((item, idx) => {
                    const pct = maxQty > 0 ? Math.min(100, Math.max(5, (item.qty / maxQty) * 100)) : 0;
                    return (
                      <div key={item.key} className="bg-white rounded-xl px-3.5 py-2.5 space-y-1.5">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-6 h-6 rounded-lg bg-[#F4F8FB] text-[#475569] text-xs font-mono font-bold flex items-center justify-center shrink-0">
                              #{idx + 2}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-xs sm:text-sm font-semibold text-[#0F172A] truncate">
                                  {item.nama}
                                </span>
                                {item.isZeroHpp && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 text-amber-700 rounded shrink-0">
                                    HPP 0
                                  </span>
                                )}
                              </div>
                              <span className="text-[11px] text-[#64748B] block truncate">
                                {item.kategori} · Margin {item.marginPct.toFixed(1)}%
                              </span>
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            <span className="text-xs sm:text-sm font-mono font-bold tabular-nums text-[#0077AD] block">
                              {formatNumber(item.qty)} unit
                            </span>
                            <span className="text-[11px] font-mono tabular-nums text-[#64748B] block">
                              {formatRupiah(item.omzetBersih)}
                            </span>
                          </div>
                        </div>

                        <div className="h-1.5 w-full bg-[#EDF4FA] rounded-full overflow-hidden">
                          <div
                            className="h-full bg-[#00A2E8]/80 rounded-full transition-all duration-300"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {!loading && allMenuItems.length > 0 && (
            <button
              type="button"
              onClick={() => openAllMenuModal('qty_desc')}
              className="mt-auto w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-semibold text-[#0077AD] bg-white hover:bg-[#E8F7FE] border border-[#CBEAF9] rounded-xl transition-colors no-print"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
              Lihat Semua Menu (Terlaris → Paling Tidak Laris)
            </button>
          )}
        </div>

        {/* Card 2: Keuntungan Bersih Terbanyak (Top Net Profit) */}
        <div className="bg-[#F4F8FB] rounded-2xl p-4 sm:p-5 flex flex-col gap-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-emerald-50 flex items-center justify-center shrink-0 text-emerald-600">
                <TrendingUp className="w-4.5 h-4.5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-[#0F172A] truncate">
                  Keuntungan Bersih Terbanyak
                </h3>
                <p className="text-xs text-[#64748B] truncate">
                  Top 5 profit bersih setelah diskon &amp; HPP
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {topByProfit.length > 0 && (
                <span className="px-2 py-0.5 text-[11px] font-semibold bg-emerald-50 text-emerald-700 rounded-md">
                  Top {topByProfit.length}
                </span>
              )}
              {allMenuItems.length > 0 && (
                <button
                  type="button"
                  onClick={() => openAllMenuModal('profit_desc')}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg transition-colors no-print"
                >
                  <ListOrdered className="w-3 h-3" />
                  Semua ({allMenuItems.length})
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <div className="space-y-2.5 animate-pulse">
              <div className="h-24 rounded-xl bg-white" />
              <div className="h-14 rounded-xl bg-white" />
              <div className="h-14 rounded-xl bg-white" />
            </div>
          ) : topByProfit.length === 0 ? (
            <div className="bg-white rounded-xl py-10 px-5 text-center flex flex-col items-center justify-center gap-2">
              <div className="w-10 h-10 rounded-full bg-[#F4F8FB] flex items-center justify-center text-[#94A3B8]">
                <TrendingUp className="w-5 h-5" />
              </div>
              <p className="text-xs font-semibold text-[#475569]">Belum ada data keuntungan produk</p>
              <p className="text-[11px] text-[#94A3B8]">
                Peringkat margin dan profit bersih produk akan tampil otomatis saat ada penjualan.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {/* Rank #1 Highlight */}
              {(() => {
                const first = topByProfit[0];
                return (
                  <div className="bg-white rounded-xl p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-bold bg-emerald-50 text-emerald-700 rounded-md">
                            <Award className="w-3 h-3" />
                            #1 PALING UNTUNG
                          </span>
                          <span className="text-[11px] font-medium text-[#64748B]">
                            {first.kategori}
                          </span>
                          {first.isZeroHpp && (
                            <span className="px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 text-amber-700 rounded">
                              HPP 0
                            </span>
                          )}
                        </div>
                        <p className="text-sm sm:text-base font-bold text-[#0F172A] truncate">
                          {first.nama}
                        </p>
                      </div>

                      <div className="text-right shrink-0">
                        <p
                          className={`text-base sm:text-lg font-mono font-bold tabular-nums ${
                            first.profitBersih >= 0 ? 'text-emerald-700' : 'text-red-600'
                          }`}
                        >
                          {formatRupiah(first.profitBersih)}
                        </p>
                        <p className="text-xs font-mono tabular-nums text-[#475569]">
                          Margin {first.marginPct.toFixed(1)}%
                        </p>
                      </div>
                    </div>

                    <div className="h-2 w-full bg-[#EDF4FA] rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          first.profitBersih >= 0 ? 'bg-emerald-500 w-full' : 'bg-red-500 w-1/4'
                        }`}
                      />
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-[#64748B]">
                      <span>{formatNumber(first.qty)} unit terjual</span>
                      <span className="font-mono">Omzet {formatRupiah(first.omzetBersih)}</span>
                    </div>
                  </div>
                );
              })()}

              {/* Ranks #2 - #5 */}
              {topByProfit.length > 1 && (
                <div className="space-y-2">
                  {topByProfit.slice(1).map((item, idx) => {
                    const pct =
                      maxProfit > 0 && item.profitBersih > 0
                        ? Math.min(100, Math.max(5, (item.profitBersih / maxProfit) * 100))
                        : 0;
                    return (
                      <div key={item.key} className="bg-white rounded-xl px-3.5 py-2.5 space-y-1.5">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="w-6 h-6 rounded-lg bg-[#F4F8FB] text-[#475569] text-xs font-mono font-bold flex items-center justify-center shrink-0">
                              #{idx + 2}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-xs sm:text-sm font-semibold text-[#0F172A] truncate">
                                  {item.nama}
                                </span>
                                {item.isZeroHpp && (
                                  <span className="px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 text-amber-700 rounded shrink-0">
                                    HPP 0
                                  </span>
                                )}
                              </div>
                              <span className="text-[11px] text-[#64748B] block truncate">
                                {formatNumber(item.qty)} unit · Omzet {formatRupiah(item.omzetBersih)}
                              </span>
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            <span
                              className={`text-xs sm:text-sm font-mono font-bold tabular-nums block ${
                                item.profitBersih >= 0 ? 'text-emerald-700' : 'text-red-600'
                              }`}
                            >
                              {formatRupiah(item.profitBersih)}
                            </span>
                            <span className="text-[11px] font-mono tabular-nums text-[#64748B] block">
                              Margin {item.marginPct.toFixed(1)}%
                            </span>
                          </div>
                        </div>

                        <div className="h-1.5 w-full bg-[#EDF4FA] rounded-full overflow-hidden">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${
                              item.profitBersih >= 0 ? 'bg-emerald-500/80' : 'bg-red-500/80'
                            }`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {!loading && allMenuItems.length > 0 && (
            <button
              type="button"
              onClick={() => openAllMenuModal('profit_desc')}
              className="mt-auto w-full inline-flex items-center justify-center gap-2 px-3.5 py-2 text-xs font-semibold text-emerald-700 bg-white hover:bg-emerald-50 border border-emerald-200 rounded-xl transition-colors no-print"
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
              Lihat Semua Menu (Untung Terbanyak → Paling Sedikit)
            </button>
          )}
        </div>
      </div>

      {/* Modal: Ringkasan Lengkap Semua Menu */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[#0F172A]/45 backdrop-blur-[2px] no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="all-menu-performance-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModalOpen(false);
          }}
        >
          <div className="w-full max-w-5xl bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden max-h-[90vh] flex flex-col">
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-4 px-5 sm:px-6 py-4 border-b border-[#E6EEF5] shrink-0">
              <div className="min-w-0">
                <h2
                  id="all-menu-performance-title"
                  className="text-base sm:text-lg font-bold text-[#0F172A]"
                >
                  Ringkasan Performa Semua Menu
                </h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  {periodLabel ? `Periode ${periodLabel} · ` : ''}
                  {formatNumber(allMenuItems.length)} total menu ({formatNumber(soldCount)} terjual,{' '}
                  {formatNumber(unsoldCount)} belum terjual)
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleExportAllMenuCsv}
                  disabled={filteredAndSortedAllMenus.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-xl transition-colors disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  Ekspor CSV
                </button>
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  aria-label="Tutup ringkasan semua menu"
                  className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB] transition-colors"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Filter & Sort Controls */}
            <div className="px-5 sm:px-6 py-3.5 bg-[#F4F8FB]/70 border-b border-[#E6EEF5] space-y-3 shrink-0">
              <div className="flex flex-col md:flex-row md:items-center gap-2.5">
                <div className="relative flex-1">
                  <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Cari nama menu atau kategori..."
                    className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-white border border-[#CBD9E6] rounded-xl text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#00A2E8]"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Hapus pencarian"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0F172A]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  aria-label="Filter kategori menu"
                  className="px-3 py-2 text-xs sm:text-sm font-medium bg-white border border-[#CBD9E6] rounded-xl text-[#0F172A] focus:outline-none focus:border-[#00A2E8]"
                >
                  <option value="ALL">Semua Kategori ({allMenuItems.length})</option>
                  {categoryOptions.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>

                <div className="inline-flex items-center bg-white border border-[#CBD9E6] rounded-xl p-0.5 self-start md:self-auto">
                  <button
                    type="button"
                    onClick={() => setSalesFilter('all')}
                    className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                      salesFilter === 'all'
                        ? 'bg-[#00A2E8] text-white'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    Semua ({allMenuItems.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSalesFilter('sold')}
                    className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                      salesFilter === 'sold'
                        ? 'bg-[#00A2E8] text-white'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    Terjual ({soldCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSalesFilter('unsold')}
                    className={`px-2.5 py-1.5 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                      salesFilter === 'unsold'
                        ? 'bg-amber-600 text-white'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    }`}
                  >
                    0 Terjual ({unsoldCount})
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-semibold text-[#64748B] mr-1">Urutkan:</span>
                <button
                  type="button"
                  onClick={() => setSortMode('qty_desc')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                    sortMode === 'qty_desc'
                      ? 'bg-[#00A2E8] text-white border-[#00A2E8]'
                      : 'bg-white text-[#475569] border-[#DCE7F0] hover:border-[#00A2E8]/50 hover:text-[#0F172A]'
                  }`}
                >
                  <ArrowDownWideNarrow className="w-3.5 h-3.5" />
                  Terlaris → Paling Tidak Laris
                </button>
                <button
                  type="button"
                  onClick={() => setSortMode('qty_asc')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                    sortMode === 'qty_asc'
                      ? 'bg-[#00A2E8] text-white border-[#00A2E8]'
                      : 'bg-white text-[#475569] border-[#DCE7F0] hover:border-[#00A2E8]/50 hover:text-[#0F172A]'
                  }`}
                >
                  <ArrowUpNarrowWide className="w-3.5 h-3.5" />
                  Paling Tidak Laris → Terlaris
                </button>
                <button
                  type="button"
                  onClick={() => setSortMode('profit_desc')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                    sortMode === 'profit_desc'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-white text-[#475569] border-[#DCE7F0] hover:border-emerald-300 hover:text-[#0F172A]'
                  }`}
                >
                  <ArrowDownWideNarrow className="w-3.5 h-3.5" />
                  Untung Terbanyak → Paling Sedikit
                </button>
                <button
                  type="button"
                  onClick={() => setSortMode('profit_asc')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                    sortMode === 'profit_asc'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-white text-[#475569] border-[#DCE7F0] hover:border-emerald-300 hover:text-[#0F172A]'
                  }`}
                >
                  <ArrowUpNarrowWide className="w-3.5 h-3.5" />
                  Untung Paling Sedikit → Terbanyak
                </button>
              </div>
            </div>

            {/* Summary KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 px-5 sm:px-6 py-3 border-b border-[#E6EEF5] bg-white shrink-0">
              <div className="bg-[#F4F8FB] rounded-xl px-3.5 py-2">
                <span className="text-[11px] font-medium text-[#64748B] block">Menu Ditampilkan</span>
                <span className="text-sm font-bold font-mono tabular-nums text-[#0F172A]">
                  {formatNumber(filteredAndSortedAllMenus.length)} menu
                </span>
              </div>
              <div className="bg-[#F4F8FB] rounded-xl px-3.5 py-2">
                <span className="text-[11px] font-medium text-[#64748B] block">Total Unit Terjual</span>
                <span className="text-sm font-bold font-mono tabular-nums text-[#0077AD]">
                  {formatNumber(modalSummary.totalQty)} unit
                </span>
              </div>
              <div className="bg-[#F4F8FB] rounded-xl px-3.5 py-2">
                <span className="text-[11px] font-medium text-[#64748B] block">Total Omzet Bersih</span>
                <span className="text-sm font-bold font-mono tabular-nums text-[#0F172A]">
                  {formatRupiah(modalSummary.totalOmzet)}
                </span>
              </div>
              <div className="bg-[#F4F8FB] rounded-xl px-3.5 py-2">
                <span className="text-[11px] font-medium text-[#64748B] block">
                  Total Keuntungan Bersih
                </span>
                <span
                  className={`text-sm font-bold font-mono tabular-nums ${
                    modalSummary.totalProfit >= 0 ? 'text-emerald-700' : 'text-red-600'
                  }`}
                >
                  {formatRupiah(modalSummary.totalProfit)}
                </span>
              </div>
            </div>

            {/* Full Menu Table */}
            <div className="flex-1 overflow-auto">
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 z-10 bg-[#F4F8FB] border-b border-[#DCE7F0] text-xs font-semibold text-[#475569]">
                  <tr>
                    <th className="py-3 px-4 w-14 text-center whitespace-nowrap">#</th>
                    <th className="py-3 px-4 whitespace-nowrap">Nama Menu</th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          setSortMode((prev) => (prev === 'qty_desc' ? 'qty_asc' : 'qty_desc'))
                        }
                        className="inline-flex items-center gap-1 hover:text-[#0077AD] transition-colors"
                      >
                        Unit Terjual
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">Omzet Bersih</th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">Total HPP</th>
                    <th className="py-3 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() =>
                          setSortMode((prev) => (prev === 'profit_desc' ? 'profit_asc' : 'profit_desc'))
                        }
                        className="inline-flex items-center gap-1 hover:text-emerald-700 transition-colors"
                      >
                        Keuntungan Bersih
                        <ArrowUpDown className="w-3 h-3" />
                      </button>
                    </th>
                    <th className="py-3 px-5 text-right whitespace-nowrap">Margin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EAF1F7] text-sm">
                  {filteredAndSortedAllMenus.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 px-6 text-center text-xs text-[#64748B]">
                        Tidak ada menu yang sesuai dengan filter pencarian.
                      </td>
                    </tr>
                  ) : (
                    filteredAndSortedAllMenus.map((item, idx) => {
                      const isProfitSort = sortMode === 'profit_desc' || sortMode === 'profit_asc';
                      const barPct = isProfitSort
                        ? modalSummary.maxAbsModalProfit > 0 && item.profitBersih !== 0
                          ? Math.min(
                              100,
                              Math.max(4, (Math.abs(item.profitBersih) / modalSummary.maxAbsModalProfit) * 100)
                            )
                          : 0
                        : modalSummary.maxModalQty > 0 && item.qty > 0
                          ? Math.min(100, Math.max(4, (item.qty / modalSummary.maxModalQty) * 100))
                          : 0;

                      return (
                        <tr key={item.key} className="hover:bg-[#F4F8FB] transition-colors">
                          <td className="py-3 px-4 text-center font-mono text-xs font-bold text-[#64748B] whitespace-nowrap">
                            #{idx + 1}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-[#0F172A]">{item.nama}</span>
                              {item.qty === 0 && (
                                <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-[#F4F8FB] border border-[#DCE7F0] text-[#64748B] rounded">
                                  Belum Terjual
                                </span>
                              )}
                              {!item.isActive && (
                                <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-slate-100 text-slate-600 rounded">
                                  Nonaktif
                                </span>
                              )}
                              {item.qty > 0 && item.isZeroHpp && (
                                <span className="px-1.5 py-0.5 text-[10px] font-medium bg-amber-50 text-amber-700 rounded">
                                  HPP 0
                                </span>
                              )}
                            </div>
                            <span className="text-[11px] text-[#64748B] block mt-0.5">
                              {item.kategori}
                            </span>
                            {barPct > 0 && (
                              <div className="h-1 w-28 bg-[#EDF4FA] rounded-full overflow-hidden mt-1.5">
                                <div
                                  className={`h-full rounded-full ${
                                    isProfitSort
                                      ? item.profitBersih >= 0
                                        ? 'bg-emerald-500'
                                        : 'bg-red-500'
                                      : 'bg-[#00A2E8]'
                                  }`}
                                  style={{ width: `${barPct}%` }}
                                />
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-[#0077AD] whitespace-nowrap">
                            {formatNumber(item.qty)} unit
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-[#0F172A] whitespace-nowrap">
                            {formatRupiah(item.omzetBersih)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-[#475569] whitespace-nowrap">
                            {formatRupiah(item.totalHpp)}
                          </td>
                          <td
                            className={`py-3 px-4 text-right font-mono tabular-nums font-bold whitespace-nowrap ${
                              item.profitBersih > 0
                                ? 'text-emerald-700'
                                : item.profitBersih < 0
                                  ? 'text-red-600'
                                  : 'text-[#64748B]'
                            }`}
                          >
                            {formatRupiah(item.profitBersih)}
                          </td>
                          <td
                            className={`py-3 px-5 text-right font-mono tabular-nums text-xs font-semibold whitespace-nowrap ${
                              item.qty === 0
                                ? 'text-[#94A3B8]'
                                : item.marginPct >= 0
                                  ? 'text-emerald-700'
                                  : 'text-red-600'
                            }`}
                          >
                            {item.qty === 0 ? '-' : `${item.marginPct.toFixed(1)}%`}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

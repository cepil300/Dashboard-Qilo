import { useMemo } from 'react';
import { Award, Flame, Package, TrendingUp } from 'lucide-react';
import type { BahanBaku, MenuItem, ResepMenu, Transaksi } from '../lib/supabase';
import {
  computeTransaksiFinancials,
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
}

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

  const { topByQty, topByProfit } = useMemo(() => {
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
      }
    >();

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
        };
        existing.qty += qty;
        existing.omzetBersih += netItemRevenue;
        existing.totalHpp += itemTotalHpp;
        if (unitHpp > 0) existing.hasPositiveHpp = true;
        map.set(groupKey, existing);
      }
    }

    const enriched: ProductPerformanceItem[] = Array.from(map.values()).map((entry) => {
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
      };
    });

    const sortedQty = [...enriched]
      .sort((a, b) => b.qty - a.qty || b.omzetBersih - a.omzetBersih)
      .slice(0, 5);

    const sortedProfit = [...enriched]
      .sort((a, b) => b.profitBersih - a.profitBersih || b.omzetBersih - a.omzetBersih)
      .slice(0, 5);

    return { topByQty: sortedQty, topByProfit: sortedProfit };
  }, [transaksi, menuLookup]);

  const maxQty = topByQty[0]?.qty ?? 0;
  const maxProfit = Math.max(0, topByProfit[0]?.profitBersih ?? 0);

  return (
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
          {topByQty.length > 0 && (
            <span className="px-2 py-0.5 text-[11px] font-semibold bg-[#E8F7FE] text-[#0077AD] rounded-md shrink-0">
              Top {topByQty.length}
            </span>
          )}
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
          {topByProfit.length > 0 && (
            <span className="px-2 py-0.5 text-[11px] font-semibold bg-emerald-50 text-emerald-700 rounded-md shrink-0">
              Top {topByProfit.length}
            </span>
          )}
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
      </div>
    </div>
  );
}

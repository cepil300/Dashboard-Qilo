import {
  getExplicitOrderNumber,
  isMenuAvailable,
  normalizeOnlineMenuTheme,
  type AddOn,
  type BahanBaku,
  type Kategori,
  type MenuAddOnCrossRef,
  type MenuItem,
  type OnlineMenuTheme,
  type OrderNumberFields,
  type Profile,
  type ResepMenu,
} from '../lib/supabase';
import { getSortableTimeMs } from './format';

export { isMenuAvailable };

export const ONLINE_BUFFER_STOCK = 5;

const QUEUE_CODE_REGEX = /(#ORD-\d+\b|\bORD-\d+\b|\bQL-[A-Z0-9]{4}\b|\bWEB-\d{5}\b)/i;

export function generateDeterministicWebOrderCode(
  timestampOrSeed: number | string | null | undefined
): string {
  const ms = getSortableTimeMs(timestampOrSeed);
  if (ms > 0) {
    const suffix = String(Math.abs(Math.trunc(ms)) % 100000).padStart(5, '0');
    return `WEB-${suffix}`;
  }
  const raw = String(timestampOrSeed ?? '').trim();
  if (raw) {
    let hash = 0;
    for (let i = 0; i < raw.length; i += 1) {
      hash = (hash * 31 + raw.charCodeAt(i)) % 100000;
    }
    return `WEB-${String(Math.abs(hash)).padStart(5, '0')}`;
  }
  return 'WEB-00000';
}

export function extractWebOrderCodeFromText(text: string | null | undefined): string | null {
  if (!text) return null;
  const match = text.match(QUEUE_CODE_REGEX);
  return match ? match[1].toUpperCase() : null;
}

export function stripOrderCodeFromNote(note: string | null | undefined): string {
  if (!note) return '';
  return note
    .replace(/^\s*\[?(?:#?ORD-\d+|QL-[A-Z0-9]{4}|WEB-\d{5})\]?\s*[-:·|]?\s*/i, '')
    .trim();
}

export function formatNoteWithOrderCode(
  note: string | null | undefined,
  orderCode: string
): string {
  const cleanNote = (note ?? '').trim();
  const normalizedCode = orderCode.trim().toUpperCase();
  const existingCode = extractWebOrderCodeFromText(cleanNote);
  if (existingCode === normalizedCode) {
    return cleanNote;
  }
  const stripped = stripOrderCodeFromNote(cleanNote);
  return stripped
    ? `[${normalizedCode}] ${stripped}`
    : `[${normalizedCode}] Pesanan Online Customer`;
}

function extractOrderCodeFromItemsJson(itemsJson: string | null | undefined): string | null {
  if (!itemsJson) return null;
  const trimmed = itemsJson.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return getExplicitOrderNumber(parsed as OrderNumberFields);
  } catch {
    return null;
  }
}

export function resolveHoldOrderCode(
  order: OrderNumberFields & {
    catatan?: string | null;
    keterangan?: string | null;
    items_json?: string | null;
    waktu_simpan?: number | string | null;
    created_at?: string | null;
    updated_at?: string | null;
  }
): string {
  const explicit = getExplicitOrderNumber(order);
  if (explicit) return explicit;

  const fromNote =
    extractWebOrderCodeFromText(order.catatan) ??
    extractWebOrderCodeFromText(order.keterangan);
  if (fromNote) return fromNote;

  const fromItemsJson = extractOrderCodeFromItemsJson(order.items_json);
  if (fromItemsJson) return fromItemsJson;

  const numericLocalId = Number(order.local_id);
  if (Number.isFinite(numericLocalId) && numericLocalId > 0 && numericLocalId < 1_000_000_000) {
    return `#ORD-${String(Math.trunc(numericLocalId)).padStart(4, '0')}`;
  }

  const timestampSource =
    order.waktu_simpan ?? order.local_id ?? order.created_at ?? order.updated_at ?? order.id;
  return generateDeterministicWebOrderCode(timestampSource);
}

export interface LimitingBahanInfo {
  nama: string;
  stok: number;
  satuan: string;
  possiblePortions: number;
}

export interface MenuAvailabilityInfo {
  isRacikan: boolean;
  isAvailable: boolean;
  isAvailableOnline: boolean;
  stokAktual: number;
  rawStock: number;
  maxOnlineQty: number;
  availablePortions: number;
  hasRecipe: boolean;
  hasStockLimit: boolean;
  recipeCount: number;
  totalHppFromRecipe: number;
  limitingBahan: LimitingBahanInfo | null;
}

export function getRecipesForMenu(menu: MenuItem, resepMenu: ResepMenu[]): ResepMenu[] {
  return resepMenu.filter(
    (r) =>
      r.menu_id === menu.id ||
      (Boolean(menu.cloud_id) && r.menu_id === menu.cloud_id) ||
      (menu.local_id !== null &&
        menu.local_id !== undefined &&
        r.menu_local_id === menu.local_id)
  );
}

export function findBahanForRecipe<
  T extends Pick<BahanBaku, 'id' | 'cloud_id' | 'local_id' | 'stok'>
>(
  recipe: {
    bahan_id?: string | null;
    bahan_baku_id?: string | null;
    bahan_local_id?: number | null;
    bahan_baku_local_id?: number | null;
  },
  bahanBaku: T[]
): T | undefined {
  return bahanBaku.find(
    (item) =>
      (Boolean(recipe.bahan_id) &&
        (item.id === recipe.bahan_id || item.cloud_id === recipe.bahan_id)) ||
      (Boolean(recipe.bahan_baku_id) &&
        (item.id === recipe.bahan_baku_id || item.cloud_id === recipe.bahan_baku_id)) ||
      (recipe.bahan_local_id !== null &&
        recipe.bahan_local_id !== undefined &&
        item.local_id === recipe.bahan_local_id) ||
      (recipe.bahan_baku_local_id !== null &&
        recipe.bahan_baku_local_id !== undefined &&
        item.local_id === recipe.bahan_baku_local_id)
  );
}

export type AvailabilityBahanInput = Pick<BahanBaku, 'id' | 'cloud_id' | 'local_id' | 'stok'> & {
  nama?: string | null;
  satuan?: string | null;
  harga_modal_satuan?: number | null;
  harga_beli_per_satuan?: number | null;
};

export function computeMenuAvailability(
  menu: MenuItem,
  resepMenu: ResepMenu[],
  bahanBaku: AvailabilityBahanInput[]
): MenuAvailabilityInfo {
  const isMenuActive = isMenuAvailable(menu);
  const isProdukJadi =
    typeof menu.is_produk_jadi === 'boolean'
      ? menu.is_produk_jadi
      : menu.pakai_resep === false;

  if (isProdukJadi) {
    const rawStock = Number(menu.stok_langsung ?? menu.stok ?? 0);
    const stokAktual = Math.max(0, Math.floor(rawStock));
    const maxOnlineQty = isMenuActive
      ? Math.max(0, Math.floor(stokAktual) - ONLINE_BUFFER_STOCK)
      : 0;
    const isAvailableOnline = isMenuActive && maxOnlineQty > 0;
    return {
      isRacikan: false,
      isAvailable: isMenuActive && stokAktual > 0,
      isAvailableOnline,
      stokAktual,
      rawStock: Number.isFinite(rawStock) ? rawStock : 0,
      maxOnlineQty,
      availablePortions: stokAktual,
      hasRecipe: false,
      hasStockLimit: true,
      recipeCount: 0,
      totalHppFromRecipe: Math.max(0, Math.round(Number(menu.hpp ?? menu.harga_modal ?? 0))),
      limitingBahan: null,
    };
  }

  const linkedRecipes = getRecipesForMenu(menu, resepMenu);
  if (linkedRecipes.length === 0) {
    return {
      isRacikan: true,
      isAvailable: isMenuActive,
      isAvailableOnline: isMenuActive,
      stokAktual: 9999,
      rawStock: 9999,
      maxOnlineQty: isMenuActive ? 9999 : 0,
      availablePortions: 9999,
      hasRecipe: false,
      hasStockLimit: false,
      recipeCount: 0,
      totalHppFromRecipe: Math.max(0, Math.round(Number(menu.hpp ?? menu.harga_modal ?? 0))),
      limitingBahan: null,
    };
  }

  const aggregated = new Map<
    string,
    { stok: number; totalQty: number; nama: string; satuan: string }
  >();
  let matchedAny = false;
  let totalCostRaw = 0;

  for (const r of linkedRecipes) {
    const qty = Number(r.jumlah ?? r.jumlah_pakai ?? r.takaran ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const bahan = findBahanForRecipe(r, bahanBaku);
    if (!bahan) continue;
    matchedAny = true;
    const unitCost = Number(bahan.harga_modal_satuan ?? bahan.harga_beli_per_satuan ?? 0);
    if (Number.isFinite(unitCost) && unitCost > 0) {
      totalCostRaw += qty * unitCost;
    }
    const prev = aggregated.get(bahan.id);
    if (prev) {
      prev.totalQty += qty;
    } else {
      aggregated.set(bahan.id, {
        stok: Number(bahan.stok ?? 0),
        totalQty: qty,
        nama: (bahan.nama ?? 'Bahan').trim() || 'Bahan',
        satuan: (bahan.satuan ?? 'unit').trim() || 'unit',
      });
    }
  }

  if (!matchedAny || aggregated.size === 0) {
    return {
      isRacikan: true,
      isAvailable: isMenuActive,
      isAvailableOnline: isMenuActive,
      stokAktual: 9999,
      rawStock: 9999,
      maxOnlineQty: isMenuActive ? 9999 : 0,
      availablePortions: 9999,
      hasRecipe: false,
      hasStockLimit: false,
      recipeCount: linkedRecipes.length,
      totalHppFromRecipe: Math.max(0, Math.round(Number(menu.hpp ?? menu.harga_modal ?? 0))),
      limitingBahan: null,
    };
  }

  let minPortions = Infinity;
  let limitingBahan: LimitingBahanInfo | null = null;
  for (const entry of aggregated.values()) {
    const p = entry.stok > 0 && entry.totalQty > 0 ? Math.floor(entry.stok / entry.totalQty) : 0;
    if (p < minPortions) {
      minPortions = p;
      limitingBahan = {
        nama: entry.nama,
        stok: entry.stok,
        satuan: entry.satuan,
        possiblePortions: p,
      };
    }
  }

  const stokAktual = Number.isFinite(minPortions) ? Math.max(0, Math.floor(minPortions)) : 0;
  const maxOnlineQty = isMenuActive
    ? Math.max(0, Math.floor(stokAktual) - ONLINE_BUFFER_STOCK)
    : 0;
  const isAvailableOnline = isMenuActive && maxOnlineQty > 0;
  return {
    isRacikan: true,
    isAvailable: isMenuActive && stokAktual > 0,
    isAvailableOnline,
    stokAktual,
    rawStock: stokAktual,
    maxOnlineQty,
    availablePortions: stokAktual,
    hasRecipe: true,
    hasStockLimit: true,
    recipeCount: linkedRecipes.length,
    totalHppFromRecipe: Math.max(0, Math.round(totalCostRaw)),
    limitingBahan,
  };
}

export interface CartStockCheckItem {
  menu: MenuItem;
  qty: number;
}

export interface CartStockValidationResult {
  valid: boolean;
  errorMessage: string | null;
}

function getAggregatedMenuIngredientNeeds(
  menu: MenuItem,
  resepMenu: ResepMenu[],
  bahanBaku: Pick<BahanBaku, 'id' | 'cloud_id' | 'local_id' | 'stok'>[]
): Map<string, { stok: number; perPortion: number }> {
  const needs = new Map<string, { stok: number; perPortion: number }>();
  const isProdukJadi =
    typeof menu.is_produk_jadi === 'boolean'
      ? menu.is_produk_jadi
      : menu.pakai_resep === false;
  if (isProdukJadi) return needs;

  const linkedRecipes = getRecipesForMenu(menu, resepMenu);
  for (const r of linkedRecipes) {
    const qty = Number(r.jumlah ?? r.jumlah_pakai ?? r.takaran ?? 0);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const bahan = findBahanForRecipe(r, bahanBaku);
    if (!bahan) continue;
    const prev = needs.get(bahan.id);
    if (prev) {
      prev.perPortion += qty;
    } else {
      needs.set(bahan.id, { stok: Math.max(0, Number(bahan.stok ?? 0)), perPortion: qty });
    }
  }
  return needs;
}

/**
 * Menghitung sisa kuota tambahan yang masih boleh dipesan online untuk sebuah menu,
 * memperhitungkan semua item dengan menu yang sama (beda varian/catatan/add-on)
 * maupun menu lain di keranjang yang berbagi bahan baku yang sama.
 */
export function getRemainingOnlineQuotaForMenu(
  targetMenu: MenuItem,
  cartItems: CartStockCheckItem[],
  resepMenu: ResepMenu[],
  bahanBaku: Pick<BahanBaku, 'id' | 'cloud_id' | 'local_id' | 'stok'>[],
  excludeCartKey?: string
): number {
  const avail = computeMenuAvailability(targetMenu, resepMenu, bahanBaku);
  if (!avail.isAvailableOnline) return 0;
  if (!avail.hasStockLimit) return 9999;

  const filteredCart = excludeCartKey
    ? cartItems.filter((item) => (item as { key?: string }).key !== excludeCartKey)
    : cartItems;

  const existingSameMenuQty = filteredCart
    .filter((item) => item.menu.id === targetMenu.id)
    .reduce((sum, item) => sum + Math.max(0, item.qty), 0);

  let remainingByMenu = Math.max(0, avail.maxOnlineQty - existingSameMenuQty);
  if (remainingByMenu <= 0 || !avail.isRacikan || !avail.hasRecipe) {
    return remainingByMenu;
  }

  // Hitung pemakaian bahan baku oleh item lain di keranjang
  const usedBahanMap = new Map<string, number>();
  const maxBufferNeedMap = new Map<string, number>();

  for (const item of filteredCart) {
    if (item.qty <= 0) continue;
    const itemNeeds = getAggregatedMenuIngredientNeeds(item.menu, resepMenu, bahanBaku);
    for (const [bahanId, { perPortion }] of itemNeeds.entries()) {
      usedBahanMap.set(bahanId, (usedBahanMap.get(bahanId) ?? 0) + perPortion * item.qty);
      const prevBuf = maxBufferNeedMap.get(bahanId) ?? 0;
      if (perPortion > prevBuf) maxBufferNeedMap.set(bahanId, perPortion);
    }
  }

  const targetNeeds = getAggregatedMenuIngredientNeeds(targetMenu, resepMenu, bahanBaku);
  for (const [bahanId, { stok, perPortion }] of targetNeeds.entries()) {
    if (perPortion <= 0) continue;
    const alreadyUsed = usedBahanMap.get(bahanId) ?? 0;
    const bufferPerPortion = Math.max(perPortion, maxBufferNeedMap.get(bahanId) ?? 0);
    const minReservedStock = ONLINE_BUFFER_STOCK * bufferPerPortion;
    const freeStock = Math.max(0, stok - alreadyUsed - minReservedStock);
    const maxAdditionalFromBahan = Math.floor((freeStock + 1e-9) / perPortion);
    if (maxAdditionalFromBahan < remainingByMenu) {
      remainingByMenu = Math.max(0, maxAdditionalFromBahan);
    }
  }

  return Math.max(0, remainingByMenu);
}

/**
 * Validasi ulang seluruh isi keranjang sebelum submit order agar total qty
 * (termasuk varian add-on berbeda dan pemakaian bahan baku bersama)
 * tidak melanggar batas stokAktual - ONLINE_BUFFER_STOCK.
 */
export function validateCartAgainstBufferStock(
  cartItems: CartStockCheckItem[],
  resepMenu: ResepMenu[],
  bahanBaku: Pick<BahanBaku, 'id' | 'cloud_id' | 'local_id' | 'stok'>[]
): CartStockValidationResult {
  if (cartItems.length === 0) {
    return { valid: false, errorMessage: 'Keranjang pesanan masih kosong.' };
  }

  const qtyByMenu = new Map<string, { menu: MenuItem; totalQty: number }>();
  for (const item of cartItems) {
    if (item.qty <= 0) continue;
    const prev = qtyByMenu.get(item.menu.id);
    if (prev) {
      prev.totalQty += item.qty;
    } else {
      qtyByMenu.set(item.menu.id, { menu: item.menu, totalQty: item.qty });
    }
  }

  for (const { menu, totalQty } of qtyByMenu.values()) {
    if (!isMenuAvailable(menu)) {
      return {
        valid: false,
        errorMessage: `Menu "${menu.nama}" sedang tidak tersedia untuk pemesanan online.`,
      };
    }
    const avail = computeMenuAvailability(menu, resepMenu, bahanBaku);
    if (!avail.hasStockLimit) continue;
    if (!avail.isAvailableOnline || avail.maxOnlineQty <= 0) {
      return {
        valid: false,
        errorMessage: `Menu "${menu.nama}" sedang habis untuk pemesanan online (tersedia di kasir).`,
      };
    }
    if (totalQty > avail.maxOnlineQty) {
      return {
        valid: false,
        errorMessage: `Jumlah "${menu.nama}" (${totalQty} porsi) melebihi batas maksimal online (${avail.maxOnlineQty} porsi).`,
      };
    }
  }

  // Validasi kumulatif bahan baku antar menu racikan di keranjang
  const usedBahanMap = new Map<string, { stok: number; used: number; bufferNeed: number; menuNames: Set<string> }>();
  for (const item of cartItems) {
    if (item.qty <= 0) continue;
    const needs = getAggregatedMenuIngredientNeeds(item.menu, resepMenu, bahanBaku);
    for (const [bahanId, { stok, perPortion }] of needs.entries()) {
      const prev = usedBahanMap.get(bahanId);
      if (prev) {
        prev.used += perPortion * item.qty;
        if (perPortion > prev.bufferNeed) prev.bufferNeed = perPortion;
        prev.menuNames.add(item.menu.nama);
      } else {
        usedBahanMap.set(bahanId, {
          stok,
          used: perPortion * item.qty,
          bufferNeed: perPortion,
          menuNames: new Set([item.menu.nama]),
        });
      }
    }
  }

  for (const entry of usedBahanMap.values()) {
    const maxAllowedStock = entry.stok - ONLINE_BUFFER_STOCK * entry.bufferNeed;
    if (entry.used > maxAllowedStock + 1e-6) {
      const affected = Array.from(entry.menuNames).join(', ');
      return {
        valid: false,
        errorMessage: `Total kombinasi pesanan untuk menu (${affected}) melebihi batas stok bahan baku online.`,
      };
    }
  }

  return { valid: true, errorMessage: null };
}

export function getAddOnsForMenu(
  menu: MenuItem,
  addOns: AddOn[],
  menuAddOns: MenuAddOnCrossRef[]
): AddOn[] {
  const refs = menuAddOns.filter(
    (ref) =>
      ref.menu_id === menu.id ||
      (Boolean(menu.cloud_id) && ref.menu_id === menu.cloud_id) ||
      (menu.local_id !== null &&
        menu.local_id !== undefined &&
        ref.menu_local_id === menu.local_id)
  );

  const resolved: AddOn[] = [];
  const seen = new Set<string>();

  for (const ref of refs) {
    const matched = addOns.find(
      (ao) =>
        ao.aktif !== false &&
        ((Boolean(ref.add_on_id) &&
          (ao.id === ref.add_on_id || ao.cloud_id === ref.add_on_id)) ||
          (ref.add_on_local_id !== null &&
            ref.add_on_local_id !== undefined &&
            ao.local_id === ref.add_on_local_id))
    );
    if (matched && !seen.has(matched.id)) {
      seen.add(matched.id);
      resolved.push(matched);
    }
  }

  return resolved;
}

export function normalizeWhatsappPhone(rawPhone: string | null | undefined): string | null {
  if (!rawPhone) return null;
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length < 8) return null;
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('8')) return `62${digits}`;
  return digits;
}

interface CompactCatalogPayload {
  v: 1 | 2;
  s: string;
  g?: string;
  a?: string;
  p?: string;
  pj?: number;
  sv?: number;
  t?: 'c' | 'n' | 'b';
  c: string[];
  ao: Array<[string, number]>;
  m: Array<[string, number, number, number, number[]?]>;
}

export interface DecodedCatalogSnapshot {
  profile: Profile;
  kategoriList: Kategori[];
  menus: MenuItem[];
  addOns: AddOn[];
  menuAddOns: MenuAddOnCrossRef[];
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function encodeCatalogSnapshot(input: {
  profile: Profile | null;
  theme?: OnlineMenuTheme;
  includeTheme?: boolean;
  kategoriList: Kategori[];
  menus: MenuItem[];
  addOns: AddOn[];
  menuAddOns: MenuAddOnCrossRef[];
  resepMenu: ResepMenu[];
  bahanBaku: Pick<BahanBaku, 'id' | 'cloud_id' | 'local_id' | 'stok'>[];
}): Promise<string> {
  const activeMenus = input.menus.filter((m) => isMenuAvailable(m));
  const activeAddOns = input.addOns.filter((ao) => ao.aktif !== false);

  const catList: string[] = [];
  const catIdxMap = new Map<string, number>();
  const ensureCatIdx = (name: string) => {
    const clean = name.trim() || 'Umum';
    const existing = catIdxMap.get(clean);
    if (existing !== undefined) return existing;
    const idx = catList.length;
    catList.push(clean);
    catIdxMap.set(clean, idx);
    return idx;
  };

  input.kategoriList.forEach((k) => {
    if (k.nama?.trim()) ensureCatIdx(k.nama);
  });

  const addonIdxMap = new Map<string, number>();
  const aoTuples: Array<[string, number]> = activeAddOns.map((ao, idx) => {
    addonIdxMap.set(ao.id, idx);
    return [ao.nama, Math.max(0, Math.round(Number(ao.harga_tambahan ?? ao.harga ?? 0)))];
  });

  const menuTuples: CompactCatalogPayload['m'] = activeMenus.map((m) => {
    const catIdx = ensureCatIdx(m.kategori || 'Umum');
    const avail = computeMenuAvailability(m, input.resepMenu, input.bahanBaku);
    const linked = getAddOnsForMenu(m, activeAddOns, input.menuAddOns)
      .map((ao) => addonIdxMap.get(ao.id))
      .filter((i): i is number => i !== undefined);

    const encodedStock = !avail.hasStockLimit
      ? 9999
      : Math.max(0, Math.min(9999, Math.floor(avail.stokAktual)));

    const tuple: CompactCatalogPayload['m'][number] = [
      m.nama,
      catIdx,
      Math.max(0, Math.round(Number(m.harga_jual ?? 0))),
      encodedStock,
    ];
    if (linked.length > 0) tuple.push(linked);
    return tuple;
  });

  const shouldIncludeTheme = input.includeTheme === true || input.theme !== undefined;
  const resolvedTheme = shouldIncludeTheme
    ? normalizeOnlineMenuTheme(input.theme ?? input.profile?.online_menu_theme)
    : null;

  const payload: CompactCatalogPayload = {
    v: 2,
    s: input.profile?.nama_toko?.trim() || 'Kedai Qilo',
    ...(input.profile?.tagline_toko?.trim() ? { g: input.profile.tagline_toko.trim() } : {}),
    ...(input.profile?.alamat_toko?.trim() ? { a: input.profile.alamat_toko.trim() } : {}),
    ...(input.profile?.telepon_toko?.trim() ? { p: input.profile.telepon_toko.trim() } : {}),
    ...(input.profile?.pajak_aktif
      ? { pj: Math.max(0, Number(input.profile.pajak_persen ?? 0)) }
      : {}),
    ...(input.profile?.service_aktif
      ? { sv: Math.max(0, Number(input.profile.service_persen ?? 0)) }
      : {}),
    ...(resolvedTheme === 'neobrutalism'
      ? { t: 'n' as const }
      : resolvedTheme === 'botanical'
        ? { t: 'b' as const }
        : {}),
    c: catList,
    ao: aoTuples,
    m: menuTuples,
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(payload));
  if (typeof CompressionStream !== 'undefined') {
    try {
      const cs = new CompressionStream('deflate-raw');
      const writer = cs.writable.getWriter();
      await writer.write(jsonBytes);
      await writer.close();
      const compressedBuf = await new Response(cs.readable).arrayBuffer();
      return `z.${bytesToBase64Url(new Uint8Array(compressedBuf))}`;
    } catch {
      // Fall back to plain base64url JSON
    }
  }
  return `j.${bytesToBase64Url(jsonBytes)}`;
}

export async function decodeCatalogSnapshot(
  encoded: string,
  storeId: string
): Promise<DecodedCatalogSnapshot | null> {
  if (!encoded || encoded.length < 3) return null;
  try {
    let jsonStr = '';
    if (encoded.startsWith('z.') && typeof DecompressionStream !== 'undefined') {
      const bytes = base64UrlToBytes(encoded.slice(2));
      const ds = new DecompressionStream('deflate-raw');
      const writer = ds.writable.getWriter();
      await writer.write(new Uint8Array(bytes));
      await writer.close();
      const decompressedBuf = await new Response(ds.readable).arrayBuffer();
      jsonStr = new TextDecoder().decode(decompressedBuf);
    } else if (encoded.startsWith('j.')) {
      const bytes = base64UrlToBytes(encoded.slice(2));
      jsonStr = new TextDecoder().decode(bytes);
    } else {
      return null;
    }

    const parsed = JSON.parse(jsonStr) as CompactCatalogPayload;
    if (!parsed || (parsed.v !== 1 && parsed.v !== 2) || !Array.isArray(parsed.m)) {
      return null;
    }

    const profile: Profile = {
      id: storeId,
      nama_toko: parsed.s || 'Kedai Qilo',
      tagline_toko: parsed.g ?? null,
      alamat_toko: parsed.a ?? null,
      telepon_toko: parsed.p ?? null,
      pajak_aktif: typeof parsed.pj === 'number' && parsed.pj > 0,
      pajak_persen: typeof parsed.pj === 'number' ? parsed.pj : 0,
      service_aktif: typeof parsed.sv === 'number' && parsed.sv > 0,
      service_persen: typeof parsed.sv === 'number' ? parsed.sv : 0,
      online_menu_theme: parsed.t ? normalizeOnlineMenuTheme(parsed.t) : null,
      owner_pin: null,
      updated_at: null,
    };

    const kategoriList: Kategori[] = (parsed.c ?? []).map((name, idx) => ({
      id: `snap-cat-${idx}`,
      local_id: idx + 1,
      user_id: storeId,
      nama: name,
      urutan: idx + 1,
    }));

    const addOns: AddOn[] = (parsed.ao ?? []).map(([nama, harga], idx) => ({
      id: `snap-ao-${idx}`,
      local_id: idx + 1,
      user_id: storeId,
      nama,
      harga_tambahan: harga,
      aktif: true,
    }));

    const menus: MenuItem[] = [];
    const menuAddOns: MenuAddOnCrossRef[] = [];

    parsed.m.forEach(([nama, catIdx, harga, avail, linkedAddOnIdxs], idx) => {
      const menuId = `snap-menu-${idx}`;
      const catName = parsed.c?.[catIdx] || 'Umum';
      const resolvedStock =
        parsed.v === 1 ? (avail ? 999 : 0) : Math.max(0, Math.floor(Number(avail ?? 0)));
      menus.push({
        id: menuId,
        local_id: idx + 1,
        user_id: storeId,
        nama,
        kategori: catName,
        kategori_local_id: catIdx + 1,
        harga_jual: harga,
        hpp: 0,
        pakai_resep: false,
        has_add_on: Boolean(linkedAddOnIdxs && linkedAddOnIdxs.length > 0),
        is_produk_jadi: true,
        stok_langsung: resolvedStock,
        stok: resolvedStock,
        aktif: true,
        is_available: true,
        updated_at: null,
      });

      (linkedAddOnIdxs ?? []).forEach((aoIdx, refIdx) => {
        const ao = addOns[aoIdx];
        if (!ao) return;
        menuAddOns.push({
          id: `snap-ref-${idx}-${refIdx}`,
          user_id: storeId,
          menu_id: menuId,
          menu_local_id: idx + 1,
          add_on_id: ao.id,
          add_on_local_id: ao.local_id,
        });
      });
    });

    return {
      profile,
      kategoriList,
      menus,
      addOns,
      menuAddOns,
    };
  } catch {
    return null;
  }
}

export const PUBLIC_ONLINE_MENU_SQL = `-- OPSIONAL: Jalankan script ini di Supabase SQL Editor HANYA jika Anda ingin
-- pelanggan tanpa login membaca menu secara live dari database & mengirim pesanan ke hold_orders.
-- Tabel tetap Private-Only RLS; hanya dua fungsi SECURITY DEFINER ini yang diekspos ke publik.

CREATE OR REPLACE FUNCTION public.get_public_online_menu(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile jsonb;
  v_kategori jsonb;
  v_menus jsonb;
  v_add_ons jsonb;
  v_menu_add_ons jsonb;
  v_resep_menu jsonb;
  v_bahan_baku jsonb;
BEGIN
  SELECT jsonb_build_object(
    'id', p.id,
    'nama_toko', p.nama_toko,
    'tagline_toko', p.tagline_toko,
    'alamat_toko', p.alamat_toko,
    'telepon_toko', p.telepon_toko,
    'pajak_aktif', COALESCE(p.pajak_aktif, false),
    'pajak_persen', COALESCE(p.pajak_persen, 0),
    'service_aktif', COALESCE(p.service_aktif, false),
    'service_persen', COALESCE(p.service_persen, 0),
    'online_menu_theme', COALESCE(p.online_menu_theme, 'clean')
  )
  INTO v_profile
  FROM public.profiles p
  WHERE p.id = p_user_id;

  IF v_profile IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(k) ORDER BY COALESCE(k.urutan, 9999), k.nama), '[]'::jsonb)
  INTO v_kategori
  FROM public.kategori k
  WHERE k.user_id = p_user_id;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', m.id,
      'local_id', m.local_id,
      'user_id', m.user_id,
      'nama', m.nama,
      'kategori_local_id', m.kategori_local_id,
      'harga_jual', m.harga_jual,
      'pakai_resep', m.pakai_resep,
      'has_add_on', m.has_add_on,
      'stok', m.stok,
      'aktif', m.aktif,
      'is_available', m.is_available
    ) ORDER BY m.nama
  ), '[]'::jsonb)
  INTO v_menus
  FROM public.menus m
  WHERE m.user_id = p_user_id AND COALESCE(m.is_available, true) = true AND COALESCE(m.aktif, true) = true;

  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.nama), '[]'::jsonb)
  INTO v_add_ons
  FROM public.add_ons a
  WHERE a.user_id = p_user_id AND COALESCE(a.aktif, true) = true;

  SELECT COALESCE(jsonb_agg(to_jsonb(ma)), '[]'::jsonb)
  INTO v_menu_add_ons
  FROM public.menu_add_on_cross_ref ma
  WHERE ma.user_id = p_user_id;

  SELECT COALESCE(jsonb_agg(to_jsonb(rm)), '[]'::jsonb)
  INTO v_resep_menu
  FROM public.resep_menu rm
  WHERE rm.user_id = p_user_id;

  SELECT COALESCE(jsonb_agg(
    jsonb_build_object(
      'id', b.id,
      'local_id', b.local_id,
      'stok', b.stok
    )
  ), '[]'::jsonb)
  INTO v_bahan_baku
  FROM public.bahan_baku b
  WHERE b.user_id = p_user_id;

  RETURN jsonb_build_object(
    'profile', v_profile,
    'kategori', v_kategori,
    'menus', v_menus,
    'add_ons', v_add_ons,
    'menu_add_ons', v_menu_add_ons,
    'resep_menu', v_resep_menu,
    'bahan_baku', v_bahan_baku
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_public_online_menu(uuid) TO anon, authenticated;

DROP FUNCTION IF EXISTS public.submit_online_order(uuid, text, text, text, bigint);
DROP FUNCTION IF EXISTS public.submit_online_order(uuid, text, text, text, text, double precision);
DROP FUNCTION IF EXISTS public.submit_online_order(uuid, text, text, text, text, double precision, bigint, text);

CREATE OR REPLACE FUNCTION public.submit_online_order(
  p_user_id uuid,
  p_nama_pelanggan text,
  p_nomor_meja text,
  p_catatan text,
  p_items_json text,
  p_total_estimasi double precision,
  p_waktu_simpan bigint DEFAULT NULL,
  p_kode_antrean text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid := gen_random_uuid();
  v_local_id bigint := COALESCE(
    NULLIF(p_waktu_simpan, 0),
    floor(extract(epoch from clock_timestamp()) * 1000)::bigint
  );
  v_order_code text := COALESCE(
    NULLIF(trim(p_kode_antrean), ''),
    'WEB-' || lpad((abs(v_local_id) % 100000)::text, 5, '0')
  );
  v_raw_note text := NULLIF(trim(p_catatan), '');
  v_catatan text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'Toko tidak ditemukan';
  END IF;

  IF v_raw_note IS NULL THEN
    v_catatan := '[' || v_order_code || '] Pesanan Online Customer';
  ELSIF position(v_order_code in upper(v_raw_note)) > 0 THEN
    v_catatan := v_raw_note;
  ELSE
    v_catatan := '[' || v_order_code || '] ' || v_raw_note;
  END IF;

  INSERT INTO public.hold_orders (
    id, cloud_id, local_id, user_id,
    nama_pelanggan, nomor_meja, catatan, items_json,
    total_estimasi, waktu_simpan, updated_at
  ) VALUES (
    v_id, v_id, v_local_id, p_user_id,
    COALESCE(NULLIF(trim(p_nama_pelanggan), ''), 'Pelanggan Online'),
    COALESCE(NULLIF(trim(p_nomor_meja), ''), 'Online'),
    v_catatan,
    p_items_json,
    GREATEST(0, COALESCE(p_total_estimasi, 0)),
    v_local_id,
    now()
  );

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hold_orders' AND column_name = 'kode_antrean'
  ) THEN
    EXECUTE 'UPDATE public.hold_orders SET kode_antrean = $1 WHERE id = $2' USING v_order_code, v_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'hold_orders' AND column_name = 'no_order'
  ) THEN
    EXECUTE 'UPDATE public.hold_orders SET no_order = $1 WHERE id = $2' USING v_order_code, v_id;
  END IF;

  RETURN jsonb_build_object(
    'id', v_id,
    'local_id', v_local_id,
    'waktu_simpan', v_local_id,
    'kode_antrean', v_order_code,
    'no_order', v_order_code
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.submit_online_order(uuid, text, text, text, text, double precision, bigint, text) TO anon, authenticated;
`;

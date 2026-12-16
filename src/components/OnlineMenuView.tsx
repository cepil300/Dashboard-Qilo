import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Banknote,
  Check,
  CheckCircle2,
  Coffee,
  Copy,
  Loader2,
  MessageCircle,
  Minus,
  Plus,
  RefreshCw,
  Search,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import {
  adaptiveMutate,
  generateCloudId,
  generateLocalId,
  generateQueueCode,
  getErrorMessage,
  isMenuAvailable,
  normalizeOnlineMenuTheme,
  readOnlineMenuTheme,
  subscribeOnlineMenuRealtime,
  supabase,
  type AddOn,
  type BahanBaku,
  type Kategori,
  type MenuAddOnCrossRef,
  type MenuItem,
  type OnlineMenuTheme,
  type Profile,
  type ResepMenu,
} from '../lib/supabase';
import { formatNumber, formatRupiah } from '../utils/format';
import {
  computeMenuAvailability,
  decodeCatalogSnapshot,
  formatNoteWithOrderCode,
  getAddOnsForMenu,
  getRemainingOnlineQuotaForMenu,
  normalizeWhatsappPhone,
  validateCartAgainstBufferStock,
} from '../utils/menuAvailability';

export interface OnlineMenuInitialData {
  profile: Profile | null;
  kategoriList: Kategori[];
  menus: MenuItem[];
  addOns: AddOn[];
  menuAddOns: MenuAddOnCrossRef[];
  resepMenu: ResepMenu[];
  bahanBaku: Pick<BahanBaku, 'id' | 'cloud_id' | 'local_id' | 'stok'>[];
}

interface OnlineMenuViewProps {
  storeId: string;
  initialTable?: string;
  snapshotParam?: string;
  theme?: OnlineMenuTheme;
  initialData?: OnlineMenuInitialData;
  isPreview?: boolean;
  onExitPreview?: () => void;
  onOrderCreated?: () => Promise<void>;
}

interface CartItem {
  key: string;
  menu: MenuItem;
  qty: number;
  selectedAddOns: AddOn[];
  catatan: string;
}

interface ConfirmedOrderSummary {
  queueCode: string;
  customerName: string;
  orderType: 'DINE_IN' | 'TAKE_AWAY';
  tableNumber: string;
  items: CartItem[];
  subtotal: number;
  pajakAmount: number;
  serviceAmount: number;
  grandTotal: number;
  sentToCashier: boolean;
  note: string;
}

const sortKategori = (a: Kategori, b: Kategori) => {
  const diff = Number(a.urutan ?? 9999) - Number(b.urutan ?? 9999);
  if (diff !== 0) return diff;
  return (a.nama || '').localeCompare(b.nama || '', 'id-ID');
};

function normalizePublicMenu(m: MenuItem, cats: Kategori[]): MenuItem {
  const catName =
    m.kategori?.trim() ||
    (m.kategori_local_id !== null && m.kategori_local_id !== undefined
      ? cats.find((k) => k.local_id === m.kategori_local_id)?.nama
      : undefined) ||
    'Umum';
  const resolvedAvailable = isMenuAvailable(m);
  return {
    ...m,
    kategori: catName,
    stok_langsung: Number(m.stok_langsung ?? m.stok ?? 0),
    is_produk_jadi:
      typeof m.is_produk_jadi === 'boolean'
        ? m.is_produk_jadi
        : m.pakai_resep === false,
    is_available: resolvedAvailable,
    is_active: resolvedAvailable,
    aktif: resolvedAvailable,
  };
}

const REALTIME_REFRESH_DEBOUNCE_MS = 400;

const NEO_DOODLE_SHEET_URL = '/assets/aistudio/image_f3d7986f.png';
const NEO_DOODLE_SHEET_W = 1200;
const NEO_DOODLE_SHEET_H = 1599;

const NEO_DOODLE_SPRITES: readonly { x: number; y: number; w: number; h: number }[] = [
  { x: 27, y: 34, w: 258, h: 275 },
  { x: 326, y: 66, w: 263, h: 221 },
  { x: 611, y: 40, w: 290, h: 261 },
  { x: 927, y: 31, w: 249, h: 270 },
  { x: 49, y: 317, w: 220, h: 286 },
  { x: 300, y: 341, w: 302, h: 261 },
  { x: 614, y: 338, w: 286, h: 267 },
  { x: 915, y: 334, w: 268, h: 262 },
  { x: 19, y: 631, w: 280, h: 277 },
  { x: 314, y: 639, w: 278, h: 262 },
  { x: 627, y: 624, w: 263, h: 283 },
  { x: 924, y: 627, w: 248, h: 272 },
  { x: 26, y: 941, w: 267, h: 272 },
  { x: 335, y: 920, w: 239, h: 297 },
  { x: 600, y: 945, w: 296, h: 260 },
  { x: 911, y: 940, w: 275, h: 270 },
  { x: 16, y: 1247, w: 288, h: 269 },
  { x: 337, y: 1259, w: 267, h: 256 },
  { x: 604, y: 1268, w: 288, h: 252 },
  { x: 892, y: 1236, w: 279, h: 285 },
];

interface NeoDoodlePlacement {
  id: number;
  sprite: { x: number; y: number; w: number; h: number };
  leftPct: number;
  topPct: number;
  sizePx: number;
  rotateDeg: number;
  opacity: number;
  showOnMobile: boolean;
}

const MOBILE_ZIGZAG_SLOTS = new Set([
  '0-0',
  '0-4',
  '1-2',
  '2-0',
  '2-4',
  '3-2',
]);

function buildRandomNeoDoodles(): NeoDoodlePlacement[] {
  const shuffled = [...NEO_DOODLE_SPRITES];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }

  const cols = 5;
  const rows = 4;
  return shuffled.map((sprite, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const cellW = 92 / cols;
    const cellH = 82 / rows;
    const rawLeftPct = 2 + col * cellW + 1.5 + Math.random() * (cellW - 7);
    const leftPct = Math.min(84, Math.max(2, rawLeftPct));
    const topPct = 8 + row * cellH + Math.random() * (cellH - 8);
    const sizePx = Math.round(64 + Math.random() * 28);
    const rotateDeg = Math.round((Math.random() - 0.5) * 32);
    const opacity = Number((0.18 + Math.random() * 0.1).toFixed(2));
    return {
      id: idx,
      sprite,
      leftPct: Number(leftPct.toFixed(1)),
      topPct: Number(topPct.toFixed(1)),
      sizePx,
      rotateDeg,
      opacity,
      showOnMobile: MOBILE_ZIGZAG_SLOTS.has(`${row}-${col}`),
    };
  });
}

function reconcileCartWithCatalog(
  currentCart: CartItem[],
  latestMenus: MenuItem[],
  latestAddOns: AddOn[],
  latestResep: ResepMenu[],
  latestBahan: Pick<BahanBaku, 'id' | 'cloud_id' | 'local_id' | 'stok'>[]
): {
  nextCart: CartItem[];
  changed: boolean;
  unavailableNames: string[];
  outOfStockNames: string[];
  adjustedNames: string[];
} {
  const nextCart: CartItem[] = [];
  let changed = false;
  const unavailableNames: string[] = [];
  const outOfStockNames: string[] = [];
  const adjustedNames: string[] = [];
  const seenUnavailable = new Set<string>();
  const seenOutOfStock = new Set<string>();
  const seenAdjusted = new Set<string>();

  for (const item of currentCart) {
    const freshMenu = latestMenus.find((m) => m.id === item.menu.id);
    if (!freshMenu || !isMenuAvailable(freshMenu)) {
      changed = true;
      if (!seenUnavailable.has(item.menu.nama)) {
        seenUnavailable.add(item.menu.nama);
        unavailableNames.push(item.menu.nama);
      }
      continue;
    }

    const avail = computeMenuAvailability(freshMenu, latestResep, latestBahan);
    if (!avail.isAvailableOnline || avail.maxOnlineQty <= 0) {
      changed = true;
      if (!seenOutOfStock.has(freshMenu.nama)) {
        seenOutOfStock.add(freshMenu.nama);
        outOfStockNames.push(freshMenu.nama);
      }
      continue;
    }

    let nextQty = item.qty;
    if (avail.hasStockLimit) {
      const allowedForItem = getRemainingOnlineQuotaForMenu(
        freshMenu,
        nextCart,
        latestResep,
        latestBahan
      );
      if (allowedForItem <= 0) {
        changed = true;
        if (!seenOutOfStock.has(freshMenu.nama)) {
          seenOutOfStock.add(freshMenu.nama);
          outOfStockNames.push(freshMenu.nama);
        }
        continue;
      }
      if (nextQty > allowedForItem) {
        nextQty = allowedForItem;
        changed = true;
        if (!seenAdjusted.has(freshMenu.nama)) {
          seenAdjusted.add(freshMenu.nama);
          adjustedNames.push(freshMenu.nama);
        }
      }
    }

    const nextAddOns: AddOn[] = [];
    let addOnsChanged = false;
    for (const oldAo of item.selectedAddOns) {
      const freshAo = latestAddOns.find((ao) => ao.id === oldAo.id);
      if (!freshAo || freshAo.aktif === false) {
        addOnsChanged = true;
        continue;
      }
      const oldPrice = Number(oldAo.harga_tambahan ?? oldAo.harga ?? 0);
      const newPrice = Number(freshAo.harga_tambahan ?? freshAo.harga ?? 0);
      if (freshAo.nama !== oldAo.nama || oldPrice !== newPrice) {
        addOnsChanged = true;
      }
      nextAddOns.push(freshAo);
    }

    const menuChanged =
      freshMenu.nama !== item.menu.nama ||
      Number(freshMenu.harga_jual ?? 0) !== Number(item.menu.harga_jual ?? 0) ||
      Boolean(freshMenu.is_produk_jadi) !== Boolean(item.menu.is_produk_jadi) ||
      Number(freshMenu.stok_langsung ?? 0) !== Number(item.menu.stok_langsung ?? 0) ||
      isMenuAvailable(freshMenu) !== isMenuAvailable(item.menu);

    if (nextQty !== item.qty || menuChanged || addOnsChanged) {
      changed = true;
      nextCart.push({
        ...item,
        menu: freshMenu,
        qty: nextQty,
        selectedAddOns: nextAddOns,
      });
    } else {
      nextCart.push(item);
    }
  }

  return { nextCart, changed, unavailableNames, outOfStockNames, adjustedNames };
}

export function OnlineMenuView({
  storeId,
  initialTable = '',
  snapshotParam = '',
  theme,
  initialData,
  isPreview = false,
  onExitPreview,
  onOrderCreated,
}: OnlineMenuViewProps) {
  const [loading, setLoading] = useState(!initialData);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [usingSnapshotFallback, setUsingSnapshotFallback] = useState(false);

  const [storeProfile, setStoreProfile] = useState<Profile | null>(
    initialData?.profile ?? null
  );
  const [kategoriList, setKategoriList] = useState<Kategori[]>(
    initialData?.kategoriList ?? []
  );
  const [menus, setMenus] = useState<MenuItem[]>(
    () => (initialData?.menus ?? []).filter((m) => isMenuAvailable(m))
  );
  const [addOns, setAddOns] = useState<AddOn[]>(initialData?.addOns ?? []);
  const [menuAddOns, setMenuAddOns] = useState<MenuAddOnCrossRef[]>(
    initialData?.menuAddOns ?? []
  );
  const [resepMenu, setResepMenu] = useState<ResepMenu[]>(
    initialData?.resepMenu ?? []
  );
  const [bahanBaku, setBahanBaku] = useState<
    Pick<BahanBaku, 'id' | 'cloud_id' | 'local_id' | 'stok'>[]
  >(initialData?.bahanBaku ?? []);

  // Catalog filters
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [desktopSearchOpen, setDesktopSearchOpen] = useState(false);
  const desktopSearchBoxRef = useRef<HTMLDivElement | null>(null);
  const desktopSearchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!desktopSearchOpen) return;
    desktopSearchInputRef.current?.focus();

    const handlePointerDown = (event: MouseEvent) => {
      if (
        desktopSearchBoxRef.current &&
        !desktopSearchBoxRef.current.contains(event.target as Node) &&
        !searchQuery.trim()
      ) {
        setDesktopSearchOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [desktopSearchOpen, searchQuery]);

  // Item customization modal
  const [detailMenu, setDetailMenu] = useState<MenuItem | null>(null);
  const [detailQty, setDetailQty] = useState(1);
  const [detailAddonIds, setDetailAddonIds] = useState<string[]>([]);
  const [detailNote, setDetailNote] = useState('');

  // Cart & checkout drawer
  const [cart, setCart] = useState<CartItem[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [customerName, setCustomerName] = useState('');
  const [orderType, setOrderType] = useState<'DINE_IN' | 'TAKE_AWAY'>('DINE_IN');
  const [tableNumber, setTableNumber] = useState(initialTable);
  const [orderNote, setOrderNote] = useState('');
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [submitNotice, setSubmitNotice] = useState<string | null>(null);
  const [copiedSummary, setCopiedSummary] = useState(false);
  const [confirmedOrder, setConfirmedOrder] =
    useState<ConfirmedOrderSummary | null>(null);
  const [justAddedId, setJustAddedId] = useState<string | null>(null);
  const [stockNotice, setStockNotice] = useState<string | null>(null);

  const isMountedRef = useRef(true);
  const cartRef = useRef<CartItem[]>(cart);
  cartRef.current = cart;
  const detailMenuRef = useRef<MenuItem | null>(detailMenu);
  detailMenuRef.current = detailMenu;
  const kategoriListRef = useRef<Kategori[]>(kategoriList);
  kategoriListRef.current = kategoriList;
  const stockNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const silentRefreshInFlightRef = useRef(false);
  const silentRefreshQueuedRef = useRef(false);
  const loadStoreMenuRef = useRef<(options?: { silent?: boolean }) => Promise<void>>(
    async () => {}
  );

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (stockNoticeTimerRef.current) {
        clearTimeout(stockNoticeTimerRef.current);
        stockNoticeTimerRef.current = null;
      }
    };
  }, []);

  const showStockLimitNotice = useCallback(
    (msg = 'Stok tinggal 5 porsi, khusus pesan langsung di kasir ya') => {
      if (stockNoticeTimerRef.current) {
        clearTimeout(stockNoticeTimerRef.current);
      }
      setStockNotice(msg);
      stockNoticeTimerRef.current = setTimeout(() => {
        setStockNotice((curr) => (curr === msg ? null : curr));
        stockNoticeTimerRef.current = null;
      }, 3500);
    },
    []
  );

  useEffect(() => {
    setTableNumber(initialTable);
  }, [initialTable]);

  useEffect(() => {
    if (!initialData) return;
    setStoreProfile(initialData.profile);
    setKategoriList(initialData.kategoriList);
    setMenus(initialData.menus.filter((m) => isMenuAvailable(m)));
    setAddOns(initialData.addOns);
    setMenuAddOns(initialData.menuAddOns);
    setResepMenu(initialData.resepMenu);
    setBahanBaku(initialData.bahanBaku);
    setUsingSnapshotFallback(false);
    setLoading(false);
    setLoadError(null);
  }, [initialData]);

  const loadStoreMenu = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (!storeId && !snapshotParam) {
        if (!silent && isMountedRef.current) {
          setLoadError('Tautan toko tidak valid.');
          setLoading(false);
        }
        return;
      }

      if (silent) {
        if (silentRefreshInFlightRef.current) {
          silentRefreshQueuedRef.current = true;
          return;
        }
        silentRefreshInFlightRef.current = true;
      } else {
        setLoading(true);
        setLoadError(null);
        setUsingSnapshotFallback(false);
      }

      try {
        if (storeId) {
          // 1. Try public SECURITY DEFINER RPC (safe for anonymous customers when enabled)
          const { data: rpcData, error: rpcErr } = await supabase.rpc(
            'get_public_online_menu',
            { p_user_id: storeId }
          );

          if (!rpcErr && rpcData && typeof rpcData === 'object') {
            if (!isMountedRef.current) return;
            const payload = rpcData as {
              profile?: Profile | null;
              kategori?: Kategori[];
              menus?: MenuItem[];
              add_ons?: AddOn[];
              menu_add_ons?: MenuAddOnCrossRef[];
              resep_menu?: ResepMenu[];
              bahan_baku?: Pick<BahanBaku, 'id' | 'cloud_id' | 'local_id' | 'stok'>[];
            };
            const cats = (payload.kategori ?? []).slice().sort(sortKategori);
            let resolvedRpcProfile = payload.profile ?? null;
            if (resolvedRpcProfile && !resolvedRpcProfile.online_menu_theme) {
              try {
                const { data: themeRow } = await supabase
                  .from('profiles')
                  .select('online_menu_theme')
                  .eq('id', storeId)
                  .maybeSingle();
                const remoteTheme = (themeRow as { online_menu_theme?: OnlineMenuTheme | null } | null)
                  ?.online_menu_theme;
                if (remoteTheme && isMountedRef.current) {
                  resolvedRpcProfile = { ...resolvedRpcProfile, online_menu_theme: remoteTheme };
                }
              } catch {
                // Abaikan jika tabel profiles dibatasi RLS
              }
            }
            if (!isMountedRef.current) return;
            setStoreProfile(resolvedRpcProfile);
            setKategoriList(cats);
            setMenus(
              (payload.menus ?? [])
                .filter((m) => isMenuAvailable(m))
                .map((m) => normalizePublicMenu(m, cats))
            );
            setAddOns((payload.add_ons ?? []).filter((ao) => ao.aktif !== false));
            setMenuAddOns(payload.menu_add_ons ?? []);
            setResepMenu(
              (payload.resep_menu ?? []).map((r) => ({
                ...r,
                bahan_local_id: r.bahan_local_id ?? r.bahan_baku_local_id ?? null,
              }))
            );
            setBahanBaku(payload.bahan_baku ?? []);
            if (!silent) {
              setLoading(false);
            }
            return;
          }

          // 2. Fallback to direct Supabase reads (works when browser has an authenticated session)
          const [
            profileRes,
            katRes,
            menuRes,
            addOnRes,
            crossRefRes,
            resepRes,
            bahanRes,
          ] = await Promise.all([
            supabase
              .from('profiles')
              .select('*')
              .eq('id', storeId)
              .maybeSingle(),
            supabase.from('kategori').select('*').eq('user_id', storeId),
            supabase
              .from('menus')
              .select('*')
              .eq('user_id', storeId)
              .order('nama', { ascending: true }),
            supabase
              .from('add_ons')
              .select('*')
              .eq('user_id', storeId)
              .order('nama', { ascending: true }),
            supabase
              .from('menu_add_on_cross_ref')
              .select('*')
              .eq('user_id', storeId),
            supabase.from('resep_menu').select('*').eq('user_id', storeId),
            supabase
              .from('bahan_baku')
              .select('id, local_id, stok')
              .eq('user_id', storeId),
          ]);

          const loadedCats = ((katRes.data as Kategori[]) ?? []).slice().sort(sortKategori);
          const loadedMenus = ((menuRes.data as MenuItem[]) ?? [])
            .filter((m) => isMenuAvailable(m))
            .map((m) => normalizePublicMenu(m, loadedCats));

          if (profileRes.data || !menuRes.error) {
            if (!isMountedRef.current) return;
            setStoreProfile((profileRes.data as Profile | null) ?? null);
            setKategoriList(loadedCats);
            setMenus(loadedMenus);
            setAddOns(
              ((addOnRes.data as AddOn[]) ?? []).filter((ao) => ao.aktif !== false)
            );
            setMenuAddOns((crossRefRes.data as MenuAddOnCrossRef[]) ?? []);
            setResepMenu(
              ((resepRes.data as ResepMenu[]) ?? []).map((r) => ({
                ...r,
                bahan_local_id: r.bahan_local_id ?? r.bahan_baku_local_id ?? null,
              }))
            );
            setBahanBaku(
              (bahanRes.data as Pick<BahanBaku, 'id' | 'local_id' | 'stok'>[]) ?? []
            );
            if (!silent) {
              setLoading(false);
            }
            return;
          }
        }

        if (silent) {
          return;
        }

        // 3. Fallback to compact embedded snapshot (#c=...) when Private-Only RLS blocks anonymous reads
        if (snapshotParam) {
          const decoded = await decodeCatalogSnapshot(snapshotParam, storeId || 'public');
          if (decoded && isMountedRef.current) {
            setStoreProfile(decoded.profile);
            setKategoriList(decoded.kategoriList);
            setMenus(decoded.menus);
            setAddOns(decoded.addOns);
            setMenuAddOns(decoded.menuAddOns);
            setResepMenu([]);
            setBahanBaku([]);
            setUsingSnapshotFallback(true);
            setLoading(false);
            return;
          }
        }

        if (isMountedRef.current) {
          setLoadError(
            'Menu toko belum dapat diakses publik. Pastikan fungsi get_public_online_menu sudah dijalankan di Supabase atau gunakan tautan katalog lengkap dari Backoffice.'
          );
        }
      } catch (err: unknown) {
        if (silent) {
          return;
        }
        if (snapshotParam) {
          const decoded = await decodeCatalogSnapshot(snapshotParam, storeId || 'public');
          if (decoded && isMountedRef.current) {
            setStoreProfile(decoded.profile);
            setKategoriList(decoded.kategoriList);
            setMenus(decoded.menus);
            setAddOns(decoded.addOns);
            setMenuAddOns(decoded.menuAddOns);
            setResepMenu([]);
            setBahanBaku([]);
            setUsingSnapshotFallback(true);
            setLoading(false);
            return;
          }
        }
        if (isMountedRef.current) {
          setLoadError(
            getErrorMessage(err, 'Gagal memuat daftar menu toko dari server.')
          );
        }
      } finally {
        if (silent) {
          silentRefreshInFlightRef.current = false;
          if (silentRefreshQueuedRef.current && isMountedRef.current) {
            silentRefreshQueuedRef.current = false;
            void loadStoreMenuRef.current({ silent: true });
          }
        } else if (isMountedRef.current) {
          setLoading(false);
        }
      }
    },
    [storeId, snapshotParam]
  );

  loadStoreMenuRef.current = loadStoreMenu;

  useEffect(() => {
    if (initialData) return;
    void loadStoreMenu();
  }, [initialData, loadStoreMenu]);

  const resolvedOwnerId =
    !loading && !loadError && !usingSnapshotFallback
      ? (storeProfile?.id || storeId || '').trim()
      : '';

  // Langganan Supabase Realtime dengan debounce agar silent refresh efisien saat banyak perubahan stok sekaligus
  useEffect(() => {
    if (!resolvedOwnerId || resolvedOwnerId === 'public') return;

    let disposed = false;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleSilentRefresh = () => {
      if (disposed) return;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (!disposed) {
          void loadStoreMenuRef.current({ silent: true });
        }
      }, REALTIME_REFRESH_DEBOUNCE_MS);
    };

    const channel = subscribeOnlineMenuRealtime(resolvedOwnerId, (event) => {
      if (disposed) return;

      if (event.table === 'profiles' && event.newRecord) {
        setStoreProfile((prev) =>
          prev
            ? { ...prev, ...(event.newRecord as Partial<Profile>) }
            : (event.newRecord as unknown as Profile)
        );
        return;
      }

      if (event.table === 'menus') {
        if (event.eventType === 'DELETE' && event.oldRecord?.id) {
          const deletedId = String(event.oldRecord.id);
          setMenus((prev) => prev.filter((m) => m.id !== deletedId));
        } else if (event.newRecord?.id) {
          const incoming = event.newRecord as unknown as MenuItem;
          if (!isMenuAvailable(incoming)) {
            setMenus((prev) => prev.filter((m) => m.id !== incoming.id));
          } else {
            setMenus((prev) => {
              const exists = prev.some((m) => m.id === incoming.id);
              if (!exists) return prev;
              return prev.map((m) =>
                m.id === incoming.id
                  ? normalizePublicMenu({ ...m, ...incoming }, kategoriListRef.current)
                  : m
              );
            });
          }
        }
      }

      scheduleSilentRefresh();
    });

    return () => {
      disposed = true;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      void supabase.removeChannel(channel);
    };
  }, [resolvedOwnerId]);

  // Safety check keranjang & modal detail saat daftar menu/harga/stok bahan baku berubah real-time
  useEffect(() => {
    if (loading || usingSnapshotFallback) return;

    const currentCart = cartRef.current;
    let effectiveCart = currentCart;
    let noticeToShow: string | null = null;

    if (currentCart.length > 0) {
      const { nextCart, changed, unavailableNames, outOfStockNames, adjustedNames } =
        reconcileCartWithCatalog(
          currentCart,
          menus,
          addOns,
          resepMenu,
          bahanBaku
        );
      if (changed) {
        effectiveCart = nextCart;
        setCart(nextCart);
      }
      if (unavailableNames.length > 0 && outOfStockNames.length === 0 && adjustedNames.length === 0) {
        noticeToShow = `Menu ${unavailableNames.join(', ')} sedang tidak tersedia, keranjang telah disesuaikan`;
      } else if (outOfStockNames.length > 0 && unavailableNames.length === 0 && adjustedNames.length === 0) {
        noticeToShow = `Stok ${outOfStockNames.join(', ')} baru saja habis, keranjang telah disesuaikan`;
      } else if (adjustedNames.length > 0 && unavailableNames.length === 0 && outOfStockNames.length === 0) {
        noticeToShow = `Stok ${adjustedNames.join(', ')} berkurang, jumlah di keranjang telah disesuaikan`;
      } else if (
        unavailableNames.length > 0 ||
        outOfStockNames.length > 0 ||
        adjustedNames.length > 0
      ) {
        const affected = Array.from(
          new Set([...unavailableNames, ...outOfStockNames, ...adjustedNames])
        ).join(', ');
        noticeToShow = `Ketersediaan ${affected} baru saja berubah, keranjang telah disesuaikan`;
      }
    }

    const openDetail = detailMenuRef.current;
    if (openDetail) {
      const freshDetail = menus.find((m) => m.id === openDetail.id);
      const detailAvail = freshDetail
        ? computeMenuAvailability(freshDetail, resepMenu, bahanBaku)
        : null;
      if (!freshDetail || !isMenuAvailable(freshDetail) || !detailAvail?.isAvailableOnline) {
        setDetailMenu(null);
        if (!noticeToShow) {
          noticeToShow =
            !freshDetail || !isMenuAvailable(freshDetail)
              ? `Menu ${openDetail.nama} sedang tidak tersedia, silakan pilih menu lain`
              : `Stok ${openDetail.nama} baru saja habis, silakan pilih menu lain`;
        }
      } else {
        const detailChanged =
          freshDetail.nama !== openDetail.nama ||
          Number(freshDetail.harga_jual ?? 0) !== Number(openDetail.harga_jual ?? 0) ||
          Number(freshDetail.stok_langsung ?? 0) !== Number(openDetail.stok_langsung ?? 0);
        if (detailChanged) {
          setDetailMenu(freshDetail);
        }
        setDetailAddonIds((prevIds) => {
          const activeIds = prevIds.filter((id) => addOns.some((ao) => ao.id === id));
          return activeIds.length === prevIds.length ? prevIds : activeIds;
        });
        if (detailAvail.hasStockLimit) {
          const maxAddable = getRemainingOnlineQuotaForMenu(
            freshDetail,
            effectiveCart,
            resepMenu,
            bahanBaku
          );
          if (maxAddable > 0) {
            setDetailQty((q) => Math.min(q, maxAddable));
          }
        }
      }
    }

    if (noticeToShow) {
      showStockLimitNotice(noticeToShow);
    }
  }, [menus, addOns, resepMenu, bahanBaku, loading, usingSnapshotFallback, showStockLimitNotice]);

  const activeMenus = useMemo(
    () => menus.filter((m) => isMenuAvailable(m)),
    [menus]
  );

  const categories = useMemo(() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    kategoriList.forEach((k) => {
      const name = (k.nama || '').trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        ordered.push(name);
      }
    });
    const extra: string[] = [];
    activeMenus.forEach((m) => {
      const name = (m.kategori || '').trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        extra.push(name);
      }
    });
    return [...ordered, ...extra.sort()];
  }, [kategoriList, activeMenus]);

  const enrichedMenus = useMemo(() => {
    const items = activeMenus.map((menu) => ({
      menu,
      availability: computeMenuAvailability(menu, resepMenu, bahanBaku),
      linkedAddOns: getAddOnsForMenu(menu, addOns, menuAddOns),
    }));
    const getSortTier = (entry: (typeof items)[number]) => {
      if (isMenuAvailable(entry.menu) && entry.availability.isAvailableOnline) return 0;
      if (entry.availability.stokAktual > 0) return 1; // Pesan di Kasir
      return 2; // Stok Habis
    };
    return items.slice().sort((a, b) => getSortTier(a) - getSortTier(b));
  }, [activeMenus, resepMenu, bahanBaku, addOns, menuAddOns]);

  const filteredMenus = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedMenus.filter(({ menu }) => {
      if (
        selectedCategory !== 'ALL' &&
        (menu.kategori || '').trim() !== selectedCategory
      ) {
        return false;
      }
      if (!q) return true;
      return (
        (menu.nama || '').toLowerCase().includes(q) ||
        (menu.kategori || '').toLowerCase().includes(q)
      );
    });
  }, [enrichedMenus, searchQuery, selectedCategory]);

  const cartSummary = useMemo(() => {
    let totalQty = 0;
    let subtotal = 0;
    for (const item of cart) {
      const addOnPerUnit = item.selectedAddOns.reduce(
        (sum, ao) => sum + Number(ao.harga_tambahan ?? ao.harga ?? 0),
        0
      );
      const unitPrice = Number(item.menu.harga_jual ?? 0) + addOnPerUnit;
      totalQty += item.qty;
      subtotal += unitPrice * item.qty;
    }

    const servicePct = storeProfile?.service_aktif
      ? Math.max(0, Number(storeProfile.service_persen ?? 0))
      : 0;
    const pajakPct = storeProfile?.pajak_aktif
      ? Math.max(0, Number(storeProfile.pajak_persen ?? 0))
      : 0;

    const serviceAmount = Math.round((subtotal * servicePct) / 100);
    const pajakAmount = Math.round(((subtotal + serviceAmount) * pajakPct) / 100);
    const grandTotal = subtotal + serviceAmount + pajakAmount;

    return {
      totalQty,
      subtotal,
      servicePct,
      serviceAmount,
      pajakPct,
      pajakAmount,
      grandTotal,
    };
  }, [cart, storeProfile]);

  const addToCart = (
    menu: MenuItem,
    qty: number,
    selectedAddOns: AddOn[],
    note: string
  ): boolean => {
    const remainingQuota = getRemainingOnlineQuotaForMenu(
      menu,
      cart,
      resepMenu,
      bahanBaku
    );
    if (remainingQuota <= 0) {
      showStockLimitNotice('Stok tinggal 5 porsi, khusus pesan langsung di kasir ya');
      return false;
    }

    const qtyToAdd = Math.min(Math.max(1, qty), remainingQuota);
    if (qtyToAdd < qty) {
      showStockLimitNotice('Stok tinggal 5 porsi, khusus pesan langsung di kasir ya');
    }

    const cleanNote = note.trim();
    const sortedAddonIds = selectedAddOns
      .map((a) => a.id)
      .sort()
      .join(',');
    const key = `${menu.id}::${sortedAddonIds}::${cleanNote.toLowerCase()}`;

    setCart((prev) => {
      const liveRemaining = getRemainingOnlineQuotaForMenu(
        menu,
        prev,
        resepMenu,
        bahanBaku
      );
      if (liveRemaining <= 0) return prev;
      const safeAdd = Math.min(qtyToAdd, liveRemaining);
      const idx = prev.findIndex((c) => c.key === key);
      if (idx >= 0) {
        return prev.map((c, i) => (i === idx ? { ...c, qty: c.qty + safeAdd } : c));
      }
      return [
        ...prev,
        {
          key,
          menu,
          qty: safeAdd,
          selectedAddOns,
          catatan: cleanNote,
        },
      ];
    });

    setJustAddedId(menu.id);
    setTimeout(() => {
      setJustAddedId((curr) => (curr === menu.id ? null : curr));
    }, 900);
    return true;
  };

  const handleCardAction = (menu: MenuItem, linkedAddOns: AddOn[], openAlways = false) => {
    const avail = computeMenuAvailability(menu, resepMenu, bahanBaku);
    if (!avail.isAvailableOnline) return;

    const remainingQuota = getRemainingOnlineQuotaForMenu(
      menu,
      cart,
      resepMenu,
      bahanBaku
    );
    if (remainingQuota <= 0) {
      showStockLimitNotice('Stok tinggal 5 porsi, khusus pesan langsung di kasir ya');
      return;
    }

    if (!openAlways && linkedAddOns.length === 0) {
      addToCart(menu, 1, [], '');
      return;
    }
    setDetailMenu(menu);
    setDetailQty(1);
    setDetailAddonIds([]);
    setDetailNote('');
  };

  const handleConfirmDetailModal = (e: FormEvent) => {
    e.preventDefault();
    if (!detailMenu) return;
    const remainingQuota = getRemainingOnlineQuotaForMenu(
      detailMenu,
      cart,
      resepMenu,
      bahanBaku
    );
    if (remainingQuota <= 0) {
      showStockLimitNotice('Stok tinggal 5 porsi, khusus pesan langsung di kasir ya');
      setDetailMenu(null);
      return;
    }
    const chosenAddOns = addOns.filter((ao) => detailAddonIds.includes(ao.id));
    addToCart(
      detailMenu,
      Math.min(Math.max(1, detailQty), remainingQuota),
      chosenAddOns,
      detailNote
    );
    setDetailMenu(null);
  };

  const updateCartQty = (key: string, delta: number) => {
    if (delta > 0) {
      const target = cart.find((c) => c.key === key);
      if (!target) return;
      const remaining = getRemainingOnlineQuotaForMenu(
        target.menu,
        cart,
        resepMenu,
        bahanBaku
      );
      if (remaining <= 0) {
        showStockLimitNotice('Stok tinggal 5 porsi, khusus pesan langsung di kasir ya');
        return;
      }
      const allowedDelta = Math.min(delta, remaining);
      setCart((prev) =>
        prev.map((c) => (c.key === key ? { ...c, qty: c.qty + allowedDelta } : c))
      );
      return;
    }

    setCart((prev) =>
      prev
        .map((c) => (c.key === key ? { ...c, qty: c.qty + delta } : c))
        .filter((c) => c.qty > 0)
    );
  };

  const removeCartItem = (key: string) => {
    setCart((prev) => prev.filter((c) => c.key !== key));
  };

  const buildOrderText = (itemsList: CartItem[], code?: string) => {
    const storeLabel = storeProfile?.nama_toko?.trim() || 'Kedai Qilo';
    const lines: string[] = [
      `Halo ${storeLabel}, saya ingin pesan:`,
      ...(code ? [`No. Pesanan: ${code}`] : []),
      `Nama: ${customerName.trim() || 'Pelanggan'}`,
      orderType === 'DINE_IN'
        ? `Tipe: Dine In${tableNumber.trim() ? ` (Meja ${tableNumber.trim()})` : ''}`
        : 'Tipe: Take Away',
      'Pembayaran: Bayar di Kasir',
      '',
      'Daftar Pesanan:',
    ];

    for (const item of itemsList) {
      const addOnPerUnit = item.selectedAddOns.reduce(
        (s, a) => s + Number(a.harga_tambahan ?? a.harga ?? 0),
        0
      );
      const lineTotal = (Number(item.menu.harga_jual ?? 0) + addOnPerUnit) * item.qty;
      lines.push(`- ${item.qty}x ${item.menu.nama} (${formatRupiah(lineTotal)})`);
      if (item.selectedAddOns.length > 0) {
        lines.push(
          `  + Topping: ${item.selectedAddOns.map((a) => a.nama).join(', ')}`
        );
      }
      if (item.catatan) {
        lines.push(`  Catatan: ${item.catatan}`);
      }
    }

    if (orderNote.trim()) {
      lines.push('', `Catatan Tambahan: ${orderNote.trim()}`);
    }

    lines.push('', `Subtotal: ${formatRupiah(cartSummary.subtotal)}`);
    if (cartSummary.serviceAmount > 0) {
      lines.push(
        `Service (${cartSummary.servicePct}%): ${formatRupiah(cartSummary.serviceAmount)}`
      );
    }
    if (cartSummary.pajakAmount > 0) {
      lines.push(
        `Pajak (${cartSummary.pajakPct}%): ${formatRupiah(cartSummary.pajakAmount)}`
      );
    }
    lines.push(`Total Bayar di Kasir: ${formatRupiah(cartSummary.grandTotal)}`);
    return lines.join('\n');
  };

  const whatsappPhone = normalizeWhatsappPhone(storeProfile?.telepon_toko);
  const whatsappHref = useMemo(() => {
    if (!whatsappPhone || cart.length === 0) return null;
    const text = buildOrderText(cart);
    return `https://wa.me/${whatsappPhone}?text=${encodeURIComponent(text)}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [whatsappPhone, cart, customerName, orderType, tableNumber, orderNote, cartSummary]);

  const handleCopySummary = async () => {
    if (cart.length === 0) return;
    try {
      await navigator.clipboard.writeText(buildOrderText(cart));
      setCopiedSummary(true);
      setTimeout(() => setCopiedSummary(false), 2000);
    } catch {
      setSubmitNotice('Gagal menyalin ke clipboard browser.');
    }
  };

  const handleSubmitOrderToCashier = async (e: FormEvent) => {
    e.preventDefault();
    if (cart.length === 0) return;

    const cleanName = customerName.trim();
    if (!cleanName) {
      setSubmitNotice('Mohon masukkan nama Anda sebelum mengirim pesanan.');
      return;
    }

    setSubmittingOrder(true);
    setSubmitNotice(null);

    // Validasi ulang stok & buffer online sebelum mengirim pesanan
    let latestMenus = menus;
    let latestResep = resepMenu;
    let latestBahan = bahanBaku;
    let rpcFetchedMenus = false;

    if (!usingSnapshotFallback && storeId) {
      try {
        const { data: freshRpc } = await supabase.rpc('get_public_online_menu', {
          p_user_id: storeId,
        });
        if (freshRpc && typeof freshRpc === 'object') {
          const payload = freshRpc as {
            kategori?: Kategori[];
            menus?: MenuItem[];
            resep_menu?: ResepMenu[];
            bahan_baku?: Pick<BahanBaku, 'id' | 'cloud_id' | 'local_id' | 'stok'>[];
          };
          const freshCats = (payload.kategori ?? kategoriList).slice().sort(sortKategori);
          if (Array.isArray(payload.menus)) {
            rpcFetchedMenus = true;
            latestMenus = payload.menus.map((m) => normalizePublicMenu(m, freshCats));
            setMenus(latestMenus.filter((m) => isMenuAvailable(m)));
          }
          if (Array.isArray(payload.resep_menu)) {
            latestResep = payload.resep_menu.map((r) => ({
              ...r,
              bahan_local_id: r.bahan_local_id ?? r.bahan_baku_local_id ?? null,
            }));
            setResepMenu(latestResep);
          }
          if (Array.isArray(payload.bahan_baku)) {
            latestBahan = payload.bahan_baku;
            setBahanBaku(latestBahan);
          }
        }
      } catch {
        // Gunakan state lokal terakhir jika refresh gagal
      }
    }

    const cartWithLatestMenu = cart.map((item) => {
      const freshMenu = latestMenus.find((m) => m.id === item.menu.id);
      if (freshMenu) return { ...item, menu: freshMenu };
      return rpcFetchedMenus
        ? { ...item, menu: { ...item.menu, is_available: false, aktif: false } }
        : item;
    });

    const validation = validateCartAgainstBufferStock(
      cartWithLatestMenu,
      latestResep,
      latestBahan
    );
    if (!validation.valid) {
      setSubmitNotice(
        validation.errorMessage ||
          'Jumlah pesanan melebihi sisa stok online yang tersedia.'
      );
      setSubmittingOrder(false);
      return;
    }

    const payloadItems = cart.map((item) => {
      const baseMenuPrice = Math.max(0, Math.round(Number(item.menu.harga_jual ?? 0)));
      const addOnTotal = Math.max(
        0,
        Math.round(
          item.selectedAddOns.reduce(
            (s, a) => s + Number(a.harga_tambahan ?? a.harga ?? 0),
            0
          )
        )
      );
      const unitHarga = baseMenuPrice + addOnTotal;
      const combinedNote = [item.catatan, orderNote.trim()]
        .filter(Boolean)
        .join(' · ');
      const numericMenuLocalId =
        item.menu.local_id !== null &&
        item.menu.local_id !== undefined &&
        Number.isFinite(Number(item.menu.local_id))
          ? Math.round(Number(item.menu.local_id))
          : 0;
      const numericAddOnIds = item.selectedAddOns
        .map((ao) => Number(ao.local_id ?? 0))
        .filter((id) => Number.isFinite(id) && id > 0)
        .map((id) => Math.round(id));
      const addOnsSummary = item.selectedAddOns.map((ao) => ao.nama).join(', ');

      return {
        menuId: numericMenuLocalId,
        namaMenu: item.menu.nama,
        hargaMenu: baseMenuPrice,
        addOnIds: numericAddOnIds,
        addOnsSummary,
        hargaTambahanAddOn: addOnTotal,
        catatan: combinedNote,
        qty: item.qty,
        menu_id: item.menu.id,
        ...(numericMenuLocalId > 0 ? { menu_local_id: numericMenuLocalId } : {}),
        nama: item.menu.nama,
        harga: unitHarga,
        subtotal: unitHarga * item.qty,
        pakai_resep: !item.menu.is_produk_jadi,
        is_produk_jadi: Boolean(item.menu.is_produk_jadi),
        ...(item.selectedAddOns.length > 0
          ? {
              add_ons: item.selectedAddOns.map((ao) => ({
                id: ao.id,
                add_on_id: ao.id,
                add_on_local_id: ao.local_id ?? undefined,
                nama: ao.nama,
                harga: Number(ao.harga_tambahan ?? ao.harga ?? 0),
                qty: 1,
              })),
            }
          : {}),
      };
    });

    const itemsJson = JSON.stringify(payloadItems);
    const mejaLabel =
      orderType === 'DINE_IN'
        ? tableNumber.trim()
          ? `Meja ${tableNumber.trim()}`
          : 'Dine In'
        : 'Take Away';
    const orderTimestamp = generateLocalId();
    const queueCode = generateQueueCode();
    const noteText = orderNote.trim() || 'Pesanan Online Customer';
    const noteWithCode = formatNoteWithOrderCode(noteText, queueCode);

    try {
      const { error: rpcV2Err } = await supabase.rpc('submit_online_order', {
        p_user_id: storeId,
        p_nama_pelanggan: cleanName,
        p_nomor_meja: mejaLabel,
        p_catatan: noteWithCode,
        p_items_json: itemsJson,
        p_total_estimasi: cartSummary.grandTotal,
        p_waktu_simpan: orderTimestamp,
        p_kode_antrean: queueCode,
      });

      if (rpcV2Err) {
        const isSignatureMismatch =
          rpcV2Err.code === 'PGRST202' ||
          rpcV2Err.message?.toLowerCase().includes('could not find the function');
        let fallbackToDirectInsert = true;

        if (isSignatureMismatch) {
          const { data: rpcV1Data, error: rpcV1Err } = await supabase.rpc('submit_online_order', {
            p_user_id: storeId,
            p_nama_pelanggan: cleanName,
            p_nomor_meja: mejaLabel,
            p_catatan: noteWithCode,
            p_items_json: itemsJson,
            p_total_estimasi: cartSummary.grandTotal,
          });

          if (!rpcV1Err) {
            fallbackToDirectInsert = false;
            const rpcPayload =
              rpcV1Data && typeof rpcV1Data === 'object'
                ? (rpcV1Data as Record<string, unknown>)
                : null;
            const insertedId =
              typeof rpcPayload?.id === 'string' && rpcPayload.id ? rpcPayload.id : null;
            if (insertedId) {
              try {
                await adaptiveMutate(
                  'update',
                  'hold_orders',
                  {
                    kode_antrean: queueCode,
                    no_order: queueCode,
                    catatan: noteWithCode,
                  },
                  {
                    eq: { id: insertedId, user_id: storeId },
                    aliasOverrides: { catatan: 'keterangan' },
                  }
                );
              } catch {
                // Abaikan jika RLS Private-Only menolak update anonim;
                // kode QL-XXXX sudah tersimpan eksplisit di kolom catatan via p_catatan.
              }
            }
          }
        }

        if (fallbackToDirectInsert) {
          const cloudId = generateCloudId();
          await adaptiveMutate(
            'insert',
            'hold_orders',
            {
              id: cloudId,
              cloud_id: cloudId,
              local_id: orderTimestamp,
              user_id: storeId,
              kode_antrean: queueCode,
              no_order: queueCode,
              nama_pelanggan: cleanName,
              nomor_meja: mejaLabel,
              catatan: noteWithCode,
              items_json: itemsJson,
              total_estimasi: cartSummary.grandTotal,
              waktu_simpan: orderTimestamp,
              updated_at: new Date(orderTimestamp).toISOString(),
            },
            { aliasOverrides: { catatan: 'keterangan' } }
          );
        }
      }

      if (onOrderCreated) {
        await onOrderCreated();
      }

      setConfirmedOrder({
        queueCode,
        customerName: cleanName,
        orderType,
        tableNumber: mejaLabel,
        items: cart,
        subtotal: cartSummary.subtotal,
        pajakAmount: cartSummary.pajakAmount,
        serviceAmount: cartSummary.serviceAmount,
        grandTotal: cartSummary.grandTotal,
        sentToCashier: true,
        note: orderNote.trim(),
      });
      setCart([]);
    } catch (err: unknown) {
      const msg = getErrorMessage(
        err,
        'Antrean kasir langsung belum dibuka untuk publik.'
      );
      setSubmitNotice(
        whatsappHref
          ? `${msg} Silakan klik tombol "Via WhatsApp" di bawah atau salin ringkasan pesanan untuk dikirim ke kasir.`
          : `${msg} Silakan klik "Salin Pesanan" dan tunjukkan ke kasir.`
      );
    } finally {
      setSubmittingOrder(false);
    }
  };

  const storeName = storeProfile?.nama_toko?.trim() || 'Kedai Qilo';
  const detailMenuAddOns = useMemo(
    () => (detailMenu ? getAddOnsForMenu(detailMenu, addOns, menuAddOns) : []),
    [detailMenu, addOns, menuAddOns]
  );

  const detailUnitTotal = useMemo(() => {
    if (!detailMenu) return 0;
    const base = Number(detailMenu.harga_jual ?? 0);
    const addonSum = addOns
      .filter((ao) => detailAddonIds.includes(ao.id))
      .reduce((s, ao) => s + Number(ao.harga_tambahan ?? ao.harga ?? 0), 0);
    return base + addonSum;
  }, [detailMenu, addOns, detailAddonIds]);

  const detailRemainingQuota = useMemo(
    () =>
      detailMenu
        ? getRemainingOnlineQuotaForMenu(detailMenu, cart, resepMenu, bahanBaku)
        : 0,
    [detailMenu, cart, resepMenu, bahanBaku]
  );

  const activeTheme = useMemo<OnlineMenuTheme>(() => {
    if (theme) return normalizeOnlineMenuTheme(theme);
    if (storeProfile?.online_menu_theme) {
      return normalizeOnlineMenuTheme(storeProfile.online_menu_theme);
    }
    if (typeof window !== 'undefined') {
      const sp = new URLSearchParams(window.location.search);
      const qTheme = sp.get('tema') || sp.get('theme');
      if (qTheme) return normalizeOnlineMenuTheme(qTheme);
    }
    if (storeId) {
      return readOnlineMenuTheme(storeId);
    }
    return 'clean';
  }, [theme, storeProfile?.online_menu_theme, storeId]);

  const isNeo = activeTheme === 'neobrutalism';
  const isBotanical = activeTheme === 'botanical';
  const neoDoodles = useMemo<NeoDoodlePlacement[]>(
    () => (isNeo ? buildRandomNeoDoodles() : []),
    [isNeo]
  );

  return (
    <div
      className={`relative min-h-screen flex flex-col ${
        isNeo
          ? 'bg-[#FFFDF4] text-[#111827]'
          : isBotanical
            ? 'bg-[#F6F7F2] text-[#142419]'
            : 'bg-[#F4F8FB] text-[#0F172A]'
      }`}
    >
      {/* Randomized Character Background Layer (Neobrutalism theme only) */}
      {isNeo && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-0 overflow-hidden pointer-events-none select-none"
        >
          {neoDoodles.map((doodle) => (
            <div
              key={doodle.id}
              style={{
                left: `${doodle.leftPct}%`,
                top: `${doodle.topPct}%`,
                width: `clamp(42px, 8vw, ${doodle.sizePx}px)`,
                height: `clamp(42px, 8vw, ${doodle.sizePx}px)`,
                opacity: doodle.opacity,
                transform: `rotate(${doodle.rotateDeg}deg)`,
              }}
              className={`absolute mix-blend-multiply ${
                doodle.showOnMobile ? 'block' : 'hidden sm:block'
              }`}
            >
              <svg
                viewBox={`${doodle.sprite.x} ${doodle.sprite.y} ${doodle.sprite.w} ${doodle.sprite.h}`}
                className="w-full h-full overflow-hidden"
              >
                <image
                  href={NEO_DOODLE_SHEET_URL}
                  width={NEO_DOODLE_SHEET_W}
                  height={NEO_DOODLE_SHEET_H}
                />
              </svg>
            </div>
          ))}
        </div>
      )}

      {/* Preview Banner (only when owner previews inside Backoffice) */}
      {isPreview && onExitPreview && (
        <div
          className={`relative z-30 px-4 py-2.5 text-xs flex items-center justify-between gap-3 ${
            isNeo
              ? 'bg-[#111827] text-[#FFD60A] border-b-2 border-[#111827] font-bold'
              : isBotanical
                ? 'bg-[#164427] text-[#F6F7F2]'
                : 'bg-[#0F172A] text-white'
          }`}
        >
          <span>
            Mode Pratinjau Tampilan Pelanggan
            {isNeo
              ? ' · Tema Neobrutalism'
              : isBotanical
                ? ' · Tema Forest Botanical'
                : ''}
          </span>
          <button
            type="button"
            onClick={onExitPreview}
            className={`inline-flex items-center gap-1.5 px-3 py-1 transition-colors whitespace-nowrap shrink-0 ${
              isNeo
                ? 'bg-[#FFD60A] hover:bg-[#FACC15] text-[#111827] border-2 border-[#111827] rounded-md font-extrabold'
                : 'bg-white/15 hover:bg-white/25 rounded-lg font-semibold'
            }`}
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Kembali ke Backoffice
          </button>
        </div>
      )}

      {/* Storefront Top Bar (Strict 3-zone contract) */}
      <header
        className={`sticky top-0 z-30 ${
          isNeo
            ? 'bg-[#FFFDF4] border-b-2 border-[#111827]'
            : isBotanical
              ? 'bg-[#F6F7F2]/95 backdrop-blur-xs border-b border-[#D4E0D7]'
              : 'bg-white/95 backdrop-blur-xs border-b border-[#DCE7F0]'
        }`}
      >
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <a
            href="#katalog-menu"
            className="min-w-0 flex items-center gap-2 shrink-0 max-w-[200px] sm:max-w-xs"
          >
            <span
              className={`text-base sm:text-lg tracking-tight truncate ${
                isNeo
                  ? 'font-extrabold text-[#111827] uppercase'
                  : isBotanical
                    ? 'font-bold text-[#142419]'
                    : 'font-bold text-[#0F172A]'
              }`}
            >
              {storeName}
            </span>
            {initialTable && (
              <span
                className={`text-[11px] px-2 py-0.5 shrink-0 ${
                  isNeo
                    ? 'font-extrabold text-[#111827] bg-[#38BDF8] border-2 border-[#111827] rounded-md shadow-[2px_2px_0px_#111827]'
                    : isBotanical
                      ? 'font-semibold text-[#164427] bg-[#EBF2EC] border border-[#C8D8CB] rounded-md'
                      : 'font-semibold text-[#0077AD] bg-[#E8F7FE] rounded-md'
                }`}
              >
                Meja {initialTable}
              </span>
            )}
          </a>

          <nav
            className={`hidden md:flex items-center overflow-x-auto min-w-0 ${
              isNeo
                ? 'gap-2 text-xs font-bold text-[#111827] py-1'
                : isBotanical
                  ? 'gap-5 text-sm font-medium text-[#4A6151]'
                  : 'gap-5 text-sm font-medium text-[#475569]'
            }`}
            aria-label="Navigasi menu online"
          >
            <button
              type="button"
              onClick={() => {
                setSelectedCategory('ALL');
                document
                  .getElementById('katalog-menu')
                  ?.scrollIntoView({ behavior: 'smooth' });
              }}
              className={`transition-colors whitespace-nowrap shrink-0 ${
                isNeo
                  ? `px-2.5 py-1 rounded-md border-2 ${
                      selectedCategory === 'ALL'
                        ? 'bg-[#FFD60A] border-[#111827] text-[#111827] font-extrabold shadow-[2px_2px_0px_#111827]'
                        : 'border-transparent hover:border-[#111827] hover:bg-white text-[#111827]'
                    }`
                  : isBotanical
                    ? selectedCategory === 'ALL'
                      ? 'text-[#164427] font-bold underline decoration-[#164427] decoration-2 underline-offset-4'
                      : 'hover:text-[#142419]'
                    : selectedCategory === 'ALL'
                      ? 'text-[#0077AD] font-semibold'
                      : 'hover:text-[#0F172A]'
              }`}
            >
              Daftar Menu
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat);
                  document
                    .getElementById('katalog-menu')
                    ?.scrollIntoView({ behavior: 'smooth' });
                }}
                className={`transition-colors whitespace-nowrap shrink-0 ${
                  isNeo
                    ? `px-2.5 py-1 rounded-md border-2 ${
                        selectedCategory === cat
                          ? 'bg-[#FFD60A] border-[#111827] text-[#111827] font-extrabold shadow-[2px_2px_0px_#111827]'
                          : 'border-transparent hover:border-[#111827] hover:bg-white text-[#111827]'
                      }`
                    : isBotanical
                      ? selectedCategory === cat
                        ? 'text-[#164427] font-bold underline decoration-[#164427] decoration-2 underline-offset-4'
                        : 'hover:text-[#142419]'
                      : selectedCategory === cat
                        ? 'text-[#0077AD] font-semibold'
                        : 'hover:text-[#0F172A]'
                }`}
              >
                {cat}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            {/* Desktop Search Icon / Expandable Input */}
            <div ref={desktopSearchBoxRef} className="hidden md:flex items-center">
              {desktopSearchOpen ? (
                <div className="relative w-56 lg:w-64">
                  <Search
                    className={`w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none ${
                      isNeo
                        ? 'text-[#111827]'
                        : isBotanical
                          ? 'text-[#5A7262]'
                          : 'text-[#64748B]'
                    }`}
                  />
                  <input
                    ref={desktopSearchInputRef}
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setDesktopSearchOpen(false);
                      }
                    }}
                    placeholder="Cari menu..."
                    aria-label="Cari menu"
                    className={
                      isNeo
                        ? 'w-full pl-9 pr-8 py-1.5 text-xs sm:text-sm bg-white border-2 border-[#111827] rounded-lg text-[#111827] placeholder:text-[#64748B] font-medium shadow-[2px_2px_0px_#111827] focus:outline-none'
                        : isBotanical
                          ? 'w-full pl-9 pr-8 py-1.5 text-xs sm:text-sm bg-white border border-[#C8D8CB] rounded-xl text-[#142419] placeholder:text-[#7D9484] focus:outline-none focus:border-[#164427]'
                          : 'w-full pl-9 pr-8 py-1.5 text-xs sm:text-sm bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:bg-white focus:border-[#00A2E8]'
                    }
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (searchQuery) {
                        setSearchQuery('');
                        desktopSearchInputRef.current?.focus();
                      } else {
                        setDesktopSearchOpen(false);
                      }
                    }}
                    aria-label={searchQuery ? 'Hapus pencarian menu' : 'Tutup pencarian'}
                    className={`absolute right-2.5 top-1/2 -translate-y-1/2 ${
                      isNeo
                        ? 'text-[#111827] hover:text-[#DC2626]'
                        : isBotanical
                          ? 'text-[#5A7262] hover:text-[#142419]'
                          : 'text-[#64748B] hover:text-[#0F172A]'
                    }`}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setDesktopSearchOpen(true)}
                  aria-label="Cari menu"
                  title="Cari menu"
                  className={
                    isNeo
                      ? `w-9 h-9 rounded-lg border-2 border-[#111827] flex items-center justify-center transition-all shrink-0 shadow-[2px_2px_0px_#111827] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none ${
                          searchQuery.trim()
                            ? 'bg-[#38BDF8] text-[#111827]'
                            : 'bg-white hover:bg-[#FFD60A] text-[#111827]'
                        }`
                      : isBotanical
                        ? `w-9 h-9 rounded-xl border flex items-center justify-center transition-colors shrink-0 ${
                            searchQuery.trim()
                              ? 'bg-[#EBF2EC] text-[#164427] border-[#164427]'
                              : 'bg-white hover:bg-[#EBF2EC] text-[#4A6151] hover:text-[#164427] border-[#D4E0D7]'
                          }`
                        : `w-9 h-9 rounded-xl border flex items-center justify-center transition-colors shrink-0 ${
                            searchQuery.trim()
                              ? 'bg-[#E8F7FE] text-[#0077AD] border-[#00A2E8]'
                              : 'bg-[#F4F8FB] hover:bg-[#E8F7FE] text-[#475569] hover:text-[#0077AD] border-[#DCE7F0]'
                          }`
                  }
                >
                  <Search className="w-4 h-4" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setConfirmedOrder(null);
                setCartOpen(true);
              }}
              className={
                isNeo
                  ? 'inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-extrabold text-[#111827] bg-[#FFD60A] hover:bg-[#FACC15] border-2 border-[#111827] rounded-lg shadow-[3px_3px_0px_#111827] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none transition-all whitespace-nowrap shrink-0'
                  : isBotanical
                    ? 'inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-semibold text-[#F6F7F2] bg-[#164427] hover:bg-[#10341D] rounded-xl transition-colors whitespace-nowrap shrink-0'
                    : 'inline-flex items-center gap-1.5 px-3.5 py-2 text-xs sm:text-sm font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl transition-colors whitespace-nowrap shrink-0'
              }
            >
              <ShoppingBag className="w-4 h-4" />
              <span>Keranjang</span>
              <span className="font-mono tabular-nums">
                ({cartSummary.totalQty})
              </span>
            </button>
          </div>
        </div>
      </header>

      <main className="relative z-10 flex-1 max-w-6xl w-full mx-auto px-3 sm:px-6 py-4 sm:py-6">
        {/* Search & Category Controls (Mobile only; desktop uses top header) */}
        <section id="katalog-menu" className="space-y-3">
          <div
            className={`md:hidden p-3 flex flex-col gap-2.5 ${
              isNeo
                ? 'bg-white border-2 border-[#111827] rounded-xl shadow-[4px_4px_0px_#111827]'
                : isBotanical
                  ? 'bg-white border border-[#D4E0D7] rounded-xl'
                  : 'bg-white border border-[#DCE7F0] rounded-xl'
            }`}
          >
            <div className="relative flex-1 max-w-md">
              <Search
                className={`w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none ${
                  isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#5A7262]' : 'text-[#64748B]'
                }`}
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari menu kopi, non-kopi, atau makanan..."
                className={
                  isNeo
                    ? 'w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-[#FFFDF4] border-2 border-[#111827] rounded-lg text-[#111827] placeholder:text-[#64748B] font-medium focus:outline-none focus:bg-white'
                    : isBotanical
                      ? 'w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-[#F6F7F2] border border-[#C8D8CB] rounded-lg text-[#142419] placeholder:text-[#7D9484] focus:outline-none focus:bg-white focus:border-[#164427]'
                      : 'w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-[#F4F8FB] border border-[#CBD9E6] rounded-lg text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:bg-white focus:border-[#00A2E8]'
                }
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Hapus pencarian menu"
                  className={`absolute right-2.5 top-1/2 -translate-y-1/2 ${
                    isNeo
                      ? 'text-[#111827] hover:text-[#DC2626]'
                      : isBotanical
                        ? 'text-[#5A7262] hover:text-[#142419]'
                        : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 md:pb-0">
              <button
                type="button"
                onClick={() => setSelectedCategory('ALL')}
                className={`px-3 py-1.5 text-xs rounded-lg transition-all whitespace-nowrap shrink-0 ${
                  isNeo
                    ? `border-2 border-[#111827] ${
                        selectedCategory === 'ALL'
                          ? 'bg-[#FFD60A] text-[#111827] font-extrabold shadow-[2px_2px_0px_#111827]'
                          : 'bg-white text-[#111827] font-bold hover:bg-[#FFFDF4]'
                      }`
                    : isBotanical
                      ? `font-semibold ${
                          selectedCategory === 'ALL'
                            ? 'bg-[#164427] text-[#F6F7F2]'
                            : 'bg-[#F6F7F2] text-[#4A6151] hover:text-[#142419] border border-[#D4E0D7]'
                        }`
                      : `font-semibold ${
                          selectedCategory === 'ALL'
                            ? 'bg-[#00A2E8] text-white'
                            : 'bg-[#F4F8FB] text-[#475569] hover:text-[#0F172A] border border-[#E6EEF5]'
                        }`
                }`}
              >
                Semua ({activeMenus.length})
              </button>
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1.5 text-xs rounded-lg transition-all whitespace-nowrap shrink-0 ${
                    isNeo
                      ? `border-2 border-[#111827] ${
                          selectedCategory === cat
                            ? 'bg-[#FFD60A] text-[#111827] font-extrabold shadow-[2px_2px_0px_#111827]'
                            : 'bg-white text-[#111827] font-bold hover:bg-[#FFFDF4]'
                        }`
                      : isBotanical
                        ? `font-semibold ${
                            selectedCategory === cat
                              ? 'bg-[#164427] text-[#F6F7F2]'
                              : 'bg-[#F6F7F2] text-[#4A6151] hover:text-[#142419] border border-[#D4E0D7]'
                          }`
                        : `font-semibold ${
                            selectedCategory === cat
                              ? 'bg-[#00A2E8] text-white'
                              : 'bg-[#F4F8FB] text-[#475569] hover:text-[#0F172A] border border-[#E6EEF5]'
                          }`
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {/* Menu List */}
          {loading ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div
                  key={i}
                  className={`rounded-xl p-3 flex items-center justify-between gap-3 animate-pulse ${
                    isNeo
                      ? 'bg-white border-2 border-[#111827] shadow-[4px_4px_0px_#111827]'
                      : isBotanical
                        ? 'bg-white border border-[#D4E0D7]'
                        : 'bg-white border border-[#DCE7F0]'
                  }`}
                >
                  <div className="space-y-1.5 flex-1">
                    <div
                      className={`h-2.5 w-20 rounded ${
                        isNeo ? 'bg-[#111827]/15' : isBotanical ? 'bg-[#D4E0D7]' : 'bg-[#E4EDF5]'
                      }`}
                    />
                    <div
                      className={`h-4 w-36 rounded ${
                        isNeo ? 'bg-[#111827]/20' : isBotanical ? 'bg-[#C8D8CB]' : 'bg-[#E4EDF5]'
                      }`}
                    />
                    <div
                      className={`h-3.5 w-20 rounded ${
                        isNeo ? 'bg-[#111827]/15' : isBotanical ? 'bg-[#D4E0D7]' : 'bg-[#E4EDF5]'
                      }`}
                    />
                  </div>
                  <div
                    className={`h-8 w-24 rounded-lg shrink-0 ${
                      isNeo
                        ? 'bg-[#FFD60A]/60 border border-[#111827]'
                        : isBotanical
                          ? 'bg-[#C8D8CB]'
                          : 'bg-[#E4EDF5]'
                    }`}
                  />
                </div>
              ))}
            </div>
          ) : loadError ? (
            <div
              className={`rounded-xl p-8 text-center space-y-3 ${
                isNeo
                  ? 'bg-white border-2 border-[#111827] shadow-[4px_4px_0px_#111827]'
                  : isBotanical
                    ? 'bg-white border border-[#D4E0D7]'
                    : 'bg-white border border-[#DCE7F0]'
              }`}
            >
              <Coffee
                className={`w-10 h-10 mx-auto ${
                  isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#164427]' : 'text-[#00A2E8]/70'
                }`}
              />
              <h2
                className={`text-base font-bold ${
                  isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#142419]' : 'text-[#0F172A]'
                }`}
              >
                Menu Online Belum Dapat Dimuat
              </h2>
              <p
                className={`text-sm max-w-md mx-auto leading-relaxed ${
                  isNeo ? 'text-[#334155]' : isBotanical ? 'text-[#4A6151]' : 'text-[#64748B]'
                }`}
              >
                {loadError}
              </p>
              <button
                type="button"
                onClick={() => void loadStoreMenu()}
                className={
                  isNeo
                    ? 'inline-flex items-center gap-2 px-4 py-2 text-xs font-extrabold text-[#111827] bg-[#FFD60A] hover:bg-[#FACC15] border-2 border-[#111827] rounded-lg shadow-[3px_3px_0px_#111827]'
                    : isBotanical
                      ? 'inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-[#F6F7F2] bg-[#164427] hover:bg-[#10341D] rounded-xl'
                      : 'inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl'
                }
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Coba Muat Ulang
              </button>
            </div>
          ) : filteredMenus.length === 0 ? (
            <div
              className={`rounded-xl p-8 text-center space-y-2 ${
                isNeo
                  ? 'bg-white border-2 border-[#111827] shadow-[4px_4px_0px_#111827]'
                  : isBotanical
                    ? 'bg-white border border-[#D4E0D7]'
                    : 'bg-white border border-[#DCE7F0]'
              }`}
            >
              <Coffee
                className={`w-8 h-8 mx-auto ${
                  isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#164427]/75' : 'text-[#00A2E8]/60'
                }`}
              />
              <p
                className={`text-sm font-bold ${
                  isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#142419]' : 'text-[#0F172A]'
                }`}
              >
                {activeMenus.length === 0
                  ? 'Menu toko belum tersedia'
                  : 'Menu yang Anda cari tidak ditemukan'}
              </p>
              <p className={`text-xs ${isNeo ? 'text-[#475569]' : isBotanical ? 'text-[#5A7262]' : 'text-[#64748B]'}`}>
                Coba pilih kategori lain atau hapus kata kunci pencarian.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {filteredMenus.map(({ menu, availability, linkedAddOns }) => {
                const isJustAdded = justAddedId === menu.id;
                const isMenuActive = isMenuAvailable(menu);
                const isAvailableOnline = isMenuActive && availability.isAvailableOnline;
                const isCashierOnly =
                  isMenuActive && !isAvailableOnline && availability.stokAktual > 0;
                const remainingAddable = isAvailableOnline
                  ? getRemainingOnlineQuotaForMenu(menu, cart, resepMenu, bahanBaku)
                  : 0;
                const isMaxReached = isAvailableOnline && remainingAddable <= 0;
                const qtyInCart = cart
                  .filter((c) => c.menu.id === menu.id)
                  .reduce((sum, c) => sum + c.qty, 0);

                return (
                  <article
                    key={menu.id}
                    className={
                      isNeo
                        ? `bg-white border-2 border-[#111827] rounded-xl px-3.5 py-3 flex flex-col justify-center gap-1.5 shadow-[4px_4px_0px_#111827] transition-transform duration-150 ${
                            isAvailableOnline
                              ? 'hover:-translate-x-[1px] hover:-translate-y-[1px]'
                              : 'opacity-75'
                          }`
                        : isBotanical
                          ? `bg-white border border-[#D4E0D7] rounded-xl px-3.5 py-2.5 flex flex-col justify-center gap-1.5 transition-colors duration-150 ${
                              isAvailableOnline
                                ? 'hover:border-[#8AB096]'
                                : 'opacity-80'
                            }`
                          : `bg-white border border-[#DCE7F0] rounded-xl px-3.5 py-2.5 flex flex-col justify-center gap-1.5 transition-colors duration-150 ${
                              isAvailableOnline
                                ? 'hover:border-[#94D4F4]'
                                : 'opacity-80'
                            }`
                    }
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div
                          className={`flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] ${
                            isNeo
                              ? 'text-[#334155] font-medium'
                              : isBotanical
                                ? 'text-[#5A7262]'
                                : 'text-[#64748B]'
                          }`}
                        >
                          <span className="truncate max-w-[120px]">
                            {menu.kategori || 'Menu'}
                          </span>
                          <span aria-hidden="true">·</span>
                          {!isMenuActive ? (
                            <span className="text-red-700 font-semibold">Tidak Tersedia</span>
                          ) : isAvailableOnline || isCashierOnly ? (
                            <span className="text-emerald-700 font-semibold">
                              Tersedia
                            </span>
                          ) : (
                            <span className="text-red-700 font-semibold">Habis</span>
                          )}
                          {linkedAddOns.length > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{linkedAddOns.length} opsi</span>
                            </>
                          )}
                          {qtyInCart > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span
                                className={`font-mono font-bold ${
                                  isNeo
                                    ? 'text-[#111827] underline decoration-[#FFD60A] decoration-2'
                                    : isBotanical
                                      ? 'text-[#164427]'
                                      : 'text-[#0077AD]'
                                }`}
                              >
                                {qtyInCart}x di keranjang
                              </span>
                            </>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={!isAvailableOnline || isMaxReached}
                          onClick={() => handleCardAction(menu, linkedAddOns, true)}
                          className="text-left w-full group disabled:cursor-not-allowed block"
                        >
                          <h3
                            className={`text-sm leading-snug truncate ${
                              isNeo
                                ? 'font-extrabold text-[#111827] group-hover:underline'
                                : isBotanical
                                  ? 'font-semibold text-[#142419] group-hover:text-[#164427] transition-colors'
                                  : 'font-semibold text-[#0F172A] group-hover:text-[#0077AD] transition-colors'
                            }`}
                          >
                            {menu.nama}
                          </h3>
                        </button>

                        <span
                          className={`block text-xs sm:text-sm font-mono tabular-nums ${
                            isNeo
                              ? 'font-extrabold text-[#111827]'
                              : isBotanical
                                ? 'font-bold text-[#142419]'
                                : 'font-bold text-[#0F172A]'
                          }`}
                        >
                          {formatRupiah(menu.harga_jual)}
                        </span>
                      </div>

                      <div className="shrink-0">
                        {isAvailableOnline ? (
                          linkedAddOns.length > 0 ? (
                            <button
                              type="button"
                              disabled={isMaxReached}
                              onClick={() => handleCardAction(menu, linkedAddOns, true)}
                              className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg transition-all whitespace-nowrap ${
                                isNeo
                                  ? `border-2 border-[#111827] font-extrabold ${
                                      isMaxReached
                                        ? 'text-[#111827] bg-[#FDE68A] cursor-not-allowed'
                                        : 'text-[#111827] bg-[#38BDF8] hover:bg-[#0EA5E9] shadow-[2px_2px_0px_#111827] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none'
                                    }`
                                  : isBotanical
                                    ? `font-semibold ${
                                        isMaxReached
                                          ? 'text-amber-800 bg-amber-50 border border-amber-200 cursor-not-allowed'
                                          : 'text-[#F6F7F2] bg-[#164427] hover:bg-[#10341D]'
                                      }`
                                    : `font-semibold ${
                                        isMaxReached
                                          ? 'text-amber-800 bg-amber-50 border border-amber-200 cursor-not-allowed'
                                          : 'text-white bg-[#00A2E8] hover:bg-[#008AC7]'
                                      }`
                              }`}
                            >
                              {isMaxReached ? (
                                'Pesan di Kasir'
                              ) : (
                                <>
                                  <Plus className="w-3.5 h-3.5" />
                                  Pilih Opsi
                                </>
                              )}
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isMaxReached}
                              onClick={() => handleCardAction(menu, linkedAddOns, false)}
                              className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-lg transition-all whitespace-nowrap ${
                                isNeo
                                  ? `border-2 border-[#111827] font-extrabold ${
                                      isMaxReached
                                        ? 'text-[#111827] bg-[#FDE68A] cursor-not-allowed'
                                        : isJustAdded
                                          ? 'bg-[#4ADE80] text-[#111827] shadow-[2px_2px_0px_#111827]'
                                          : 'bg-[#FFD60A] hover:bg-[#FACC15] text-[#111827] shadow-[2px_2px_0px_#111827] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none'
                                    }`
                                  : isBotanical
                                    ? `font-semibold ${
                                        isMaxReached
                                          ? 'text-amber-800 bg-amber-50 border border-amber-200 cursor-not-allowed'
                                          : isJustAdded
                                            ? 'bg-[#2E7D4B] text-white'
                                            : 'bg-[#164427] hover:bg-[#10341D] text-[#F6F7F2]'
                                      }`
                                    : `font-semibold ${
                                        isMaxReached
                                          ? 'text-amber-800 bg-amber-50 border border-amber-200 cursor-not-allowed'
                                          : isJustAdded
                                            ? 'bg-emerald-600 text-white'
                                            : 'bg-[#00A2E8] hover:bg-[#008AC7] text-white'
                                      }`
                              }`}
                            >
                              {isMaxReached ? (
                                'Pesan di Kasir'
                              ) : isJustAdded ? (
                                <>
                                  <Check className="w-3.5 h-3.5" />
                                  Ditambah
                                </>
                              ) : (
                                <>
                                  <Plus className="w-3.5 h-3.5" />
                                  Tambah
                                </>
                              )}
                            </button>
                          )
                        ) : (
                          <button
                            type="button"
                            disabled
                            className={`px-3 py-1.5 text-xs rounded-lg cursor-not-allowed whitespace-nowrap ${
                              isNeo
                                ? `border-2 border-[#111827] font-bold ${
                                    isCashierOnly
                                      ? 'text-[#111827] bg-[#FDE68A]'
                                      : 'text-[#475569] bg-[#F1F5F9]'
                                  }`
                                : isBotanical
                                  ? `font-semibold ${
                                      isCashierOnly
                                        ? 'text-amber-800 bg-amber-50 border border-amber-200'
                                        : 'text-[#5A7262] bg-[#F1F5F1] border border-[#D4E0D7]'
                                    }`
                                  : `font-semibold ${
                                      isCashierOnly
                                        ? 'text-amber-800 bg-amber-50 border border-amber-200'
                                        : 'text-[#64748B] bg-[#F4F8FB] border border-[#DCE7F0]'
                                    }`
                            }`}
                          >
                            {!isMenuActive
                              ? 'Tidak Tersedia'
                              : isCashierOnly
                                ? 'Pesan di Kasir'
                                : 'Habis'}
                          </button>
                        )}
                      </div>
                    </div>

                    {isMaxReached && (
                      <p
                        className={`text-[11px] pt-1.5 ${
                          isNeo
                            ? 'font-bold text-[#92400E] border-t-2 border-[#111827]'
                            : isBotanical
                              ? 'font-medium text-amber-800 border-t border-[#E6EEE8]'
                              : 'font-medium text-amber-700 border-t border-[#F1F5F9]'
                        }`}
                      >
                        Stok tinggal 5 porsi, khusus pesan langsung di kasir ya
                      </p>
                    )}

                    {isCashierOnly && (
                      <p
                        className={`text-[11px] pt-1.5 ${
                          isNeo
                            ? 'font-bold text-[#92400E] border-t-2 border-[#111827]'
                            : isBotanical
                              ? 'font-medium text-amber-800 border-t border-[#E6EEE8]'
                              : 'font-medium text-amber-700 border-t border-[#F1F5F9]'
                        }`}
                      >
                        Stok tinggal {availability.stokAktual} porsi, khusus pesan langsung di kasir ya
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </main>

      {/* Mobile Floating Cart Bar (compact <= 15% viewport height) */}
      {cartSummary.totalQty > 0 && !cartOpen && (
        <div className="sticky bottom-3 z-20 px-4 sm:hidden">
          <button
            type="button"
            onClick={() => {
              setConfirmedOrder(null);
              setCartOpen(true);
            }}
            className={
              isNeo
                ? 'w-full px-4 py-3 bg-[#FFD60A] hover:bg-[#FACC15] text-[#111827] border-2 border-[#111827] rounded-xl shadow-[4px_4px_0px_#111827] flex items-center justify-between gap-3 font-extrabold'
                : isBotanical
                  ? 'w-full px-4 py-3 bg-[#164427] hover:bg-[#10341D] text-[#F6F7F2] rounded-2xl shadow-lg flex items-center justify-between gap-3'
                  : 'w-full px-4 py-3 bg-[#00A2E8] hover:bg-[#008AC7] text-white rounded-2xl shadow-lg flex items-center justify-between gap-3'
            }
          >
            <span className="inline-flex items-center gap-2 text-sm font-bold">
              <ShoppingBag className="w-4 h-4" />
              {cartSummary.totalQty} Item
            </span>
            <span className="text-sm font-mono tabular-nums font-extrabold">
              Lihat Keranjang · {formatRupiah(cartSummary.grandTotal)}
            </span>
          </button>
        </div>
      )}

      <footer
        className={`relative z-10 py-5 px-4 text-center text-xs ${
          isNeo
            ? 'border-t-2 border-[#111827] bg-white font-bold text-[#111827]'
            : isBotanical
              ? 'border-t border-[#D4E0D7] bg-white text-[#5A7262]'
              : 'border-t border-[#DCE7F0] bg-white text-[#64748B]'
        }`}
      >
        {storeName} · Online Menu didukung oleh Qilo Point of Sale
      </footer>

      {/* Item Detail & Add-On Modal */}
      {detailMenu && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/50 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="customer-detail-title"
        >
          <div
            className={`w-full max-w-md overflow-hidden flex flex-col max-h-[90vh] ${
              isNeo
                ? 'bg-[#FFFDF4] border-2 border-[#111827] rounded-xl shadow-[6px_6px_0px_#111827]'
                : isBotanical
                  ? 'bg-white border border-[#D4E0D7] rounded-2xl shadow-xl'
                  : 'bg-white border border-[#DCE7F0] rounded-2xl shadow-xl'
            }`}
          >
            <div
              className={`flex items-start justify-between gap-3 px-6 py-4 ${
                isNeo
                  ? 'bg-white border-b-2 border-[#111827]'
                  : isBotanical
                    ? 'bg-[#F6F7F2] border-b border-[#D4E0D7]'
                    : 'border-b border-[#E6EEF5]'
              }`}
            >
              <div>
                <span
                  className={`text-xs block ${
                    isNeo ? 'font-bold text-[#475569]' : isBotanical ? 'text-[#5A7262]' : 'text-[#64748B]'
                  }`}
                >
                  {detailMenu.kategori || 'Menu'}
                </span>
                <h2
                  id="customer-detail-title"
                  className={`text-lg mt-0.5 ${
                    isNeo
                      ? 'font-extrabold text-[#111827]'
                      : isBotanical
                        ? 'font-bold text-[#142419]'
                        : 'font-bold text-[#0F172A]'
                  }`}
                >
                  {detailMenu.nama}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setDetailMenu(null)}
                aria-label="Tutup detail menu"
                className={
                  isNeo
                    ? 'p-1.5 rounded-lg border-2 border-[#111827] bg-[#FFFDF4] hover:bg-[#FFD60A] text-[#111827]'
                    : isBotanical
                      ? 'p-1.5 rounded-lg text-[#5A7262] hover:text-[#142419] hover:bg-[#EBF2EC]'
                      : 'p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB]'
                }
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmDetailModal} className="overflow-y-auto">
              <div className="p-6 space-y-5">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-[#475569]">Harga Dasar</span>
                  <span className="font-mono tabular-nums font-bold text-[#0F172A]">
                    {formatRupiah(detailMenu.harga_jual)}
                  </span>
                </div>

                {detailMenuAddOns.length > 0 && (
                  <div className="space-y-2.5">
                    <span className="block text-sm font-semibold text-[#0F172A]">
                      Pilih Tambahan / Topping (Opsional)
                    </span>
                    <div className="space-y-2">
                      {detailMenuAddOns.map((ao) => {
                        const checked = detailAddonIds.includes(ao.id);
                        const aoPrice = Number(ao.harga_tambahan ?? ao.harga ?? 0);
                        return (
                          <label
                            key={ao.id}
                            className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-sm cursor-pointer transition-all ${
                              isNeo
                                ? `rounded-lg border-2 border-[#111827] ${
                                    checked
                                      ? 'bg-[#FFD60A] text-[#111827] shadow-[2px_2px_0px_#111827]'
                                      : 'bg-white text-[#111827] hover:bg-[#FFFDF4]'
                                  }`
                                : isBotanical
                                  ? `rounded-xl border ${
                                      checked
                                        ? 'bg-[#EBF2EC] border-[#164427] text-[#142419]'
                                        : 'bg-[#F6F7F2] border-[#D4E0D7] text-[#4A6151]'
                                    }`
                                  : `rounded-xl border ${
                                      checked
                                        ? 'bg-[#E8F7FE] border-[#00A2E8] text-[#0F172A]'
                                        : 'bg-[#F4F8FB] border-[#DCE7F0] text-[#475569]'
                                    }`
                            }`}
                          >
                            <span className="flex items-center gap-2.5 min-w-0">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() =>
                                  setDetailAddonIds((prev) =>
                                    prev.includes(ao.id)
                                      ? prev.filter((id) => id !== ao.id)
                                      : [...prev, ao.id]
                                  )
                                }
                                className={
                                  isNeo
                                    ? 'rounded border-2 border-[#111827] text-[#111827] focus:ring-[#111827]'
                                    : isBotanical
                                      ? 'rounded border-[#C8D8CB] text-[#164427] focus:ring-[#164427]'
                                      : 'rounded border-[#CBD9E6] text-[#00A2E8] focus:ring-[#00A2E8]'
                                }
                              />
                              <span
                                className={`truncate ${
                                  isNeo
                                    ? 'font-bold text-[#111827]'
                                    : isBotanical
                                      ? 'font-medium text-[#142419]'
                                      : 'font-medium text-[#0F172A]'
                                }`}
                              >
                                {ao.nama}
                              </span>
                            </span>
                            <span
                              className={`font-mono tabular-nums text-xs shrink-0 ${
                                isNeo
                                  ? 'font-extrabold text-[#111827]'
                                  : isBotanical
                                    ? 'font-semibold text-[#164427]'
                                    : 'font-semibold text-[#0077AD]'
                              }`}
                            >
                              +{formatRupiah(aoPrice)}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div>
                  <label
                    htmlFor="customer-item-note"
                    className={`block text-sm mb-1.5 ${
                      isNeo
                        ? 'font-bold text-[#111827]'
                        : isBotanical
                          ? 'font-medium text-[#142419]'
                          : 'font-medium text-[#0F172A]'
                    }`}
                  >
                    Catatan Menu (Opsional)
                  </label>
                  <input
                    id="customer-item-note"
                    type="text"
                    value={detailNote}
                    onChange={(e) => setDetailNote(e.target.value)}
                    placeholder="Contoh: Less sugar, sedikit es"
                    className={
                      isNeo
                        ? 'w-full px-3.5 py-2.5 bg-white border-2 border-[#111827] rounded-lg text-sm text-[#111827] font-medium focus:outline-none focus:bg-[#FFFDF4]'
                        : isBotanical
                          ? 'w-full px-3.5 py-2.5 bg-[#F6F7F2] border border-[#C8D8CB] rounded-xl text-sm text-[#142419] focus:outline-none focus:bg-white focus:border-[#164427]'
                          : 'w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]'
                    }
                  />
                </div>

                <div
                  className={`space-y-2 pt-2 ${
                    isNeo
                      ? 'border-t-2 border-[#111827]'
                      : isBotanical
                        ? 'border-t border-[#D4E0D7]'
                        : 'border-t border-[#E6EEF5]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span
                      className={`text-sm ${
                        isNeo
                          ? 'font-bold text-[#111827]'
                          : isBotanical
                            ? 'font-medium text-[#142419]'
                            : 'font-medium text-[#0F172A]'
                      }`}
                    >
                      Jumlah
                    </span>
                    <div className="inline-flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setDetailQty((q) => Math.max(1, q - 1))}
                        aria-label="Kurangi jumlah"
                        className={
                          isNeo
                            ? 'w-10 h-10 rounded-lg border-2 border-[#111827] bg-white hover:bg-[#FFD60A] flex items-center justify-center text-[#111827] shadow-[2px_2px_0px_#111827] active:translate-x-[1px] active:translate-y-[1px] active:shadow-none'
                            : isBotanical
                              ? 'w-10 h-10 rounded-xl border border-[#C8D8CB] bg-[#F6F7F2] hover:bg-[#EBF2EC] flex items-center justify-center text-[#142419]'
                              : 'w-10 h-10 rounded-xl border border-[#CBD9E6] bg-[#F4F8FB] hover:bg-[#E8F7FE] flex items-center justify-center text-[#0F172A]'
                        }
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="w-8 text-center font-mono tabular-nums font-bold text-base">
                        {detailQty}
                      </span>
                      <button
                        type="button"
                        disabled={detailQty >= detailRemainingQuota}
                        onClick={() => {
                          if (detailQty >= detailRemainingQuota) {
                            showStockLimitNotice('Stok tinggal 5 porsi, khusus pesan langsung di kasir ya');
                            return;
                          }
                          setDetailQty((q) => Math.min(detailRemainingQuota, q + 1));
                        }}
                        aria-label="Tambah jumlah"
                        className={
                          isNeo
                            ? 'w-10 h-10 rounded-lg border-2 border-[#111827] bg-white hover:bg-[#FFD60A] flex items-center justify-center text-[#111827] shadow-[2px_2px_0px_#111827] active:translate-x-[1px] active:translate-y-[1px] active:shadow-none disabled:opacity-40 disabled:cursor-not-allowed'
                            : isBotanical
                              ? 'w-10 h-10 rounded-xl border border-[#C8D8CB] bg-[#F6F7F2] hover:bg-[#EBF2EC] flex items-center justify-center text-[#142419] disabled:opacity-40 disabled:cursor-not-allowed'
                              : 'w-10 h-10 rounded-xl border border-[#CBD9E6] bg-[#F4F8FB] hover:bg-[#E8F7FE] flex items-center justify-center text-[#0F172A] disabled:opacity-40 disabled:cursor-not-allowed'
                        }
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  {detailQty >= detailRemainingQuota && (
                    <p className={`text-xs ${isNeo ? 'font-bold text-[#92400E]' : 'font-medium text-amber-700'}`}>
                      Stok tinggal 5 porsi, khusus pesan langsung di kasir ya
                    </p>
                  )}
                </div>
              </div>

              <div
                className={`px-6 py-4 ${
                  isNeo
                    ? 'bg-white border-t-2 border-[#111827]'
                    : isBotanical
                      ? 'bg-[#F6F7F2] border-t border-[#D4E0D7]'
                      : 'bg-[#F4F8FB] border-t border-[#E6EEF5]'
                }`}
              >
                <button
                  type="submit"
                  disabled={detailRemainingQuota <= 0}
                  className={
                    isNeo
                      ? 'w-full py-3 px-4 bg-[#FFD60A] hover:bg-[#FACC15] text-[#111827] border-2 border-[#111827] text-sm font-extrabold rounded-lg shadow-[3px_3px_0px_#111827] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none transition-all flex items-center justify-between disabled:opacity-50 disabled:cursor-not-allowed'
                      : isBotanical
                        ? 'w-full py-3 px-4 bg-[#164427] hover:bg-[#10341D] text-[#F6F7F2] text-sm font-semibold rounded-xl transition-colors flex items-center justify-between disabled:opacity-50 disabled:cursor-not-allowed'
                        : 'w-full py-3 px-4 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-sm font-semibold rounded-xl transition-colors flex items-center justify-between disabled:opacity-50 disabled:cursor-not-allowed'
                  }
                >
                  <span>
                    {detailRemainingQuota <= 0 ? 'Pesan di Kasir' : 'Tambah ke Keranjang'}
                  </span>
                  <span className="font-mono tabular-nums">
                    {formatRupiah(detailUnitTotal * detailQty)}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Slide-Over Cart & Checkout Drawer */}
      {cartOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#0F172A]/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cart-drawer-title"
        >
          <div
            className={`w-full max-w-md h-full flex flex-col ${
              isNeo
                ? 'bg-[#FFFDF4] border-l-2 border-[#111827]'
                : isBotanical
                  ? 'bg-white border-l border-[#D4E0D7] shadow-2xl'
                  : 'bg-white border-l border-[#DCE7F0] shadow-2xl'
            }`}
          >
            <div
              className={`px-6 py-4 flex items-center justify-between gap-3 ${
                isNeo
                  ? 'bg-white border-b-2 border-[#111827]'
                  : isBotanical
                    ? 'bg-[#F6F7F2] border-b border-[#D4E0D7]'
                    : 'border-b border-[#E6EEF5]'
              }`}
            >
              <div>
                <h2
                  id="cart-drawer-title"
                  className={`text-lg ${
                    isNeo
                      ? 'font-extrabold text-[#111827]'
                      : isBotanical
                        ? 'font-bold text-[#142419]'
                        : 'font-bold text-[#0F172A]'
                  }`}
                >
                  {confirmedOrder ? 'Pesanan Terkirim' : 'Keranjang Pesanan'}
                </h2>
                <p
                  className={`text-xs ${
                    isNeo ? 'font-bold text-[#475569]' : isBotanical ? 'text-[#5A7262]' : 'text-[#64748B]'
                  }`}
                >
                  {confirmedOrder
                    ? `Kode Antrean: ${confirmedOrder.queueCode}`
                    : `${formatNumber(cartSummary.totalQty)} item dipilih`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCartOpen(false)}
                aria-label="Tutup keranjang"
                className={
                  isNeo
                    ? 'p-2 rounded-lg border-2 border-[#111827] bg-[#FFFDF4] hover:bg-[#FFD60A] text-[#111827]'
                    : isBotanical
                      ? 'p-2 rounded-lg text-[#5A7262] hover:text-[#142419] hover:bg-[#EBF2EC]'
                      : 'p-2 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB]'
                }
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {confirmedOrder ? (
              <div className="flex-1 overflow-y-auto p-6 space-y-5">
                <div
                  className={
                    isNeo
                      ? 'p-5 rounded-xl bg-[#4ADE80]/35 border-2 border-[#111827] shadow-[3px_3px_0px_#111827] space-y-2 text-[#111827]'
                      : isBotanical
                        ? 'p-5 rounded-2xl bg-[#EBF2EC] border border-[#C8D8CB] space-y-2 text-[#142419]'
                        : 'p-5 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-2 text-emerald-950'
                  }
                >
                  <div
                    className={`flex items-center gap-2 font-bold text-base ${
                      isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#164427]' : 'text-emerald-800'
                    }`}
                  >
                    <CheckCircle2
                      className={`w-5 h-5 shrink-0 ${
                        isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#164427]' : 'text-emerald-600'
                      }`}
                    />
                    <span>Pesanan Terkirim ke Kasir</span>
                  </div>
                  <p
                    className={`text-xs leading-relaxed ${
                      isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#2D4735]' : 'text-emerald-800'
                    }`}
                  >
                    Pesanan atas nama{' '}
                    <span className="font-bold">{confirmedOrder.customerName}</span> (
                    {confirmedOrder.tableNumber}) telah masuk ke antrean kasir {storeName}.
                    Silakan lakukan{' '}
                    <span className="font-bold">pembayaran langsung di kasir</span>{' '}
                    dengan menyebutkan nama atau kode antrean Anda.
                  </p>
                </div>

                <h3
                  className={`text-2xl sm:text-3xl tracking-tight text-center break-words ${
                    isNeo
                      ? 'font-extrabold text-[#111827]'
                      : isBotanical
                        ? 'font-bold text-[#164427]'
                        : 'font-bold text-[#008AC7]'
                  }`}
                >
                  {confirmedOrder.customerName}
                </h3>

                <div
                  className={`p-4 space-y-3 text-sm ${
                    isNeo
                      ? 'bg-white border-2 border-[#111827] rounded-xl shadow-[3px_3px_0px_#111827]'
                      : isBotanical
                        ? 'border border-[#D4E0D7] rounded-2xl bg-[#F6F7F2]/50'
                        : 'border border-[#E6EEF5] rounded-2xl'
                  }`}
                >
                  <div className={`flex items-center justify-between text-xs ${isNeo ? 'text-[#475569]' : isBotanical ? 'text-[#5A7262]' : 'text-[#64748B]'}`}>
                    <span>Nomor Antrean</span>
                    <span className={`font-mono font-bold ${isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#142419]' : 'text-[#0F172A]'}`}>
                      {confirmedOrder.queueCode}
                    </span>
                  </div>
                  <div className={`flex items-center justify-between text-xs ${isNeo ? 'text-[#475569]' : isBotanical ? 'text-[#5A7262]' : 'text-[#64748B]'}`}>
                    <span>Sistem Pembayaran</span>
                    <span className={`font-bold ${isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#164427]' : 'text-[#0077AD]'}`}>
                      Bayar di Kasir
                    </span>
                  </div>
                  <div className={isNeo ? 'divide-y-2 divide-[#111827]/15' : isBotanical ? 'divide-y divide-[#D4E0D7]' : 'divide-y divide-[#EAF1F7]'}>
                    {confirmedOrder.items.map((item) => {
                      const addOnPerUnit = item.selectedAddOns.reduce(
                        (s, a) => s + Number(a.harga_tambahan ?? a.harga ?? 0),
                        0
                      );
                      const lineTotal =
                        (Number(item.menu.harga_jual ?? 0) + addOnPerUnit) * item.qty;
                      return (
                        <div key={item.key} className="py-2.5 flex justify-between gap-3">
                          <div className="min-w-0">
                            <span className={`block ${isNeo ? 'font-bold text-[#111827]' : isBotanical ? 'font-medium text-[#142419]' : 'font-medium text-[#0F172A]'}`}>
                              {item.qty}x {item.menu.nama}
                            </span>
                            {item.selectedAddOns.length > 0 && (
                              <span className="text-xs text-[#64748B] block">
                                +{item.selectedAddOns.map((a) => a.nama).join(', ')}
                              </span>
                            )}
                            {item.catatan && (
                              <span className="text-xs text-[#64748B] block">
                                Catatan: {item.catatan}
                              </span>
                            )}
                          </div>
                          <span className="font-mono tabular-nums font-bold text-[#0F172A] shrink-0">
                            {formatRupiah(lineTotal)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  <div
                    className={`pt-3 space-y-1.5 text-xs ${
                      isNeo
                        ? 'border-t-2 border-[#111827]'
                        : isBotanical
                          ? 'border-t border-[#D4E0D7]'
                          : 'border-t border-[#E6EEF5]'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[#475569]">
                      <span>Subtotal</span>
                      <span className="font-mono tabular-nums">
                        {formatRupiah(confirmedOrder.subtotal)}
                      </span>
                    </div>
                    {confirmedOrder.serviceAmount > 0 && (
                      <div className="flex items-center justify-between text-[#475569]">
                        <span>Service Charge</span>
                        <span className="font-mono tabular-nums">
                          {formatRupiah(confirmedOrder.serviceAmount)}
                        </span>
                      </div>
                    )}
                    {confirmedOrder.pajakAmount > 0 && (
                      <div className="flex items-center justify-between text-[#475569]">
                        <span>Pajak</span>
                        <span className="font-mono tabular-nums">
                          {formatRupiah(confirmedOrder.pajakAmount)}
                        </span>
                      </div>
                    )}
                    <div
                      className={`pt-2 flex items-center justify-between text-sm font-bold ${
                        isNeo
                          ? 'border-t-2 border-[#111827] text-[#111827]'
                          : isBotanical
                            ? 'border-t border-[#D4E0D7] text-[#142419]'
                            : 'border-t border-[#E6EEF5] text-[#0F172A]'
                      }`}
                    >
                      <span>Total Bayar di Kasir</span>
                      <span
                        className={`font-mono tabular-nums text-base ${
                          isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#164427]' : 'text-[#0077AD]'
                        }`}
                      >
                        {formatRupiah(confirmedOrder.grandTotal)}
                      </span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setConfirmedOrder(null);
                    setCartOpen(false);
                  }}
                  className={
                    isNeo
                      ? 'w-full py-3 px-4 bg-[#FFD60A] hover:bg-[#FACC15] text-[#111827] border-2 border-[#111827] text-sm font-extrabold rounded-lg shadow-[3px_3px_0px_#111827]'
                      : isBotanical
                        ? 'w-full py-3 px-4 bg-[#164427] hover:bg-[#10341D] text-[#F6F7F2] text-sm font-semibold rounded-xl transition-colors'
                        : 'w-full py-3 px-4 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-sm font-semibold rounded-xl transition-colors'
                  }
                >
                  Pesan Menu Lain
                </button>
              </div>
            ) : cart.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
                <ShoppingBag className={`w-10 h-10 ${isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#5A7262]' : 'text-[#94A3B8]'}`} />
                <p className={`text-sm font-bold ${isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#142419]' : 'text-[#0F172A]'}`}>
                  Keranjang Anda masih kosong
                </p>
                <p className={`text-xs ${isBotanical ? 'text-[#5A7262]' : 'text-[#64748B]'}`}>
                  Pilih kopi, minuman, atau makanan dari daftar menu untuk mulai memesan.
                </p>
                <button
                  type="button"
                  onClick={() => setCartOpen(false)}
                  className={
                    isNeo
                      ? 'mt-2 px-4 py-2 text-xs font-extrabold text-[#111827] bg-[#FFD60A] hover:bg-[#FACC15] border-2 border-[#111827] rounded-lg shadow-[2px_2px_0px_#111827]'
                      : isBotanical
                        ? 'mt-2 px-4 py-2 text-xs font-semibold text-[#F6F7F2] bg-[#164427] hover:bg-[#10341D] rounded-xl'
                        : 'mt-2 px-4 py-2 text-xs font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl'
                  }
                >
                  Lihat Daftar Menu
                </button>
              </div>
            ) : (
              <form
                onSubmit={handleSubmitOrderToCashier}
                className="flex-1 flex flex-col overflow-hidden"
              >
                <div className="flex-1 overflow-y-auto p-6 space-y-5">
                  {/* Cart items */}
                  <div className={isNeo ? 'divide-y-2 divide-[#111827]/15' : isBotanical ? 'divide-y divide-[#D4E0D7]' : 'divide-y divide-[#EAF1F7]'}>
                    {cart.map((item) => {
                      const addOnPerUnit = item.selectedAddOns.reduce(
                        (s, a) => s + Number(a.harga_tambahan ?? a.harga ?? 0),
                        0
                      );
                      const lineTotal =
                        (Number(item.menu.harga_jual ?? 0) + addOnPerUnit) * item.qty;
                      const remainingForItem = getRemainingOnlineQuotaForMenu(
                        item.menu,
                        cart,
                        resepMenu,
                        bahanBaku
                      );
                      const atLimit = remainingForItem <= 0;

                      return (
                        <div key={item.key} className="py-3.5 first:pt-0 space-y-2">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <h3 className={`text-sm ${isNeo ? 'font-extrabold text-[#111827]' : isBotanical ? 'font-semibold text-[#142419]' : 'font-semibold text-[#0F172A]'}`}>
                                {item.menu.nama}
                              </h3>
                              {item.selectedAddOns.length > 0 && (
                                <p className="text-xs text-[#64748B] mt-0.5">
                                  +{item.selectedAddOns.map((a) => a.nama).join(', ')}
                                </p>
                              )}
                              {item.catatan && (
                                <p className="text-xs text-[#64748B] mt-0.5">
                                  Catatan: {item.catatan}
                                </p>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => removeCartItem(item.key)}
                              aria-label={`Hapus ${item.menu.nama}`}
                              className={
                                isNeo
                                  ? 'p-1.5 text-[#111827] hover:text-red-700 rounded-lg shrink-0'
                                  : 'p-1.5 text-[#64748B] hover:text-red-600 rounded-lg shrink-0'
                              }
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>

                          <div className="flex items-center justify-between gap-3">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => updateCartQty(item.key, -1)}
                                aria-label="Kurangi jumlah"
                                className={
                                  isNeo
                                    ? 'w-8 h-8 rounded-lg border-2 border-[#111827] bg-white hover:bg-[#FFD60A] flex items-center justify-center shadow-[2px_2px_0px_#111827]'
                                    : isBotanical
                                      ? 'w-8 h-8 rounded-lg border border-[#C8D8CB] bg-[#F6F7F2] hover:bg-[#EBF2EC] flex items-center justify-center'
                                      : 'w-8 h-8 rounded-lg border border-[#CBD9E6] bg-[#F4F8FB] hover:bg-[#E8F7FE] flex items-center justify-center'
                                }
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                              <span className="w-6 text-center text-xs font-mono tabular-nums font-bold">
                                {item.qty}
                              </span>
                              <button
                                type="button"
                                disabled={atLimit}
                                onClick={() => updateCartQty(item.key, 1)}
                                aria-label="Tambah jumlah"
                                className={
                                  isNeo
                                    ? 'w-8 h-8 rounded-lg border-2 border-[#111827] bg-white hover:bg-[#FFD60A] flex items-center justify-center shadow-[2px_2px_0px_#111827] disabled:opacity-40 disabled:cursor-not-allowed'
                                    : isBotanical
                                      ? 'w-8 h-8 rounded-lg border border-[#C8D8CB] bg-[#F6F7F2] hover:bg-[#EBF2EC] flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed'
                                      : 'w-8 h-8 rounded-lg border border-[#CBD9E6] bg-[#F4F8FB] hover:bg-[#E8F7FE] flex items-center justify-center disabled:opacity-40 disabled:cursor-not-allowed'
                                }
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <span className={`text-sm font-mono tabular-nums ${isNeo ? 'font-extrabold text-[#111827]' : isBotanical ? 'font-bold text-[#142419]' : 'font-bold text-[#0F172A]'}`}>
                              {formatRupiah(lineTotal)}
                            </span>
                          </div>

                          {atLimit && (
                            <p className={`text-[11px] ${isNeo ? 'font-bold text-[#92400E]' : 'font-medium text-amber-700'}`}>
                              Stok tinggal 5 porsi, khusus pesan langsung di kasir ya
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {/* Customer Info */}
                  <div
                    className={`pt-4 space-y-3.5 ${
                      isNeo
                        ? 'border-t-2 border-[#111827]'
                        : isBotanical
                          ? 'border-t border-[#D4E0D7]'
                          : 'border-t border-[#E6EEF5]'
                    }`}
                  >
                    <div>
                      <label
                        htmlFor="online-customer-name"
                        className={`block text-xs mb-1.5 ${
                          isNeo ? 'font-bold text-[#111827]' : isBotanical ? 'font-semibold text-[#142419]' : 'font-semibold text-[#0F172A]'
                        }`}
                      >
                        Nama Pemesan
                      </label>
                      <input
                        id="online-customer-name"
                        type="text"
                        required
                        value={customerName}
                        onChange={(e) => setCustomerName(e.target.value)}
                        placeholder="Contoh: Andi"
                        className={
                          isNeo
                            ? 'w-full px-3.5 py-2.5 bg-white border-2 border-[#111827] rounded-lg text-sm text-[#111827] font-medium focus:outline-none focus:bg-[#FFFDF4]'
                            : isBotanical
                              ? 'w-full px-3.5 py-2.5 bg-[#F6F7F2] border border-[#C8D8CB] rounded-xl text-sm text-[#142419] focus:outline-none focus:bg-white focus:border-[#164427]'
                              : 'w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]'
                        }
                      />
                    </div>

                    <div
                      className={
                        isNeo
                          ? 'grid grid-cols-2 gap-2 p-1 bg-white border-2 border-[#111827] rounded-lg'
                          : isBotanical
                            ? 'grid grid-cols-2 gap-2 p-1 bg-[#F6F7F2] border border-[#D4E0D7] rounded-xl'
                            : 'grid grid-cols-2 gap-2 p-1 bg-[#F4F8FB] border border-[#DCE7F0] rounded-xl'
                      }
                    >
                      <button
                        type="button"
                        onClick={() => setOrderType('DINE_IN')}
                        className={`py-2 text-xs rounded-lg transition-colors whitespace-nowrap ${
                          isNeo
                            ? orderType === 'DINE_IN'
                              ? 'bg-[#FFD60A] border-2 border-[#111827] text-[#111827] font-extrabold'
                              : 'text-[#111827] font-bold hover:bg-[#FFFDF4]'
                            : isBotanical
                              ? orderType === 'DINE_IN'
                                ? 'bg-white text-[#164427] shadow-xs font-semibold'
                                : 'text-[#5A7262] hover:text-[#142419] font-semibold'
                              : orderType === 'DINE_IN'
                                ? 'bg-white text-[#0077AD] shadow-xs font-semibold'
                                : 'text-[#64748B] hover:text-[#0F172A] font-semibold'
                        }`}
                      >
                        Dine In (Di Tempat)
                      </button>
                      <button
                        type="button"
                        onClick={() => setOrderType('TAKE_AWAY')}
                        className={`py-2 text-xs rounded-lg transition-colors whitespace-nowrap ${
                          isNeo
                            ? orderType === 'TAKE_AWAY'
                              ? 'bg-[#FFD60A] border-2 border-[#111827] text-[#111827] font-extrabold'
                              : 'text-[#111827] font-bold hover:bg-[#FFFDF4]'
                            : isBotanical
                              ? orderType === 'TAKE_AWAY'
                                ? 'bg-white text-[#164427] shadow-xs font-semibold'
                                : 'text-[#5A7262] hover:text-[#142419] font-semibold'
                              : orderType === 'TAKE_AWAY'
                                ? 'bg-white text-[#0077AD] shadow-xs font-semibold'
                                : 'text-[#64748B] hover:text-[#0F172A] font-semibold'
                        }`}
                      >
                        Take Away (Bungkus)
                      </button>
                    </div>

                    {orderType === 'DINE_IN' && (
                      <div>
                        <label
                          htmlFor="online-table-number"
                          className={`block text-xs mb-1.5 ${
                            isNeo ? 'font-bold text-[#111827]' : isBotanical ? 'font-semibold text-[#142419]' : 'font-semibold text-[#0F172A]'
                          }`}
                        >
                          Nomor Meja (Opsional)
                        </label>
                        <input
                          id="online-table-number"
                          type="text"
                          value={tableNumber}
                          onChange={(e) => setTableNumber(e.target.value)}
                          placeholder="Contoh: 04"
                          className={
                            isNeo
                              ? 'w-full px-3.5 py-2.5 bg-white border-2 border-[#111827] rounded-lg text-sm text-[#111827] font-medium focus:outline-none focus:bg-[#FFFDF4]'
                              : isBotanical
                                ? 'w-full px-3.5 py-2.5 bg-[#F6F7F2] border border-[#C8D8CB] rounded-xl text-sm text-[#142419] focus:outline-none focus:bg-white focus:border-[#164427]'
                                : 'w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]'
                          }
                        />
                      </div>
                    )}

                    <div>
                      <label
                        htmlFor="online-order-note"
                        className={`block text-xs mb-1.5 ${
                          isNeo ? 'font-bold text-[#111827]' : isBotanical ? 'font-semibold text-[#142419]' : 'font-semibold text-[#0F172A]'
                        }`}
                      >
                        Catatan Pesanan (Opsional)
                      </label>
                      <input
                        id="online-order-note"
                        type="text"
                        value={orderNote}
                        onChange={(e) => setOrderNote(e.target.value)}
                        placeholder="Contoh: Tolong sediakan sedotan kertas"
                        className={
                          isNeo
                            ? 'w-full px-3.5 py-2.5 bg-white border-2 border-[#111827] rounded-lg text-sm text-[#111827] font-medium focus:outline-none focus:bg-[#FFFDF4]'
                            : isBotanical
                              ? 'w-full px-3.5 py-2.5 bg-[#F6F7F2] border border-[#C8D8CB] rounded-xl text-sm text-[#142419] focus:outline-none focus:bg-white focus:border-[#164427]'
                              : 'w-full px-3.5 py-2.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]'
                        }
                      />
                    </div>
                  </div>

                  {/* Summary Totals */}
                  <div
                    className={
                      isNeo
                        ? 'p-4 rounded-xl bg-white border-2 border-[#111827] shadow-[3px_3px_0px_#111827] space-y-2 text-xs'
                        : isBotanical
                          ? 'p-4 rounded-xl bg-[#F6F7F2] border border-[#D4E0D7] space-y-2 text-xs'
                          : 'p-4 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] space-y-2 text-xs'
                    }
                  >
                    <div className="flex justify-between text-[#475569]">
                      <span>Subtotal</span>
                      <span className="font-mono tabular-nums font-semibold text-[#0F172A]">
                        {formatRupiah(cartSummary.subtotal)}
                      </span>
                    </div>
                    {cartSummary.serviceAmount > 0 && (
                      <div className="flex justify-between text-[#475569]">
                        <span>Service Charge ({cartSummary.servicePct}%)</span>
                        <span className="font-mono tabular-nums">
                          {formatRupiah(cartSummary.serviceAmount)}
                        </span>
                      </div>
                    )}
                    {cartSummary.pajakAmount > 0 && (
                      <div className="flex justify-between text-[#475569]">
                        <span>Pajak ({cartSummary.pajakPct}%)</span>
                        <span className="font-mono tabular-nums">
                          {formatRupiah(cartSummary.pajakAmount)}
                        </span>
                      </div>
                    )}
                    <div
                      className={`pt-2 flex justify-between text-sm font-bold ${
                        isNeo
                          ? 'border-t-2 border-[#111827] text-[#111827]'
                          : isBotanical
                            ? 'border-t border-[#D4E0D7] text-[#142419]'
                            : 'border-t border-[#DCE7F0] text-[#0F172A]'
                      }`}
                    >
                      <span>Total Bayar di Kasir</span>
                      <span
                        className={`font-mono tabular-nums ${
                          isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#164427]' : 'text-[#0077AD]'
                        }`}
                      >
                        {formatRupiah(cartSummary.grandTotal)}
                      </span>
                    </div>
                  </div>

                  {/* Pay at Cashier Notice */}
                  <div
                    className={
                      isNeo
                        ? 'p-3.5 rounded-xl bg-[#38BDF8]/30 border-2 border-[#111827] flex items-start gap-3'
                        : isBotanical
                          ? 'p-3.5 rounded-xl bg-[#EBF2EC] border border-[#C8D8CB] flex items-start gap-3'
                          : 'p-3.5 rounded-xl bg-[#E8F7FE] border border-[#CBEAF9] flex items-start gap-3'
                    }
                  >
                    <Banknote
                      className={`w-4 h-4 shrink-0 mt-0.5 ${
                        isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#164427]' : 'text-[#0077AD]'
                      }`}
                    />
                    <div className="text-xs leading-relaxed">
                      <span className={`font-bold block ${isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#142419]' : 'text-[#0F172A]'}`}>
                        Pembayaran di Kasir
                      </span>
                      <span className={isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#4A6151]' : 'text-[#475569]'}>
                        Pesanan dikirim langsung ke antrean kasir. Silakan lakukan pembayaran di kasir.
                      </span>
                    </div>
                  </div>

                  {submitNotice && (
                    <div
                      className={`p-3 rounded-xl text-xs leading-relaxed ${
                        isNeo
                          ? 'bg-[#FDE68A] border-2 border-[#111827] text-[#111827] font-bold'
                          : 'bg-amber-50 border border-amber-200 text-amber-900'
                      }`}
                    >
                      {submitNotice}
                    </div>
                  )}
                </div>

                {/* Checkout Actions */}
                <div
                  className={`p-5 space-y-2.5 ${
                    isNeo
                      ? 'bg-white border-t-2 border-[#111827]'
                      : isBotanical
                        ? 'bg-[#F6F7F2] border-t border-[#D4E0D7]'
                        : 'bg-[#F4F8FB] border-t border-[#E6EEF5]'
                  }`}
                >
                  <button
                    type="submit"
                    disabled={submittingOrder}
                    className={
                      isNeo
                        ? 'w-full py-3 px-4 bg-[#FFD60A] hover:bg-[#FACC15] text-[#111827] border-2 border-[#111827] text-sm font-extrabold rounded-lg shadow-[3px_3px_0px_#111827] active:translate-x-[2px] active:translate-y-[2px] active:shadow-none transition-all flex items-center justify-center gap-2 disabled:opacity-60'
                        : isBotanical
                          ? 'w-full py-3 px-4 bg-[#164427] hover:bg-[#10341D] text-[#F6F7F2] text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2 disabled:opacity-60'
                          : 'w-full py-3 px-4 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-sm font-semibold rounded-xl transition-colors flex items-center justify-center gap-2 disabled:opacity-60'
                    }
                  >
                    {submittingOrder && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>Kirim Pesanan · Bayar di Kasir</span>
                  </button>

                  <div className="grid grid-cols-2 gap-2">
                    {whatsappHref ? (
                      <a
                        href={whatsappHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={
                          isNeo
                            ? 'py-2.5 px-3 bg-[#4ADE80] hover:bg-[#22C55E] text-[#111827] border-2 border-[#111827] text-xs font-extrabold rounded-lg shadow-[2px_2px_0px_#111827] transition-all flex items-center justify-center gap-1.5 whitespace-nowrap'
                            : 'py-2.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold rounded-xl transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap'
                        }
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        Via WhatsApp
                      </a>
                    ) : (
                      <div
                        className={
                          isNeo
                            ? 'py-2.5 px-3 bg-[#F1F5F9] border-2 border-[#111827] text-[#64748B] text-xs font-bold rounded-lg flex items-center justify-center gap-1.5 whitespace-nowrap'
                            : isBotanical
                              ? 'py-2.5 px-3 bg-white border border-[#D4E0D7] text-[#7D9484] text-xs font-medium rounded-xl flex items-center justify-center gap-1.5 whitespace-nowrap'
                              : 'py-2.5 px-3 bg-white border border-[#DCE7F0] text-[#94A3B8] text-xs font-medium rounded-xl flex items-center justify-center gap-1.5 whitespace-nowrap'
                        }
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        WA Belum Diatur
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={handleCopySummary}
                      className={
                        isNeo
                          ? 'py-2.5 px-3 bg-white hover:bg-[#FFFDF4] text-[#111827] border-2 border-[#111827] text-xs font-extrabold rounded-lg shadow-[2px_2px_0px_#111827] transition-all flex items-center justify-center gap-1.5 whitespace-nowrap'
                          : isBotanical
                            ? 'py-2.5 px-3 bg-white hover:bg-[#EBF2EC] text-[#164427] border border-[#C8D8CB] text-xs font-semibold rounded-xl transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap'
                            : 'py-2.5 px-3 bg-white hover:bg-[#E8F7FE] text-[#0077AD] border border-[#CBD9E6] text-xs font-semibold rounded-xl transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap'
                      }
                    >
                      {copiedSummary ? (
                        <>
                          <Check className={`w-3.5 h-3.5 ${isNeo ? 'text-[#111827]' : isBotanical ? 'text-[#164427]' : 'text-emerald-600'}`} />
                          Tersalin
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          Salin Pesanan
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
      {/* Toast Notifikasi Batas Stok Online */}
      {stockNotice && (
        <div
          role="status"
          aria-live="polite"
          className={
            isNeo
              ? 'fixed bottom-20 sm:bottom-6 left-1/2 -translate-x-1/2 z-[60] max-w-[calc(100vw-2rem)] text-center px-4 py-2.5 rounded-lg bg-[#FFD60A] text-[#111827] text-xs font-extrabold shadow-[4px_4px_0px_#111827] border-2 border-[#111827]'
              : isBotanical
                ? 'fixed bottom-20 sm:bottom-6 left-1/2 -translate-x-1/2 z-[60] max-w-[calc(100vw-2rem)] text-center px-4 py-2.5 rounded-xl bg-[#164427] text-[#F6F7F2] text-xs font-semibold shadow-lg border border-[#2A5E3D]'
                : 'fixed bottom-20 sm:bottom-6 left-1/2 -translate-x-1/2 z-[60] max-w-[calc(100vw-2rem)] text-center px-4 py-2.5 rounded-xl bg-[#0F172A] text-white text-xs font-semibold shadow-lg border border-white/10'
          }
        >
          {stockNotice}
        </div>
      )}
    </div>
  );
}

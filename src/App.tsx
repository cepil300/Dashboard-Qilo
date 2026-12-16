import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import {
  BarChart3,
  Coffee,
  Loader2,
  LogOut,
  Moon,
  Package,
  QrCode,
  RefreshCw,
  Settings,
  Sun,
  User,
  UtensilsCrossed,
} from 'lucide-react';
import {
  adaptiveMutate,
  getErrorMessage,
  getExpensePaymentMethod,
  isMenuAvailable,
  normalizeBahanBakuFields,
  normalizeBahanKategori,
  normalizeBahanSatuan,
  normalizeOnlineMenuTheme,
  readBahanMinStockOverride,
  readOnlineMenuTheme,
  supabase,
  writeOnlineMenuTheme,
  type AddOn,
  type BahanBaku,
  type HoldOrder,
  type Karyawan,
  type Kategori,
  type LogStok,
  type MenuAddOnCrossRef,
  type MenuItem,
  type OnlineMenuTheme,
  type PengeluaranKas,
  type Profile,
  type ResepAddOn,
  type ResepMenu,
  type ShiftKasir,
  type Transaksi,
  type WasteLog,
} from './lib/supabase';
import {
  formatDateTime,
  formatRupiah,
  getSortableTimeMs,
  isLowStock,
  normalizeTimestamp,
} from './utils/format';
import { AuthView } from './components/AuthView';
import { DashboardPage } from './components/DashboardPage';
import { MenuPage } from './components/MenuPage';
import { InventoryPage } from './components/InventoryPage';
import { SettingsPage } from './components/SettingsPage';
import { OnlineMenuPage } from './components/OnlineMenuPage';
import { OnlineMenuView } from './components/OnlineMenuView';
import { ToastContainer, type ToastItem, type ToastType } from './components/Toast';

type NavTab = 'dashboard' | 'online-menu' | 'menus' | 'inventory' | 'settings';

const NAV_ITEMS: { id: NavTab; label: string; shortLabel: string; icon: typeof BarChart3 }[] = [
  { id: 'dashboard', label: 'Dashboard & Laporan', shortLabel: 'Laporan', icon: BarChart3 },
  { id: 'online-menu', label: 'Menu Digital', shortLabel: 'Digital', icon: QrCode },
  { id: 'menus', label: 'Manajemen Menu', shortLabel: 'Menu', icon: UtensilsCrossed },
  { id: 'inventory', label: 'Stok & Bahan Baku', shortLabel: 'Stok', icon: Package },
  { id: 'settings', label: 'Pengaturan Toko', shortLabel: 'Toko', icon: Settings },
];

interface PublicOnlineMenuRoute {
  storeId: string;
  table: string;
  snapshot: string;
  theme?: OnlineMenuTheme;
}

function resolvePublicOnlineMenuRoute(): PublicOnlineMenuRoute | null {
  if (typeof window === 'undefined') return null;
  const searchParams = new URLSearchParams(window.location.search);
  const queryStoreId = (searchParams.get('menu') || searchParams.get('toko') || '').trim();
  const tableParam = (searchParams.get('meja') || searchParams.get('table') || '').trim();
  const rawQueryTheme = (searchParams.get('tema') || searchParams.get('theme') || '').trim();
  const hash = window.location.hash || '';
  const hashSnapMatch = hash.match(/[#&]c=([^&]+)/i);
  const snapshotParam = (
    searchParams.get('c') ||
    (hashSnapMatch && hashSnapMatch[1] ? decodeURIComponent(hashSnapMatch[1]) : '')
  ).trim();

  if (queryStoreId || snapshotParam) {
    return {
      storeId: queryStoreId,
      table: tableParam,
      snapshot: snapshotParam,
      ...(rawQueryTheme ? { theme: normalizeOnlineMenuTheme(rawQueryTheme) } : {}),
    };
  }

  const hashMatch = hash.match(/^#\/menu\/([^/?#]+)/i);
  if (hashMatch && hashMatch[1]) {
    const hashQueryIdx = hash.indexOf('?');
    let hashTable = tableParam;
    let hashTheme = rawQueryTheme;
    if (hashQueryIdx >= 0) {
      const hashParams = new URLSearchParams(hash.slice(hashQueryIdx + 1));
      if (!hashTable) {
        hashTable = (hashParams.get('meja') || hashParams.get('table') || '').trim();
      }
      if (!hashTheme) {
        hashTheme = (hashParams.get('tema') || hashParams.get('theme') || '').trim();
      }
    }
    return {
      storeId: decodeURIComponent(hashMatch[1]),
      table: hashTable,
      snapshot: snapshotParam,
      ...(hashTheme ? { theme: normalizeOnlineMenuTheme(hashTheme) } : {}),
    };
  }

  return null;
}

const normalizeBahanBaku = (b: BahanBaku): BahanBaku => {
  const rawCloudMin = b.stok_minimum ?? b.batas_stok_menipis ?? b.min_stok;
  const parsedCloudMin =
    rawCloudMin !== undefined && rawCloudMin !== null && Number.isFinite(Number(rawCloudMin))
      ? Math.max(0, Number(rawCloudMin))
      : null;
  const fallbackMin =
    parsedCloudMin === null
      ? readBahanMinStockOverride(b.user_id, {
          id: b.id,
          cloud_id: b.cloud_id,
          local_id: b.local_id,
        })
      : null;
  const resolvedMin = parsedCloudMin ?? fallbackMin ?? 0;

  const normalizedSatuan = normalizeBahanSatuan(b.satuan ?? b.unit, 'gram');

  return {
    ...b,
    kategori: normalizeBahanKategori(b.kategori),
    satuan: normalizedSatuan,
    unit: normalizedSatuan,
    stok_minimum: resolvedMin,
    batas_stok_menipis: resolvedMin,
    harga_modal_satuan: Number(b.harga_modal_satuan ?? b.harga_beli_per_satuan ?? 0),
    ...normalizeBahanBakuFields(b),
  };
};

const normalizeMenuItem = (m: MenuItem, cats: Kategori[]): MenuItem => {
  const catName =
    m.kategori?.trim() ||
    (m.kategori_local_id !== undefined && m.kategori_local_id !== null
      ? cats.find((k) => k.local_id === m.kategori_local_id)?.nama
      : undefined) ||
    'Umum';
  const resolvedAvailable = isMenuAvailable(m);
  const rawMinStock = m.stok_minimum ?? m.min_stok;
  const parsedMinStock =
    rawMinStock !== undefined && rawMinStock !== null && Number.isFinite(Number(rawMinStock))
      ? Math.max(0, Number(rawMinStock))
      : null;
  return {
    ...m,
    kategori: catName,
    hpp: Number(m.hpp ?? m.harga_modal ?? 0),
    stok_langsung: Number(m.stok_langsung ?? m.stok ?? 0),
    stok_minimum: parsedMinStock,
    is_produk_jadi: m.is_produk_jadi ?? m.pakai_resep === false,
    has_add_on: m.has_add_on ?? undefined,
    is_available: resolvedAvailable,
    is_active: resolvedAvailable,
    aktif: resolvedAvailable,
  };
};

const normalizeTransaksi = (t: Transaksi): Transaksi => {
  const resolvedTotal = Number(t.total_bayar ?? t.total ?? 0);
  const resolvedDiskon = Math.max(0, Number(t.diskon ?? 0));
  const resolvedPajak = Number(t.pajak ?? 0);
  const resolvedService = Number(t.service ?? t.service_charge ?? 0);
  const rawPembulatan = Number(t.pembulatan_rupiah ?? 0);
  const resolvedPembulatan = Number.isFinite(rawPembulatan) ? rawPembulatan : 0;
  const rawSubtotal = Number(t.subtotal ?? 0);
  const fallbackSubtotal = Math.max(
    0,
    resolvedTotal - resolvedPajak - resolvedService - resolvedPembulatan + resolvedDiskon
  );
  return {
    ...t,
    nomor_struk: t.nomor_struk ?? '',
    tanggal: Number(t.tanggal ?? t.waktu ?? 0),
    subtotal: rawSubtotal > 0 ? rawSubtotal : fallbackSubtotal,
    diskon: resolvedDiskon,
    keterangan_diskon: t.keterangan_diskon?.trim() || null,
    service: resolvedService,
    pembulatan_rupiah: resolvedPembulatan,
    total_bayar: resolvedTotal,
    total_hpp: Number(t.total_hpp ?? t.total_modal ?? 0),
    metode_bayar: t.metode_bayar ?? t.metode_pembayaran ?? 'TUNAI',
    nama_kasir: t.nama_kasir ?? '',
  };
};

const normalizeResepMenu = (r: ResepMenu): ResepMenu => ({
  ...r,
  bahan_local_id: r.bahan_local_id ?? r.bahan_baku_local_id ?? null,
});

const normalizeResepAddOn = (r: ResepAddOn): ResepAddOn => ({
  ...r,
  bahan_local_id: r.bahan_local_id ?? r.bahan_baku_local_id ?? null,
});

const normalizeLogStok = (l: LogStok): LogStok => ({
  ...l,
  bahan_local_id: l.bahan_local_id ?? l.bahan_baku_local_id ?? null,
  qty_kemasan:
    l.qty_kemasan !== undefined && l.qty_kemasan !== null ? Number(l.qty_kemasan) : null,
  isi_per_kemasan:
    l.isi_per_kemasan !== undefined && l.isi_per_kemasan !== null
      ? Number(l.isi_per_kemasan)
      : null,
});

const normalizeWasteLog = (w: WasteLog): WasteLog => ({
  ...w,
  bahan_local_id: w.bahan_local_id ?? w.bahan_baku_local_id ?? null,
  total_kerugian: w.total_kerugian ?? w.nilai_kerugian ?? w.estimasi_kerugian ?? 0,
  keterangan: w.keterangan ?? w.alasan ?? w.catatan ?? null,
});

const normalizePengeluaranKas = (p: PengeluaranKas): PengeluaranKas => ({
  ...p,
  kategori_pengeluaran: (
    p.kategori_pengeluaran ??
    p.kategori_kas ??
    p.kategori ??
    'OPERASIONAL'
  ).trim(),
  metode_bayar: getExpensePaymentMethod(p),
  jumlah: Number(p.jumlah ?? p.nominal ?? 0),
  oleh: (p.oleh ?? p.nama_kasir ?? 'Kasir').trim(),
  waktu: p.waktu ?? p.tanggal ?? p.created_at ?? null,
  keterangan: (p.keterangan ?? '-').trim() || '-',
});

const normalizeShiftKasir = (s: ShiftKasir): ShiftKasir => ({
  ...s,
  nama_kasir:
    s.nama_kasir ??
    s.kasir ??
    s.nama_karyawan ??
    s.cashier_name ??
    s.kasir_nama ??
    s.opened_by ??
    s.nama_petugas ??
    s.petugas ??
    s.nama ??
    null,
  nama_perangkat:
    s.nama_perangkat ?? s.device_name ?? s.perangkat ?? s.device ?? s.nama_device ?? s.terminal ?? null,
  waktu_buka:
    s.waktu_buka ??
    s.waktu_mulai ??
    s.jam_buka ??
    s.open_time ??
    s.opened_at ??
    s.start_time ??
    s.created_at ??
    null,
  waktu_tutup:
    s.waktu_tutup ??
    s.waktu_selesai ??
    s.jam_tutup ??
    s.close_time ??
    s.closed_at ??
    s.end_time ??
    null,
  total_penjualan:
    s.total_penjualan ??
    Number(s.total_penjualan_tunai ?? 0) + Number(s.total_penjualan_non_tunai ?? 0),
});

async function fetchAllShiftKasir(userId: string): Promise<{ data: ShiftKasir[] | null; error: unknown }> {
  const allRows: ShiftKasir[] = [];
  const pageSize = 1000;
  for (let page = 0; page < 10; page += 1) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await supabase
      .from('shift_kasir')
      .select('*')
      .eq('user_id', userId)
      .range(from, to);
    if (error) return { data: null, error };
    const batch = (data as ShiftKasir[]) ?? [];
    allRows.push(...batch);
    if (batch.length < pageSize) break;
  }
  return { data: allRows, error: null };
}

async function fetchAllLogStok(userId: string): Promise<{ data: LogStok[] | null; error: unknown }> {
  const allRows: LogStok[] = [];
  const pageSize = 1000;
  for (let page = 0; page < 5; page += 1) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await supabase
      .from('log_stok')
      .select('*')
      .eq('user_id', userId)
      .range(from, to);
    if (error) return { data: null, error };
    const batch = (data as LogStok[]) ?? [];
    allRows.push(...batch);
    if (batch.length < pageSize) break;
  }
  return { data: allRows, error: null };
}

async function fetchAllPengeluaranKas(
  userId: string
): Promise<{ data: PengeluaranKas[] | null; error: unknown }> {
  const allRows: PengeluaranKas[] = [];
  const pageSize = 1000;
  for (let page = 0; page < 5; page += 1) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await supabase
      .from('pengeluaran_kas')
      .select('*')
      .eq('user_id', userId)
      .range(from, to);
    if (error) return { data: null, error };
    const batch = (data as PengeluaranKas[]) ?? [];
    allRows.push(...batch);
    if (batch.length < pageSize) break;
  }
  return { data: allRows, error: null };
}

async function fetchAllWasteLog(
  userId: string
): Promise<{ data: WasteLog[] | null; error: unknown }> {
  const allRows: WasteLog[] = [];
  const pageSize = 1000;
  for (let page = 0; page < 5; page += 1) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await supabase
      .from('waste_log')
      .select('*')
      .eq('user_id', userId)
      .range(from, to);
    if (error) return { data: null, error };
    const batch = (data as WasteLog[]) ?? [];
    allRows.push(...batch);
    if (batch.length < pageSize) break;
  }
  return { data: allRows, error: null };
}

const sortTransaksiDesc = (a: Transaksi, b: Transaksi) =>
  normalizeTimestamp(b.tanggal ?? b.waktu) - normalizeTimestamp(a.tanggal ?? a.waktu);

const sortByNamaAsc = <T extends { nama?: string | null }>(a: T, b: T) =>
  (a.nama || '').localeCompare(b.nama || '', 'id-ID');

const sortKategoriAsc = (a: Kategori, b: Kategori) => {
  const orderDiff = Number(a.urutan ?? 9999) - Number(b.urutan ?? 9999);
  if (orderDiff !== 0) return orderDiff;
  return (a.nama || '').localeCompare(b.nama || '', 'id-ID');
};

const sortLogStokDesc = (a: LogStok, b: LogStok) =>
  getSortableTimeMs(b.waktu ?? b.tanggal ?? b.created_at) -
  getSortableTimeMs(a.waktu ?? a.tanggal ?? a.created_at);

const sortShiftDesc = (a: ShiftKasir, b: ShiftKasir) =>
  getSortableTimeMs(b.waktu_buka ?? b.updated_at ?? b.created_at) -
  getSortableTimeMs(a.waktu_buka ?? a.updated_at ?? a.created_at);

const sortHoldOrderDesc = (a: HoldOrder, b: HoldOrder) =>
  getSortableTimeMs(b.waktu_simpan ?? b.updated_at ?? b.created_at) -
  getSortableTimeMs(a.waktu_simpan ?? a.updated_at ?? a.created_at);

const sortPengeluaranDesc = (a: PengeluaranKas, b: PengeluaranKas) =>
  getSortableTimeMs(b.waktu ?? b.tanggal ?? b.created_at) -
  getSortableTimeMs(a.waktu ?? a.tanggal ?? a.created_at);

const sortWasteDesc = (a: WasteLog, b: WasteLog) =>
  getSortableTimeMs(b.waktu ?? b.tanggal ?? b.created_at) -
  getSortableTimeMs(a.waktu ?? a.tanggal ?? a.created_at);

export default function App() {
  const [publicMenuRoute, setPublicMenuRoute] = useState<PublicOnlineMenuRoute | null>(() =>
    resolvePublicOnlineMenuRoute()
  );
  const [previewTableParam, setPreviewTableParam] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [sidebarHovered, setSidebarHovered] = useState(false);
  const [dashboardDark, setDashboardDark] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem('qilo_dashboard_dark_mode') === 'true';
    } catch {
      return false;
    }
  });

  const [profile, setProfile] = useState<Profile | null>(null);
  const [menus, setMenus] = useState<MenuItem[]>([]);
  const [kategoriList, setKategoriList] = useState<Kategori[]>([]);
  const [karyawan, setKaryawan] = useState<Karyawan[]>([]);
  const [bahanBaku, setBahanBaku] = useState<BahanBaku[]>([]);
  const [resepMenu, setResepMenu] = useState<ResepMenu[]>([]);
  const [addOns, setAddOns] = useState<AddOn[]>([]);
  const [resepAddOn, setResepAddOn] = useState<ResepAddOn[]>([]);
  const [menuAddOns, setMenuAddOns] = useState<MenuAddOnCrossRef[]>([]);
  const [transaksi, setTransaksi] = useState<Transaksi[]>([]);
  const [pengeluaranKas, setPengeluaranKas] = useState<PengeluaranKas[]>([]);
  const [wasteLog, setWasteLog] = useState<WasteLog[]>([]);
  const [shiftKasir, setShiftKasir] = useState<ShiftKasir[]>([]);
  const [logStok, setLogStok] = useState<LogStok[]>([]);
  const [holdOrders, setHoldOrders] = useState<HoldOrder[]>([]);
  const [dataLoading, setDataLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [onlineMenuTheme, setOnlineMenuTheme] = useState<OnlineMenuTheme>('clean');
  const [savingOnlineMenuTheme, setSavingOnlineMenuTheme] = useState(false);

  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const notify = useCallback((type: ToastType, message: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev, { id, type, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toggleDashboardDark = useCallback(() => {
    setDashboardDark((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        try {
          window.localStorage.setItem('qilo_dashboard_dark_mode', String(next));
        } catch {
          // Ignore storage quota errors
        }
      }
      return next;
    });
  }, []);

  const isDashboardShellVisible = Boolean(
    session && !publicMenuRoute && previewTableParam === null
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.toggle(
      'dashboard-dark',
      isDashboardShellVisible && dashboardDark
    );
    return () => {
      document.documentElement.classList.remove('dashboard-dark');
    };
  }, [isDashboardShellVisible, dashboardDark]);

  useEffect(() => {
    const handleLocationChange = () => {
      setPublicMenuRoute(resolvePublicOnlineMenuRoute());
    };
    window.addEventListener('popstate', handleLocationChange);
    window.addEventListener('hashchange', handleLocationChange);
    return () => {
      window.removeEventListener('popstate', handleLocationChange);
      window.removeEventListener('hashchange', handleLocationChange);
    };
  }, []);

  // Check initial session & subscribe to auth state changes
  useEffect(() => {
    let mounted = true;

    supabase.auth
      .getSession()
      .then(({ data, error }) => {
        if (!mounted) return;
        if (error) {
          notify('error', `Gagal memeriksa sesi login: ${error.message}`);
        }
        setSession(data.session ?? null);
        setAuthChecking(false);
      })
      .catch(() => {
        if (mounted) setAuthChecking(false);
      });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!mounted) return;
      setSession(nextSession);
      if (!nextSession) {
        setProfile(null);
        setMenus([]);
        setKategoriList([]);
        setKaryawan([]);
        setBahanBaku([]);
        setResepMenu([]);
        setAddOns([]);
        setResepAddOn([]);
        setMenuAddOns([]);
        setTransaksi([]);
        setPengeluaranKas([]);
        setWasteLog([]);
        setShiftKasir([]);
        setLogStok([]);
        setHoldOrders([]);
        setLastSyncedAt(null);
        setActiveTab('dashboard');
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [notify]);

  const userId = session?.user?.id ?? '';
  const userEmail = session?.user?.email ?? '';

  const fetchAllData = useCallback(
    async (silent = false, showSuccessToast = false) => {
      if (!userId) return;
      if (!silent) setDataLoading(true);
      else setSyncing(true);
      setDataError(null);

      try {
        const [
          profileRes,
          menusRes,
          bahanRes,
          trxRes,
          shiftRes,
          logStokRes,
          holdRes,
          karyawanRes,
          kategoriRes,
          pengeluaranRes,
          wasteRes,
          resepMenuRes,
          addOnsRes,
          resepAddOnRes,
          menuAddOnRes,
        ] = await Promise.all([
          supabase.from('profiles').select('*').eq('id', userId).maybeSingle(),
          supabase.from('menus').select('*').eq('user_id', userId).order('nama', { ascending: true }),
          supabase
            .from('bahan_baku')
            .select('*')
            .eq('user_id', userId)
            .order('nama', { ascending: true }),
          supabase
            .from('transaksi')
            .select('*')
            .eq('user_id', userId),
          fetchAllShiftKasir(userId),
          fetchAllLogStok(userId),
          supabase.from('hold_orders').select('*').eq('user_id', userId).limit(100),
          supabase.from('karyawan').select('*').eq('user_id', userId),
          supabase.from('kategori').select('*').eq('user_id', userId),
          fetchAllPengeluaranKas(userId),
          fetchAllWasteLog(userId),
          supabase.from('resep_menu').select('*').eq('user_id', userId),
          supabase.from('add_ons').select('*').eq('user_id', userId),
          supabase.from('resep_add_on').select('*').eq('user_id', userId),
          supabase.from('menu_add_on_cross_ref').select('*').eq('user_id', userId),
        ]);

        if (profileRes.error) throw profileRes.error;
        if (menusRes.error) throw menusRes.error;
        if (bahanRes.error) throw bahanRes.error;
        if (trxRes.error) throw trxRes.error;

        let resolvedProfile = profileRes.data as Profile | null;
        if (!resolvedProfile && session?.user) {
          const fallbackName =
            (session.user.user_metadata?.nama_toko as string | undefined) ||
            session.user.email?.split('@')[0] ||
            'Kedai Qilo';
          const nowIso = new Date().toISOString();
          try {
            await adaptiveMutate(
              'upsert',
              'profiles',
              {
                id: userId,
                nama_toko: fallbackName,
                owner_pin: '123456',
                pin_owner: '123456',
                updated_at: nowIso,
              },
              { onConflict: 'id' }
            );
            const { data: createdProfile } = await supabase
              .from('profiles')
              .select('*')
              .eq('id', userId)
              .maybeSingle();
            resolvedProfile = (createdProfile as Profile | null) ?? {
              id: userId,
              nama_toko: fallbackName,
              owner_pin: '123456',
              pin_owner: '123456',
              updated_at: nowIso,
            };
          } catch {
            resolvedProfile = {
              id: userId,
              nama_toko: fallbackName,
              owner_pin: '123456',
              pin_owner: '123456',
              updated_at: nowIso,
            };
          }
        }

        const loadedKategori = ((kategoriRes.data as Kategori[]) ?? []).sort(sortKategoriAsc);
        if (!kategoriRes.error && kategoriRes.data) {
          setKategoriList(loadedKategori);
        }

        setProfile(resolvedProfile);
        if (resolvedProfile?.online_menu_theme) {
          const cloudTheme = normalizeOnlineMenuTheme(resolvedProfile.online_menu_theme);
          setOnlineMenuTheme(cloudTheme);
          writeOnlineMenuTheme(userId, cloudTheme);
        } else {
          setOnlineMenuTheme(readOnlineMenuTheme(userId));
        }
        setMenus(
          ((menusRes.data as MenuItem[]) ?? [])
            .map((m) => normalizeMenuItem(m, loadedKategori))
            .sort(sortByNamaAsc)
        );
        setBahanBaku(
          ((bahanRes.data as BahanBaku[]) ?? []).map(normalizeBahanBaku).sort(sortByNamaAsc)
        );
        setTransaksi(
          ((trxRes.data as Transaksi[]) ?? []).map(normalizeTransaksi).sort(sortTransaksiDesc)
        );

        if (!shiftRes.error && shiftRes.data) {
          setShiftKasir((shiftRes.data as ShiftKasir[]).map(normalizeShiftKasir).sort(sortShiftDesc));
        }
        if (!logStokRes.error && logStokRes.data) {
          setLogStok((logStokRes.data as LogStok[]).map(normalizeLogStok).sort(sortLogStokDesc));
        }
        if (!holdRes.error && holdRes.data) {
          setHoldOrders((holdRes.data as HoldOrder[]).sort(sortHoldOrderDesc));
        }
        if (!karyawanRes.error && karyawanRes.data) {
          setKaryawan((karyawanRes.data as Karyawan[]).sort(sortByNamaAsc));
        }
        if (!pengeluaranRes.error && pengeluaranRes.data) {
          setPengeluaranKas(
            (pengeluaranRes.data as PengeluaranKas[])
              .map(normalizePengeluaranKas)
              .sort(sortPengeluaranDesc)
          );
        }
        if (!wasteRes.error && wasteRes.data) {
          setWasteLog((wasteRes.data as WasteLog[]).map(normalizeWasteLog).sort(sortWasteDesc));
        }
        if (!resepMenuRes.error && resepMenuRes.data) {
          setResepMenu((resepMenuRes.data as ResepMenu[]).map(normalizeResepMenu));
        }
        if (!addOnsRes.error && addOnsRes.data) {
          setAddOns((addOnsRes.data as AddOn[]).sort(sortByNamaAsc));
        }
        if (!resepAddOnRes.error && resepAddOnRes.data) {
          setResepAddOn((resepAddOnRes.data as ResepAddOn[]).map(normalizeResepAddOn));
        }
        if (!menuAddOnRes.error && menuAddOnRes.data) {
          setMenuAddOns(menuAddOnRes.data as MenuAddOnCrossRef[]);
        }

        setLastSyncedAt(Date.now());
        if (showSuccessToast) {
          notify('success', 'Data terbaru berhasil ditarik dari cloud.');
        }
      } catch (err: unknown) {
        const msg = getErrorMessage(err, 'Gagal memuat data dari Supabase.');
        setDataError(msg);
        notify('error', msg);
      } finally {
        setDataLoading(false);
        setSyncing(false);
      }
    },
    [userId, session?.user, notify]
  );

  // Standard cloud pull on initial login / mount (tanpa Realtime listener)
  useEffect(() => {
    if (!userId) return;
    fetchAllData(false);
  }, [userId, fetchAllData]);

  const handleLogout = async () => {
    try {
      const { error } = await supabase.auth.signOut();
      if (error) throw error;
      notify('info', 'Anda telah keluar dari sesi Qilo Point of Sale.');
    } catch (err: unknown) {
      notify('error', getErrorMessage(err, 'Gagal keluar dari akun.'));
    }
  };

  const lowStockCount = useMemo(
    () =>
      bahanBaku.filter((b) =>
        isLowStock(
          b.stok,
          b.satuan,
          b.stok_minimum ?? b.batas_stok_menipis ?? b.min_stok ?? 0
        )
      ).length,
    [bahanBaku]
  );

  const storeName = profile?.nama_toko?.trim() || 'Kedai Qilo POS';

  const handleOnlineMenuThemeChange = useCallback(
    async (nextTheme: OnlineMenuTheme) => {
      if (!userId || nextTheme === onlineMenuTheme) return;
      setOnlineMenuTheme(nextTheme);
      writeOnlineMenuTheme(userId, nextTheme);
      setProfile((prev) => (prev ? { ...prev, online_menu_theme: nextTheme } : prev));
      setSavingOnlineMenuTheme(true);
      try {
        await adaptiveMutate(
          'update',
          'profiles',
          {
            online_menu_theme: nextTheme,
            updated_at: new Date().toISOString(),
          },
          { eq: { id: userId } }
        );
      } catch {
        // Tetap aman meski kolom online_menu_theme belum ada di database;
        // tema tersimpan di localStorage, parameter ?tema=, dan snapshot QR.
      } finally {
        setSavingOnlineMenuTheme(false);
      }
      notify(
        'success',
        nextTheme === 'neobrutalism'
          ? 'Tema Menu Online diubah ke Neobrutalism.'
          : nextTheme === 'botanical'
            ? 'Tema Menu Online diubah ke Forest Botanical.'
            : 'Tema Menu Online diubah ke Clean Modern.'
      );
    },
    [userId, onlineMenuTheme, notify]
  );

  // Public customer-facing Online Menu route (?menu=<storeId> or #/menu/<storeId>)
  if (publicMenuRoute) {
    return (
      <OnlineMenuView
        storeId={publicMenuRoute.storeId}
        initialTable={publicMenuRoute.table}
        snapshotParam={publicMenuRoute.snapshot}
        theme={publicMenuRoute.theme}
      />
    );
  }

  if (authChecking) {
    return (
      <div className="min-h-screen bg-[#F4F8FB] flex flex-col items-center justify-center gap-3">
        <div className="w-11 h-11 rounded-2xl bg-[#00A2E8] flex items-center justify-center text-white">
          <Coffee className="w-6 h-6" />
        </div>
        <div className="flex items-center gap-2 text-sm font-medium text-[#0F172A]">
          <Loader2 className="w-4 h-4 animate-spin text-[#00A2E8]" />
          <span>Memuat sesi Qilo POS...</span>
        </div>
      </div>
    );
  }

  if (!session) {
    return (
      <>
        <AuthView onAuthSuccess={() => notify('success', 'Berhasil masuk ke Qilo Point of Sale.')} />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  if (previewTableParam !== null) {
    return (
      <>
        <OnlineMenuView
          storeId={userId}
          initialTable={previewTableParam}
          theme={onlineMenuTheme}
          isPreview
          onExitPreview={() => setPreviewTableParam(null)}
          onOrderCreated={() => fetchAllData(true, false)}
          initialData={{
            profile: profile
              ? { ...profile, online_menu_theme: onlineMenuTheme }
              : null,
            kategoriList,
            menus,
            addOns,
            menuAddOns,
            resepMenu,
            bahanBaku,
          }}
        />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  return (
    <div className="min-h-screen bg-[#F4F8FB] text-[#0F172A] flex flex-col lg:flex-row">
      {/* Desktop Left Sidebar (Auto-Minimize Icon Rail, expands on hover) */}
      <aside
        onMouseEnter={() => setSidebarHovered(true)}
        onMouseLeave={() => setSidebarHovered(false)}
        className={`hidden lg:flex lg:flex-col lg:fixed lg:inset-y-0 lg:left-0 bg-white border-r border-[#DCE7F0] z-30 transition-all duration-200 ease-out overflow-hidden ${
          sidebarHovered ? 'lg:w-[264px] shadow-xl' : 'lg:w-[76px]'
        }`}
      >
        {/* Brand Header */}
        <div
          className={`border-b border-[#E6EEF5] flex items-center transition-all duration-200 ${
            sidebarHovered ? 'p-5 gap-3' : 'py-5 px-0 justify-center'
          }`}
        >
          <div
            title={storeName}
            className="w-10 h-10 rounded-xl bg-[#00A2E8] text-white flex items-center justify-center shrink-0"
          >
            <Coffee className="w-5 h-5" />
          </div>
          {sidebarHovered && (
            <div className="min-w-0">
              <span className="text-base font-bold text-[#0F172A] block truncate">
                {storeName}
              </span>
              <span className="text-xs text-[#64748B] block truncate">Qilo Point of Sale</span>
            </div>
          )}
        </div>

        {/* Navigation Links */}
        <nav
          className={`flex-1 space-y-1.5 overflow-y-auto ${sidebarHovered ? 'p-4' : 'p-3'}`}
          aria-label="Menu utama"
        >
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={item.label}
                aria-label={item.label}
                onClick={() => setActiveTab(item.id)}
                className={`relative w-full flex items-center rounded-xl text-sm font-semibold transition-colors whitespace-nowrap ${
                  sidebarHovered
                    ? 'justify-between gap-3 px-3.5 py-2.5'
                    : 'justify-center px-0 py-2.5'
                } ${
                  isActive
                    ? 'bg-[#00A2E8] text-white'
                    : 'text-[#475569] hover:bg-[#F4F8FB] hover:text-[#0F172A]'
                }`}
              >
                <span
                  className={`flex items-center min-w-0 ${sidebarHovered ? 'gap-3' : 'justify-center'}`}
                >
                  <Icon className={`w-[18px] h-[18px] shrink-0 ${isActive ? 'text-white' : ''}`} />
                  {sidebarHovered && <span className="truncate">{item.label}</span>}
                </span>

                {item.id === 'inventory' && lowStockCount > 0 && (
                  sidebarHovered ? (
                    <span
                      className={`px-2 py-0.5 text-[11px] font-mono font-bold rounded-md shrink-0 ${
                        isActive
                          ? 'bg-red-500 text-white'
                          : 'bg-red-50 text-red-700 border border-red-200'
                      }`}
                    >
                      {lowStockCount}
                    </span>
                  ) : (
                    <span className="absolute top-1 right-2 min-w-[16px] h-4 px-1 text-[10px] font-mono font-bold bg-red-600 text-white rounded-full flex items-center justify-center leading-none">
                      {lowStockCount}
                    </span>
                  )
                )}
              </button>
            );
          })}
        </nav>

        {/* Account & Logout Footer */}
        <div
          className={`border-t border-[#E6EEF5] space-y-2.5 ${sidebarHovered ? 'p-4' : 'p-3'}`}
        >
          {sidebarHovered ? (
            <div className="px-3 py-2.5 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5]">
              <span className="text-[11px] text-[#64748B] block">Akun Terhubung</span>
              <span className="text-xs font-bold text-[#0F172A] block truncate mt-0.5">
                {profile?.nama_pemilik?.trim() || storeName}
              </span>
            </div>
          ) : (
            <div
              title={profile?.nama_pemilik?.trim() || storeName}
              className="w-10 h-10 mx-auto rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] flex items-center justify-center text-[#0077AD]"
            >
              <User className="w-4 h-4" />
            </div>
          )}

          <button
            type="button"
            onClick={handleLogout}
            title="Logout"
            aria-label="Logout"
            className={`w-full flex items-center justify-center text-sm font-semibold text-red-700 bg-white hover:bg-red-50 border border-[#DCE7F0] hover:border-red-200 rounded-xl transition-colors whitespace-nowrap ${
              sidebarHovered ? 'gap-2 px-4 py-2.5' : 'px-0 py-2.5'
            }`}
          >
            <LogOut className="w-4 h-4 shrink-0" />
            {sidebarHovered && <span>Logout</span>}
          </button>
        </div>
      </aside>

      {/* Mobile Top Header */}
      <header className="lg:hidden sticky top-0 z-30 bg-white border-b border-[#DCE7F0] px-4 py-3 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <span className="text-sm font-bold text-[#0F172A] block truncate">{storeName}</span>
          <span className="text-[11px] text-[#64748B] block truncate">
            {profile?.nama_pemilik?.trim() || 'Akun Terhubung'}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={toggleDashboardDark}
            aria-label={dashboardDark ? 'Aktifkan mode terang' : 'Aktifkan mode gelap'}
            aria-pressed={dashboardDark}
            title={dashboardDark ? 'Mode Terang' : 'Mode Gelap'}
            className="w-8 h-8 inline-flex items-center justify-center text-[#475569] bg-[#F4F8FB] border border-[#DCE7F0] rounded-lg"
          >
            {dashboardDark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() => fetchAllData(true, true)}
            disabled={syncing || dataLoading}
            aria-label="Muat ulang data dari cloud"
            className="inline-flex items-center gap-1.5 px-2.5 py-2 text-xs font-semibold text-[#0077AD] bg-[#F4F8FB] border border-[#DCE7F0] rounded-lg disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-red-700 bg-white border border-[#DCE7F0] rounded-lg whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Logout
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-[76px] flex flex-col min-h-screen pb-20 lg:pb-0">
        {/* Desktop Context Top Bar */}
        <div className="hidden lg:flex items-center justify-between gap-6 px-8 py-4 bg-white/85 backdrop-blur-xs border-b border-[#E6EEF5] sticky top-0 z-20">
          <div className="flex items-center gap-2 text-xs text-[#475569]">
            <span className="font-semibold text-[#0077AD]">{storeName}</span>
            <span aria-hidden="true">/</span>
            <span>{NAV_ITEMS.find((n) => n.id === activeTab)?.label}</span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {lastSyncedAt && (
              <span className="text-[11px] text-[#64748B] font-mono tabular-nums">
                Terakhir tarik cloud: {formatDateTime(lastSyncedAt)}
              </span>
            )}
            <button
              type="button"
              onClick={toggleDashboardDark}
              aria-label={dashboardDark ? 'Aktifkan mode terang' : 'Aktifkan mode gelap'}
              aria-pressed={dashboardDark}
              title={dashboardDark ? 'Mode Terang' : 'Mode Gelap'}
              className="w-8 h-8 inline-flex items-center justify-center text-[#475569] hover:text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-lg transition-colors shrink-0"
            >
              {dashboardDark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => fetchAllData(true, true)}
              disabled={syncing || dataLoading}
              className="inline-flex items-center gap-2 px-3.5 py-1.5 text-xs font-semibold text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-lg transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Menarik Data...' : 'Sinkronkan Data'}
            </button>
          </div>
        </div>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1360px] w-full mx-auto">
          {dataError && (
            <div className="mb-6 p-4 rounded-xl bg-red-50 border border-red-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-red-800">
              <span>Gagal menyinkronkan data: {dataError}</span>
              <button
                type="button"
                onClick={() => fetchAllData(false)}
                className="px-3.5 py-1.5 bg-white border border-red-200 text-red-700 text-xs font-semibold rounded-lg self-start sm:self-auto"
              >
                Coba Lagi
              </button>
            </div>
          )}

          {activeTab === 'dashboard' && (
            <DashboardPage
              userId={userId}
              storeName={profile?.nama_toko ?? undefined}
              storeAddress={profile?.alamat_toko ?? undefined}
              storePhone={profile?.telepon_toko ?? undefined}
              transaksi={transaksi}
              pengeluaranKas={pengeluaranKas}
              wasteLog={wasteLog}
              bahanBaku={bahanBaku}
              menus={menus}
              resepMenu={resepMenu}
              addOns={addOns}
              resepAddOn={resepAddOn}
              karyawan={karyawan}
              shiftKasir={shiftKasir}
              holdOrders={holdOrders}
              loading={dataLoading}
              syncing={syncing}
              onRefresh={() => fetchAllData(true, false)}
              onManualRefresh={() => fetchAllData(true, true)}
              onNotify={notify}
            />
          )}

          {activeTab === 'menus' && (
            <MenuPage
              userId={userId}
              menus={menus}
              kategoriList={kategoriList}
              bahanBaku={bahanBaku}
              resepMenu={resepMenu}
              addOns={addOns}
              resepAddOn={resepAddOn}
              menuAddOns={menuAddOns}
              loading={dataLoading}
              syncing={syncing}
              onRefresh={() => fetchAllData(true, false)}
              onManualRefresh={() => fetchAllData(true, true)}
              onNavigateToInventory={() => setActiveTab('inventory')}
              onNotify={notify}
            />
          )}

          {activeTab === 'online-menu' && (
            <OnlineMenuPage
              userId={userId}
              profile={profile}
              kategoriList={kategoriList}
              menus={menus}
              bahanBaku={bahanBaku}
              resepMenu={resepMenu}
              addOns={addOns}
              menuAddOns={menuAddOns}
              holdOrders={holdOrders}
              selectedTheme={onlineMenuTheme}
              savingTheme={savingOnlineMenuTheme}
              syncing={syncing}
              onThemeChange={handleOnlineMenuThemeChange}
              onRefresh={() => fetchAllData(true, false)}
              onOpenPreview={(tableParam) => setPreviewTableParam(tableParam)}
              onNotify={notify}
            />
          )}

          {activeTab === 'inventory' && (
            <InventoryPage
              userId={userId}
              bahanBaku={bahanBaku}
              menus={menus}
              logStok={logStok}
              wasteLog={wasteLog}
              loading={dataLoading}
              syncing={syncing}
              onRefresh={() => fetchAllData(true, false)}
              onManualRefresh={() => fetchAllData(true, true)}
              onNotify={notify}
            />
          )}

          {activeTab === 'settings' && (
            <SettingsPage
              userId={userId}
              userEmail={userEmail}
              profile={profile}
              karyawan={karyawan}
              kategoriList={kategoriList}
              menus={menus}
              bahanBaku={bahanBaku}
              resepMenu={resepMenu}
              addOns={addOns}
              resepAddOn={resepAddOn}
              menuAddOns={menuAddOns}
              transaksi={transaksi}
              pengeluaranKas={pengeluaranKas}
              wasteLog={wasteLog}
              shiftKasir={shiftKasir}
              logStok={logStok}
              holdOrders={holdOrders}
              onProfileUpdated={() => fetchAllData(true)}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-[#DCE7F0] grid grid-cols-5 px-1 py-1.5"
        aria-label="Navigasi mobile"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`relative flex flex-col items-center justify-center py-1.5 px-1 rounded-xl text-[11px] font-semibold transition-colors whitespace-nowrap ${
                isActive ? 'text-[#0077AD] bg-[#E8F7FE]' : 'text-[#64748B]'
              }`}
            >
              <Icon className={`w-4 h-4 mb-0.5 ${isActive ? 'text-[#00A2E8]' : ''}`} />
              <span>{item.shortLabel}</span>
              {item.id === 'inventory' && lowStockCount > 0 && (
                <span className="absolute top-1 right-3 px-1.5 py-0 text-[10px] font-mono font-bold bg-red-600 text-white rounded-full leading-tight">
                  {lowStockCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

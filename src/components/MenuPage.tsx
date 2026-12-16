import { useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Calculator,
  Coffee,
  Edit3,
  FolderKanban,
  Layers,
  Loader2,
  Package,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  adaptiveMutate,
  deleteByForeignKeys,
  deleteRecord,
  generateCloudId,
  generateLocalId,
  getErrorMessage,
  getMenuLowStockThreshold,
  isMenuAvailable,
  normalizeBahanSatuan,
  sesuaikanStokMenu,
  updateRecordExact,
  type AddOn,
  type BahanBaku,
  type Kategori,
  type MenuAddOnCrossRef,
  type MenuItem,
  type ResepAddOn,
  type ResepMenu,
} from '../lib/supabase';
import { formatNumber, formatRupiah } from '../utils/format';
import {
  computeMenuAvailability,
  findBahanForRecipe,
  getRecipesForMenu,
} from '../utils/menuAvailability';
import { ConfirmModal } from './ConfirmModal';
import { SearchDropdown, type SearchDropdownOption } from './SearchDropdown';

interface MenuPageProps {
  userId: string;
  menus: MenuItem[];
  kategoriList?: Kategori[];
  bahanBaku?: BahanBaku[];
  resepMenu?: ResepMenu[];
  addOns?: AddOn[];
  resepAddOn?: ResepAddOn[];
  menuAddOns?: MenuAddOnCrossRef[];
  loading: boolean;
  syncing?: boolean;
  onRefresh: () => Promise<void>;
  onManualRefresh?: () => Promise<void>;
  onNavigateToInventory?: () => void;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}

const DEFAULT_CATEGORIES = [
  'Kopi & Espresso',
  'Non-Kopi',
  'Makanan & Pastry',
  'Minuman Botol',
  'Snack',
];

interface MenuFormState {
  id: string | null;
  cloud_id: string | null;
  local_id: number | null;
  nama: string;
  kategori: string;
  harga_jual: string;
  hpp: string;
  is_produk_jadi: boolean;
  stok_langsung: string;
  stok_minimum: string;
  is_available: boolean;
}

const EMPTY_FORM: MenuFormState = {
  id: null,
  cloud_id: null,
  local_id: null,
  nama: '',
  kategori: '',
  harga_jual: '',
  hpp: '',
  is_produk_jadi: false,
  stok_langsung: '',
  stok_minimum: '',
  is_available: true,
};

interface RecipeDraftRow {
  bahanId: string;
  jumlah: string;
}

interface RecipeRowDetail {
  bahan: BahanBaku;
  qty: number;
  unitCost: number;
  subtotalCost: number;
  possiblePortions: number;
}

interface RecipeMetrics {
  totalHpp: number;
  estimatedPortions: number;
  hasValidIngredients: boolean;
  limitingBahan: {
    nama: string;
    stok: number;
    satuan: string;
    possiblePortions: number;
  } | null;
  rowDetails: RecipeRowDetail[];
}

function computeRecipeMetrics(
  items: { bahan: BahanBaku; qty: number }[]
): RecipeMetrics {
  const rowDetails: RecipeRowDetail[] = [];
  const aggregatedByBahan = new Map<string, { bahan: BahanBaku; totalQty: number }>();
  let totalCostRaw = 0;

  for (const { bahan, qty } of items) {
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const unitCost = Number(bahan.harga_modal_satuan ?? bahan.harga_beli_per_satuan ?? 0);
    const subtotalCost = qty * unitCost;
    const stokBahan = Number(bahan.stok ?? 0);
    const possiblePortions = stokBahan > 0 ? Math.floor(stokBahan / qty) : 0;

    totalCostRaw += subtotalCost;
    rowDetails.push({
      bahan,
      qty,
      unitCost,
      subtotalCost,
      possiblePortions,
    });

    const existingAgg = aggregatedByBahan.get(bahan.id);
    if (existingAgg) {
      existingAgg.totalQty += qty;
    } else {
      aggregatedByBahan.set(bahan.id, { bahan, totalQty: qty });
    }
  }

  if (aggregatedByBahan.size === 0) {
    return {
      totalHpp: 0,
      estimatedPortions: 0,
      hasValidIngredients: false,
      limitingBahan: null,
      rowDetails,
    };
  }

  let minPortions = Infinity;
  let limitingBahan: RecipeMetrics['limitingBahan'] = null;

  for (const { bahan, totalQty } of aggregatedByBahan.values()) {
    const stokBahan = Number(bahan.stok ?? 0);
    const portions = stokBahan > 0 && totalQty > 0 ? Math.floor(stokBahan / totalQty) : 0;
    if (portions < minPortions) {
      minPortions = portions;
      limitingBahan = {
        nama: bahan.nama,
        stok: stokBahan,
        satuan: bahan.satuan,
        possiblePortions: portions,
      };
    }
  }

  return {
    totalHpp: Math.max(0, Math.round(totalCostRaw)),
    estimatedPortions: Number.isFinite(minPortions) ? Math.max(0, minPortions) : 0,
    hasValidIngredients: true,
    limitingBahan,
    rowDetails,
  };
}

export function MenuPage({
  userId,
  menus,
  kategoriList = [],
  bahanBaku = [],
  resepMenu = [],
  addOns = [],
  resepAddOn = [],
  menuAddOns = [],
  loading,
  syncing = false,
  onRefresh,
  onManualRefresh,
  onNavigateToInventory,
  onNotify,
}: MenuPageProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState<MenuFormState>(EMPTY_FORM);
  const [recipeRows, setRecipeRows] = useState<RecipeDraftRow[]>([]);
  const [selectedAddonIds, setSelectedAddonIds] = useState<string[]>([]);
  const [quickAddonOpen, setQuickAddonOpen] = useState(false);
  const [quickAddonNama, setQuickAddonNama] = useState('');
  const [quickAddonHarga, setQuickAddonHarga] = useState('');
  const [savingQuickAddon, setSavingQuickAddon] = useState(false);
  const [saving, setSaving] = useState(false);
  const [togglingMenuId, setTogglingMenuId] = useState<string | null>(null);

  // Category CRUD Modal
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [editingKategori, setEditingKategori] = useState<Kategori | null>(null);
  const [kategoriNama, setKategoriNama] = useState('');
  const [kategoriUrutan, setKategoriUrutan] = useState('1');
  const [savingKategori, setSavingKategori] = useState(false);
  const [deleteKategoriTarget, setDeleteKategoriTarget] = useState<Kategori | null>(null);
  const [deletingKategori, setDeletingKategori] = useState(false);

  // Add-on CRUD Modal
  const [addonModalOpen, setAddonModalOpen] = useState(false);
  const [editingAddon, setEditingAddon] = useState<AddOn | null>(null);
  const [addonNama, setAddonNama] = useState('');
  const [addonHarga, setAddonHarga] = useState('');
  const [addonRecipes, setAddonRecipes] = useState<RecipeDraftRow[]>([]);
  const [savingAddon, setSavingAddon] = useState(false);
  const [deleteAddonTarget, setDeleteAddonTarget] = useState<AddOn | null>(null);
  const [deletingAddon, setDeletingAddon] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<MenuItem | null>(null);
  const [deleting, setDeleting] = useState(false);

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
    menus.forEach((m) => {
      const name = (m.kategori || '').trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        extra.push(name);
      }
    });
    return [...ordered, ...extra.sort()];
  }, [kategoriList, menus]);

  const suggestedCategories = useMemo(() => {
    const set = new Set<string>([...categories, ...DEFAULT_CATEGORIES]);
    return Array.from(set);
  }, [categories]);

  const categoryDropdownOptions = useMemo<SearchDropdownOption[]>(
    () => suggestedCategories.map((cat) => ({ value: cat, label: cat })),
    [suggestedCategories]
  );

  const bahanDropdownOptions = useMemo<SearchDropdownOption[]>(
    () =>
      bahanBaku.map((b) => {
        const unitLabel = normalizeBahanSatuan(b.satuan ?? b.unit, 'gram');
        return {
          value: b.id,
          label: b.nama,
          sublabel: `Stok: ${formatNumber(b.stok)} ${unitLabel} · ${formatRupiah(b.harga_modal_satuan)}/${unitLabel}`,
          keywords: `${b.kategori ?? ''} ${unitLabel}`,
        };
      }),
    [bahanBaku]
  );

  const filteredMenus = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return menus
      .filter((m) => {
        if (selectedCategory !== 'ALL' && (m.kategori || '').trim() !== selectedCategory) {
          return false;
        }
        if (!q) return true;
        return (
          (m.nama || '').toLowerCase().includes(q) ||
          (m.kategori || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const aActive = isMenuAvailable(a);
        const bActive = isMenuAvailable(b);
        if (aActive !== bActive) return aActive ? -1 : 1;
        return (a.nama || '').localeCompare(b.nama || '', 'id-ID');
      });
  }, [menus, searchQuery, selectedCategory]);

  const negativeStockMenus = useMemo(
    () => menus.filter((m) => m.is_produk_jadi && Number(m.stok_langsung ?? 0) < 0),
    [menus]
  );

  const openAddModal = () => {
    setForm(EMPTY_FORM);
    setRecipeRows([]);
    setSelectedAddonIds([]);
    setQuickAddonOpen(false);
    setQuickAddonNama('');
    setQuickAddonHarga('');
    setModalOpen(true);
  };

  const openEditModal = (menu: MenuItem) => {
    setForm({
      id: menu.id,
      cloud_id: menu.cloud_id ?? null,
      local_id: menu.local_id ?? null,
      nama: menu.nama || '',
      kategori: menu.kategori || '',
      harga_jual: String(menu.harga_jual ?? 0),
      hpp: String(menu.hpp ?? 0),
      is_produk_jadi: Boolean(menu.is_produk_jadi),
      stok_langsung: String(menu.stok_langsung ?? 0),
      stok_minimum: String(getMenuLowStockThreshold(menu)),
      is_available: isMenuAvailable(menu),
    });

    const existingRecipes = getRecipesForMenu(menu, resepMenu);
    setRecipeRows(
      existingRecipes
        .map((r) => {
          const b = findBahanForRecipe(r, bahanBaku);
          if (!b) return null;
          return {
            bahanId: b.id,
            jumlah: String(r.jumlah ?? r.jumlah_pakai ?? r.takaran ?? 0),
          };
        })
        .filter((r): r is RecipeDraftRow => Boolean(r))
    );

    const linkedRefs = menuAddOns.filter(
      (ref) =>
        ref.menu_id === menu.id ||
        (Boolean(menu.cloud_id) && ref.menu_id === menu.cloud_id) ||
        (menu.local_id !== null &&
          menu.local_id !== undefined &&
          ref.menu_local_id === menu.local_id)
    );
    const linkedAddonIds = linkedRefs
      .map((ref) => {
        const matchedAo = addOns.find(
          (ao) =>
            (ref.add_on_id && (ao.id === ref.add_on_id || ao.cloud_id === ref.add_on_id)) ||
            (ref.add_on_local_id !== null &&
              ref.add_on_local_id !== undefined &&
              ao.local_id === ref.add_on_local_id)
        );
        return matchedAo?.id ?? null;
      })
      .filter((id): id is string => Boolean(id));
    setSelectedAddonIds(Array.from(new Set(linkedAddonIds)));
    setQuickAddonOpen(false);
    setQuickAddonNama('');
    setQuickAddonHarga('');
    setModalOpen(true);
  };

  const handleToggleMenuAddon = (addonId: string) => {
    setSelectedAddonIds((prev) =>
      prev.includes(addonId) ? prev.filter((id) => id !== addonId) : [...prev, addonId]
    );
  };

  const handleQuickCreateAddon = async () => {
    const nama = quickAddonNama.trim();
    const hargaTambahan = Math.max(0, Math.round(Number(quickAddonHarga) || 0));
    if (!nama) {
      onNotify('error', 'Nama add-on tidak boleh kosong.');
      return;
    }

    setSavingQuickAddon(true);
    try {
      const nowIso = new Date().toISOString();
      const aoCloudId = generateCloudId();
      const localId = generateLocalId();

      await adaptiveMutate('insert', 'add_ons', {
        id: aoCloudId,
        cloud_id: aoCloudId,
        local_id: localId,
        user_id: userId,
        nama,
        harga_tambahan: hargaTambahan,
        aktif: true,
        updated_at: nowIso,
      });

      await onRefresh();
      setSelectedAddonIds((prev) => (prev.includes(aoCloudId) ? prev : [...prev, aoCloudId]));
      setQuickAddonNama('');
      setQuickAddonHarga('');
      setQuickAddonOpen(false);
      onNotify('success', `Add-on "${nama}" ditambahkan dan dipilih untuk menu ini.`);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menambahkan add-on baru.'));
    } finally {
      setSavingQuickAddon(false);
    }
  };

  const draftRecipeMetrics = useMemo(() => {
    const resolvedItems = recipeRows
      .map((row) => {
        const bahan = bahanBaku.find((b) => b.id === row.bahanId);
        const qty = Number(row.jumlah);
        if (!bahan || !Number.isFinite(qty) || qty <= 0) return null;
        return { bahan, qty };
      })
      .filter((item): item is { bahan: BahanBaku; qty: number } => Boolean(item));
    return computeRecipeMetrics(resolvedItems);
  }, [recipeRows, bahanBaku]);

  const liveHargaJual = Number(form.harga_jual) || 0;
  const liveHpp = form.is_produk_jadi
    ? Math.max(0, Math.round(Number(form.hpp) || 0))
    : draftRecipeMetrics.totalHpp;
  const liveMargin = liveHargaJual - liveHpp;
  const liveMarginPct = liveHargaJual > 0 ? (liveMargin / liveHargaJual) * 100 : 0;

  const handleToggleProdukJadi = () => {
    setForm((f) => {
      const nextIsProdukJadi = !f.is_produk_jadi;
      if (nextIsProdukJadi && (!f.hpp || Number(f.hpp) === 0) && draftRecipeMetrics.totalHpp > 0) {
        return {
          ...f,
          is_produk_jadi: true,
          hpp: String(draftRecipeMetrics.totalHpp),
        };
      }
      return { ...f, is_produk_jadi: nextIsProdukJadi };
    });
  };

  const handleAddRecipeRow = () => {
    if (bahanBaku.length === 0) return;
    setRecipeRows((prev) => [...prev, { bahanId: '', jumlah: '' }]);
  };

  const handleSaveMenu = async (e: FormEvent) => {
    e.preventDefault();
    const nama = form.nama.trim();
    const kategori = form.kategori.trim();
    const hargaJual = Math.max(0, Math.round(Number(form.harga_jual) || 0));
    const existingMenu = form.id ? menus.find((m) => m.id === form.id) : undefined;
    const existingStokRaw = existingMenu?.stok_langsung ?? existingMenu?.stok;
    const existingStok =
      existingStokRaw !== undefined &&
      existingStokRaw !== null &&
      Number.isFinite(Number(existingStokRaw))
        ? Number(existingStokRaw)
        : 0;
    const existingStokMinRaw = existingMenu?.stok_minimum ?? existingMenu?.min_stok;
    const existingStokMin =
      existingStokMinRaw !== undefined &&
      existingStokMinRaw !== null &&
      Number.isFinite(Number(existingStokMinRaw)) &&
      Number(existingStokMinRaw) >= 0
        ? Math.round(Number(existingStokMinRaw))
        : 0;

    const parsedStok = Number(form.stok_langsung);
    const stokLangsung = form.is_produk_jadi
      ? form.stok_langsung.trim() !== '' && Number.isFinite(parsedStok)
        ? parsedStok
        : existingStok
      : existingStok;
    const parsedStokMin = Number(form.stok_minimum);
    const stokMinimum = form.is_produk_jadi
      ? form.stok_minimum.trim() !== '' && Number.isFinite(parsedStokMin) && parsedStokMin >= 0
        ? Math.round(parsedStokMin)
        : existingStokMin
      : existingStokMin;

    if (!nama) {
      onNotify('error', 'Nama menu tidak boleh kosong.');
      return;
    }

    if (!kategori) {
      onNotify('error', 'Kategori menu tidak boleh kosong.');
      return;
    }

    if (!form.is_produk_jadi && !draftRecipeMetrics.hasValidIngredients) {
      onNotify(
        'error',
        'Produk racikan wajib memiliki minimal 1 bahan baku pada resep dengan takaran lebih dari 0.'
      );
      return;
    }

    const hpp = form.is_produk_jadi
      ? Math.max(0, Math.round(Number(form.hpp) || 0))
      : draftRecipeMetrics.totalHpp;

    setSaving(true);
    try {
      const cloudId = form.cloud_id || existingMenu?.cloud_id || form.id || generateCloudId();
      const localId = form.local_id ?? existingMenu?.local_id ?? generateLocalId();
      let targetId = form.id ?? cloudId;
      let resolvedCloudId = cloudId;
      let resolvedLocalId = localId;

      const matchedKategori = kategoriList.find(
        (k) => k.nama.trim().toLowerCase() === kategori.toLowerCase()
      );
      const nowIso = new Date().toISOString();
      const uniqueAddonIds = Array.from(new Set(selectedAddonIds));
      const hasAddOn = uniqueAddonIds.length > 0;

      if (form.id) {
        const stockChangedOnProdukJadi =
          Boolean(existingMenu) &&
          form.is_produk_jadi &&
          Boolean(existingMenu?.is_produk_jadi) &&
          stokLangsung !== Number(existingMenu?.stok_langsung ?? 0);

        const updatePayload: Record<string, unknown> = {
          cloud_id: cloudId,
          local_id: localId,
          nama,
          kategori,
          kategori_id: matchedKategori?.id ?? null,
          kategori_local_id: matchedKategori?.local_id ?? null,
          harga_jual: hargaJual,
          hpp,
          pakai_resep: !form.is_produk_jadi,
          has_add_on: hasAddOn,
          is_produk_jadi: form.is_produk_jadi,
          stok_minimum: stokMinimum,
          is_available: form.is_available,
          is_active: form.is_available,
          aktif: form.is_available,
          updated_at: nowIso,
        };

        if (!stockChangedOnProdukJadi) {
          updatePayload.stok_langsung = stokLangsung;
          updatePayload.stok = stokLangsung;
        }

        const updatedRow = await updateRecordExact(
          'menus',
          {
            id: form.id,
            cloud_id: existingMenu?.cloud_id ?? form.cloud_id,
            local_id: existingMenu?.local_id ?? form.local_id,
          },
          userId,
          updatePayload,
          { aliasOverrides: { is_available: 'is_active', is_active: 'aktif', stok_minimum: 'min_stok' } }
        );

        targetId = String(updatedRow.id || form.id);
        resolvedCloudId = String(updatedRow.cloud_id || cloudId);
        if (updatedRow.local_id !== undefined && updatedRow.local_id !== null) {
          resolvedLocalId = Number(updatedRow.local_id);
        }

        if (stockChangedOnProdukJadi && existingMenu) {
          const delta = stokLangsung - Number(existingMenu.stok_langsung ?? 0);
          await sesuaikanStokMenu({
            userId,
            menuId: targetId,
            delta,
            cloudId: generateCloudId(),
            keterangan: `Penyesuaian stok menu "${nama}" dari Web Backoffice`,
          });
        }
      } else {
        const insertedRows = await adaptiveMutate(
          'insert',
          'menus',
          {
            id: targetId,
            cloud_id: cloudId,
            local_id: localId,
            user_id: userId,
            nama,
            kategori,
            kategori_id: matchedKategori?.id ?? null,
            kategori_local_id: matchedKategori?.local_id ?? null,
            harga_jual: hargaJual,
            hpp,
            pakai_resep: !form.is_produk_jadi,
            has_add_on: hasAddOn,
            is_produk_jadi: form.is_produk_jadi,
            stok_langsung: stokLangsung,
            stok: stokLangsung,
            stok_minimum: stokMinimum,
            is_available: form.is_available,
            is_active: form.is_available,
            aktif: form.is_available,
            updated_at: nowIso,
          },
          {
            returning: true,
            aliasOverrides: { is_available: 'is_active', is_active: 'aktif', stok_minimum: 'min_stok' },
          }
        );
        if (insertedRows[0]?.id) {
          targetId = String(insertedRows[0].id);
        }
        if (insertedRows[0]?.cloud_id) {
          resolvedCloudId = String(insertedRows[0].cloud_id);
        }
        if (insertedRows[0]?.local_id !== undefined && insertedRows[0]?.local_id !== null) {
          resolvedLocalId = Number(insertedRows[0].local_id);
        }
      }

      // Clean up old resep_menu rows (both on update and if switched to Produk Jadi)
      const oldRecipes = resepMenu.filter(
        (r) =>
          r.menu_id === targetId ||
          r.menu_id === resolvedCloudId ||
          (resolvedLocalId && r.menu_local_id === resolvedLocalId)
      );
      for (const oldR of oldRecipes) {
        await deleteRecord('resep_menu', oldR, userId);
      }
      await deleteByForeignKeys('resep_menu', userId, [
        { column: 'menu_id', value: targetId },
        ...(resolvedCloudId !== targetId
          ? [{ column: 'menu_id', value: resolvedCloudId }]
          : []),
        { column: 'menu_local_id', value: resolvedLocalId },
      ]);

      // Insert new resep_menu rows when menu is Racikan Resep
      if (!form.is_produk_jadi) {
        for (const row of recipeRows) {
          const qty = Number(row.jumlah);
          if (!row.bahanId || !Number.isFinite(qty) || qty <= 0) continue;
          const bahan = bahanBaku.find((b) => b.id === row.bahanId);
          if (!bahan) continue;

          const recipeCloudId = generateCloudId();
          await adaptiveMutate('insert', 'resep_menu', {
            id: recipeCloudId,
            cloud_id: recipeCloudId,
            local_id: generateLocalId(),
            user_id: userId,
            menu_id: targetId,
            menu_local_id: resolvedLocalId,
            bahan_id: bahan.id,
            bahan_baku_id: bahan.id,
            bahan_local_id: bahan.local_id ?? null,
            jumlah_pakai: qty,
            updated_at: nowIso,
          });
        }
      }

      // Clean up old menu_add_on_cross_ref rows and insert selected Add-Ons
      const oldCrossRefs = menuAddOns.filter(
        (ref) =>
          ref.menu_id === targetId ||
          ref.menu_id === resolvedCloudId ||
          (resolvedLocalId && ref.menu_local_id === resolvedLocalId)
      );
      for (const oldRef of oldCrossRefs) {
        await deleteRecord('menu_add_on_cross_ref', oldRef, userId);
      }
      await deleteByForeignKeys('menu_add_on_cross_ref', userId, [
        { column: 'menu_id', value: targetId },
        ...(resolvedCloudId !== targetId
          ? [{ column: 'menu_id', value: resolvedCloudId }]
          : []),
        { column: 'menu_local_id', value: resolvedLocalId },
      ]);

      for (const addonId of uniqueAddonIds) {
        const addon = addOns.find((a) => a.id === addonId);
        if (!addon) continue;

        let addonLocalId = addon.local_id ?? null;
        if (addonLocalId === null) {
          addonLocalId = generateLocalId();
          await updateRecordExact('add_ons', addon, userId, {
            local_id: addonLocalId,
            updated_at: nowIso,
          });
        }

        const refCloudId = generateCloudId();
        await adaptiveMutate('insert', 'menu_add_on_cross_ref', {
          id: refCloudId,
          cloud_id: refCloudId,
          local_id: generateLocalId(),
          user_id: userId,
          menu_id: targetId,
          menu_local_id: resolvedLocalId,
          add_on_id: addon.id,
          add_on_local_id: addonLocalId,
          updated_at: nowIso,
        });
      }

      await onRefresh();
      setModalOpen(false);
      onNotify(
        'success',
        form.id ? `Menu "${nama}" berhasil diperbarui.` : `Menu "${nama}" berhasil ditambahkan.`
      );
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menyimpan data menu.'));
    } finally {
      setSaving(false);
    }
  };

  const handleToggleMenuAvailability = async (menu: MenuItem) => {
    const nextAvailable = !isMenuAvailable(menu);
    setTogglingMenuId(menu.id);
    try {
      await updateRecordExact(
        'menus',
        {
          id: menu.id,
          cloud_id: menu.cloud_id ?? null,
          local_id: menu.local_id ?? null,
        },
        userId,
        {
          is_available: nextAvailable,
          is_active: nextAvailable,
          aktif: nextAvailable,
          updated_at: new Date().toISOString(),
        },
        { aliasOverrides: { is_available: 'is_active', is_active: 'aktif' } }
      );
      await onRefresh();
      onNotify(
        'success',
        nextAvailable
          ? `Menu "${menu.nama}" diaktifkan dan tersedia untuk dijual.`
          : `Menu "${menu.nama}" dinonaktifkan (tidak dijual).`
      );
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal mengubah status aktif menu.'));
    } finally {
      setTogglingMenuId(null);
    }
  };

  // Category CRUD Handlers
  const openCategoryModal = () => {
    setEditingKategori(null);
    setKategoriNama('');
    setKategoriUrutan('');
    setCategoryModalOpen(true);
  };

  const handleSaveCategory = async (e: FormEvent) => {
    e.preventDefault();
    const nama = kategoriNama.trim();
    const urutan =
      kategoriUrutan.trim() !== ''
        ? Math.max(0, Math.round(Number(kategoriUrutan) || 0))
        : kategoriList.length + 1;
    if (!nama) {
      onNotify('error', 'Nama kategori tidak boleh kosong.');
      return;
    }

    setSavingKategori(true);
    try {
      const nowIso = new Date().toISOString();
      if (editingKategori) {
        const oldName = editingKategori.nama;
        const katLocalId = editingKategori.local_id ?? generateLocalId();
        await adaptiveMutate(
          'update',
          'kategori',
          {
            cloud_id: editingKategori.cloud_id ?? editingKategori.id,
            local_id: katLocalId,
            nama,
            urutan,
            updated_at: nowIso,
          },
          { eq: { id: editingKategori.id, user_id: userId } }
        );

        if (oldName && oldName !== nama) {
          const affected = menus.filter(
            (m) =>
              m.kategori_id === editingKategori.id ||
              (m.kategori || '').trim() === oldName.trim()
          );
          for (const m of affected) {
            await adaptiveMutate(
              'update',
              'menus',
              {
                kategori: nama,
                kategori_id: editingKategori.id,
                kategori_local_id: katLocalId,
                updated_at: nowIso,
              },
              { eq: { id: m.id, user_id: userId } }
            );
          }
        }
      } else {
        const catCloudId = generateCloudId();
        await adaptiveMutate('insert', 'kategori', {
          id: catCloudId,
          cloud_id: catCloudId,
          local_id: generateLocalId(),
          user_id: userId,
          nama,
          urutan,
          updated_at: nowIso,
        });
      }

      await onRefresh();
      onNotify(
        'success',
        editingKategori
          ? `Kategori "${nama}" berhasil diperbarui.`
          : `Kategori "${nama}" berhasil ditambahkan.`
      );
      setEditingKategori(null);
      setKategoriNama('');
      setKategoriUrutan(String(kategoriList.length + 2));
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menyimpan kategori menu.'));
    } finally {
      setSavingKategori(false);
    }
  };

  const handleConfirmDeleteCategory = async () => {
    if (!deleteKategoriTarget) return;
    setDeletingKategori(true);
    try {
      const nowIso = new Date().toISOString();
      const linkedMenus = menus.filter(
        (m) =>
          m.kategori_id === deleteKategoriTarget.id ||
          (deleteKategoriTarget.local_id &&
            m.kategori_local_id === deleteKategoriTarget.local_id)
      );
      for (const m of linkedMenus) {
        await adaptiveMutate(
          'update',
          'menus',
          { kategori_id: null, kategori_local_id: null, updated_at: nowIso },
          { eq: { id: m.id, user_id: userId } }
        );
      }

      await deleteRecord('kategori', deleteKategoriTarget, userId);

      await onRefresh();
      onNotify('success', `Kategori "${deleteKategoriTarget.nama}" berhasil dihapus.`);
      if (selectedCategory === deleteKategoriTarget.nama) {
        setSelectedCategory('ALL');
      }
      setDeleteKategoriTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menghapus kategori.'));
    } finally {
      setDeletingKategori(false);
    }
  };

  // Add-on CRUD Handlers
  const openAddonManager = () => {
    setEditingAddon(null);
    setAddonNama('');
    setAddonHarga('');
    setAddonRecipes([]);
    setAddonModalOpen(true);
  };

  const startEditAddon = (ao: AddOn) => {
    setEditingAddon(ao);
    setAddonNama(ao.nama || '');
    setAddonHarga(String(ao.harga_tambahan ?? ao.harga ?? 0));
    const related = resepAddOn.filter(
      (ra) => ra.add_on_id === ao.id || (ao.local_id && ra.add_on_local_id === ao.local_id)
    );
    setAddonRecipes(
      related
        .map((ra) => {
          const b = bahanBaku.find(
            (item) =>
              item.id === ra.bahan_id ||
              item.id === ra.bahan_baku_id ||
              (ra.bahan_local_id && item.local_id === ra.bahan_local_id) ||
              (ra.bahan_baku_local_id && item.local_id === ra.bahan_baku_local_id)
          );
          if (!b) return null;
          return {
            bahanId: b.id,
            jumlah: String(ra.jumlah_pakai ?? ra.jumlah ?? ra.takaran ?? 0),
          };
        })
        .filter((r): r is RecipeDraftRow => Boolean(r))
    );
  };

  const handleSaveAddon = async (e: FormEvent) => {
    e.preventDefault();
    const nama = addonNama.trim();
    const hargaTambahan = Math.max(0, Math.round(Number(addonHarga) || 0));
    if (!nama) {
      onNotify('error', 'Nama add-on tidak boleh kosong.');
      return;
    }

    setSavingAddon(true);
    try {
      const nowIso = new Date().toISOString();
      const aoCloudId = editingAddon?.cloud_id || editingAddon?.id || generateCloudId();
      let targetId = editingAddon?.id ?? aoCloudId;
      let localId = editingAddon?.local_id ?? generateLocalId();

      if (editingAddon) {
        const updatedAddon = await updateRecordExact('add_ons', editingAddon, userId, {
          cloud_id: aoCloudId,
          local_id: localId,
          nama,
          harga_tambahan: hargaTambahan,
          updated_at: nowIso,
        });
        targetId = String(updatedAddon.id || targetId);
        if (updatedAddon.local_id !== undefined && updatedAddon.local_id !== null) {
          localId = Number(updatedAddon.local_id);
        }
      } else {
        await adaptiveMutate('insert', 'add_ons', {
          id: targetId,
          cloud_id: aoCloudId,
          local_id: localId,
          user_id: userId,
          nama,
          harga_tambahan: hargaTambahan,
          updated_at: nowIso,
        });
      }

      const oldAoRecipes = resepAddOn.filter(
        (ra) => ra.add_on_id === targetId || (localId && ra.add_on_local_id === localId)
      );
      for (const oldR of oldAoRecipes) {
        await deleteRecord('resep_add_on', oldR, userId);
      }
      await deleteByForeignKeys('resep_add_on', userId, [
        { column: 'add_on_id', value: targetId },
        { column: 'add_on_local_id', value: localId },
      ]);

      for (const row of addonRecipes) {
        const qty = Number(row.jumlah);
        if (!row.bahanId || !Number.isFinite(qty) || qty <= 0) continue;
        const bahan = bahanBaku.find((b) => b.id === row.bahanId);
        if (!bahan) continue;

        const rCloudId = generateCloudId();
        await adaptiveMutate('insert', 'resep_add_on', {
          id: rCloudId,
          cloud_id: rCloudId,
          local_id: generateLocalId(),
          user_id: userId,
          add_on_id: targetId,
          add_on_local_id: localId,
          bahan_id: bahan.id,
          bahan_baku_id: bahan.id,
          bahan_local_id: bahan.local_id ?? null,
          jumlah_pakai: qty,
          updated_at: nowIso,
        });
      }

      await onRefresh();
      onNotify(
        'success',
        editingAddon ? `Add-on "${nama}" diperbarui.` : `Add-on "${nama}" ditambahkan.`
      );
      setEditingAddon(null);
      setAddonNama('');
      setAddonHarga('');
      setAddonRecipes([]);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menyimpan add-on.'));
    } finally {
      setSavingAddon(false);
    }
  };

  const handleConfirmDeleteAddon = async () => {
    if (!deleteAddonTarget) return;
    setDeletingAddon(true);
    try {
      await deleteByForeignKeys('resep_add_on', userId, [
        { column: 'add_on_id', value: deleteAddonTarget.id },
        { column: 'add_on_local_id', value: deleteAddonTarget.local_id },
      ]);
      await deleteByForeignKeys('menu_add_on_cross_ref', userId, [
        { column: 'add_on_id', value: deleteAddonTarget.id },
        { column: 'add_on_local_id', value: deleteAddonTarget.local_id },
      ]);
      await deleteRecord('add_ons', deleteAddonTarget, userId);

      await onRefresh();
      onNotify('success', `Add-on "${deleteAddonTarget.nama}" berhasil dihapus.`);
      setDeleteAddonTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menghapus add-on.'));
    } finally {
      setDeletingAddon(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await deleteByForeignKeys('resep_menu', userId, [
        { column: 'menu_id', value: deleteTarget.id },
        { column: 'menu_local_id', value: deleteTarget.local_id },
      ]);
      await deleteByForeignKeys('menu_add_on_cross_ref', userId, [
        { column: 'menu_id', value: deleteTarget.id },
        { column: 'menu_local_id', value: deleteTarget.local_id },
      ]);
      await deleteRecord('menus', deleteTarget, userId);

      await onRefresh();
      onNotify('success', `Menu "${deleteTarget.nama}" berhasil dihapus.`);
      setDeleteTarget(null);
    } catch (err: unknown) {
      onNotify('error', getErrorMessage(err, 'Gagal menghapus menu.'));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold text-[#0F172A] tracking-tight">
            Manajemen Menu &amp; Kategori
          </h1>
          <p className="text-xs sm:text-sm text-[#475569] mt-0.5">
            Kelola daftar menu, kategori, resep racikan, dan add-on dengan estimasi porsi siap jual otomatis dari stok bahan baku.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 self-start lg:self-auto shrink-0">
          <button
            type="button"
            onClick={() => (onManualRefresh ? onManualRefresh() : onRefresh())}
            disabled={syncing || loading}
            title="Refresh data"
            aria-label="Refresh data"
            className="w-8 h-8 inline-flex items-center justify-center bg-white hover:bg-[#E8F7FE] text-[#0077AD] border border-[#CBD9E6] rounded-lg transition-colors shrink-0 disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#00A2E8] ${syncing ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={openCategoryModal}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-[#E8F7FE] text-[#0077AD] border border-[#CBD9E6] text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <FolderKanban className="w-3.5 h-3.5 text-[#00A2E8]" />
            Kelola Kategori ({kategoriList.length})
          </button>

          <button
            type="button"
            onClick={openAddonManager}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-[#E8F7FE] text-[#0077AD] border border-[#CBD9E6] text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Sparkles className="w-3.5 h-3.5 text-[#00A2E8]" />
            Kelola Add-On ({addOns.length})
          </button>

          <button
            type="button"
            onClick={openAddModal}
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 bg-[#00A2E8] hover:bg-[#008AC7] text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            Tambah Menu Baru
          </button>
        </div>
      </div>

      {/* Info Banner: Restock terpusat di Stok & Bahan Baku */}
      <div className="bg-[#E8F7FE]/70 border border-[#CBEAF9] rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2.5 text-[#0F172A]">
          <Package className="w-4 h-4 text-[#0077AD] shrink-0" />
          <span>
            Status ketersediaan &amp; estimasi porsi siap jual dihitung otomatis dari resep bahan baku. Seluruh penambahan stok (restock) &amp; stock opname dilakukan terpusat di tab{' '}
            <span className="font-semibold text-[#0077AD]">Stok &amp; Bahan Baku</span>.
          </span>
        </div>
        {onNavigateToInventory && (
          <button
            type="button"
            onClick={onNavigateToInventory}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-[#F4F8FB] text-[#0077AD] border border-[#CBD9E6] font-semibold rounded-lg transition-colors whitespace-nowrap self-start sm:self-auto shrink-0"
          >
            <span>Buka Stok &amp; Bahan Baku</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Negative Stock Warning Card */}
      {negativeStockMenus.length > 0 && (
        <div
          role="alert"
          className="bg-red-50 border border-red-300 rounded-2xl p-4 sm:p-5 text-red-900 space-y-2"
        >
          <div className="flex items-center gap-2 text-sm font-bold text-red-800">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>Peringatan Selisih Stok Offline</span>
          </div>
          <ul className="space-y-1.5 text-sm text-red-800">
            {negativeStockMenus.map((menu) => (
              <li key={menu.id} className="leading-relaxed">
                Peringatan Selisih Offline: Stok <span className="font-semibold">{menu.nama}</span> minus (
                <span className="font-mono font-bold">{formatNumber(menu.stok_langsung)}</span>). Harap cek fisik barang atau lakukan penyesuaian di tab Stok &amp; Bahan Baku.
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Filters Bar */}
      <div className="bg-white border border-[#DCE7F0] rounded-2xl p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari nama menu atau kategori..."
            className="w-full pl-10 pr-9 py-2 text-sm bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Hapus pencarian menu"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-[#64748B] hover:text-[#0F172A]"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 overflow-x-auto pb-1 md:pb-0">
          <button
            type="button"
            onClick={() => setSelectedCategory('ALL')}
            className={`px-3.5 py-2 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 ${
              selectedCategory === 'ALL'
                ? 'bg-[#00A2E8] text-white'
                : 'bg-[#F4F8FB] text-[#475569] hover:text-[#0F172A] border border-[#E6EEF5]'
            }`}
          >
            Semua ({menus.length})
          </button>
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`px-3.5 py-2 text-xs font-semibold rounded-xl transition-colors whitespace-nowrap shrink-0 ${
                selectedCategory === cat
                  ? 'bg-[#00A2E8] text-white'
                  : 'bg-[#F4F8FB] text-[#475569] hover:text-[#0F172A] border border-[#E6EEF5]'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>
      </div>

      {/* Menu Table */}
      <div className="bg-white border border-[#DCE7F0] rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#E6EEF5] bg-[#F4F8FB]/70 text-xs font-semibold text-[#475569]">
                <th className="py-3.5 px-5 whitespace-nowrap">Nama Menu</th>
                <th className="py-3.5 px-4 whitespace-nowrap">Kategori</th>
                <th className="py-3.5 px-4 text-right whitespace-nowrap">Harga Jual</th>
                <th className="py-3.5 px-4 text-right whitespace-nowrap">HPP / Modal</th>
                <th className="py-3.5 px-4 text-right whitespace-nowrap">Margin</th>
                <th className="py-3.5 px-4 whitespace-nowrap">Status</th>
                <th className="py-3.5 px-4 whitespace-nowrap">Ketersediaan &amp; Stok</th>
                <th className="py-3.5 px-5 text-right whitespace-nowrap">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAF1F7] text-sm">
              {loading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={i} className="animate-pulse">
                    <td className="py-3.5 px-5"><div className="h-4 w-36 bg-[#E4EDF5] rounded" /></td>
                    <td className="py-3.5 px-4"><div className="h-4 w-24 bg-[#E4EDF5] rounded" /></td>
                    <td className="py-3.5 px-4"><div className="h-4 w-20 bg-[#E4EDF5] rounded ml-auto" /></td>
                    <td className="py-3.5 px-4"><div className="h-4 w-20 bg-[#E4EDF5] rounded ml-auto" /></td>
                    <td className="py-3.5 px-4"><div className="h-4 w-24 bg-[#E4EDF5] rounded ml-auto" /></td>
                    <td className="py-3.5 px-4"><div className="h-5 w-20 bg-[#E4EDF5] rounded" /></td>
                    <td className="py-3.5 px-4"><div className="h-4 w-28 bg-[#E4EDF5] rounded" /></td>
                    <td className="py-3.5 px-5"><div className="h-7 w-20 bg-[#E4EDF5] rounded ml-auto" /></td>
                  </tr>
                ))
              ) : filteredMenus.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-14 px-6 text-center">
                    <Coffee className="w-9 h-9 text-[#00A2E8]/60 mx-auto mb-2.5" />
                    <p className="text-sm font-semibold text-[#0F172A]">
                      {menus.length === 0 ? 'Belum ada menu terdaftar' : 'Menu tidak ditemukan'}
                    </p>
                    <p className="text-xs text-[#64748B] mt-1">
                      {menus.length === 0
                        ? 'Tambahkan menu pertama Anda agar kasir Android dapat mulai mencatat penjualan.'
                        : 'Coba ubah kata kunci pencarian atau pilih kategori lain.'}
                    </p>
                    {menus.length === 0 && (
                      <button
                        type="button"
                        onClick={openAddModal}
                        className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl transition-colors"
                      >
                        <Plus className="w-4 h-4" />
                        Tambah Menu Pertama
                      </button>
                    )}
                  </td>
                </tr>
              ) : (
                filteredMenus.map((menu) => {
                  const hargaJual = Number(menu.harga_jual ?? 0);
                  const availability = computeMenuAvailability(menu, resepMenu, bahanBaku);
                  const hpp =
                    availability.isRacikan && availability.hasRecipe
                      ? availability.totalHppFromRecipe
                      : Number(menu.hpp ?? 0);
                  const margin = hargaJual - hpp;
                  const marginPct = hargaJual > 0 ? (margin / hargaJual) * 100 : 0;
                  const recipeCount = availability.recipeCount;
                  const addonCount = menuAddOns.filter(
                    (ref) =>
                      ref.menu_id === menu.id ||
                      (Boolean(menu.cloud_id) && ref.menu_id === menu.cloud_id) ||
                      (menu.local_id !== null &&
                        menu.local_id !== undefined &&
                        ref.menu_local_id === menu.local_id)
                  ).length;

                  const retailThreshold = getMenuLowStockThreshold(menu);
                  const isEmpty = availability.hasStockLimit && availability.rawStock <= 0;
                  const isThin =
                    availability.hasStockLimit &&
                    availability.rawStock > 0 &&
                    (availability.isRacikan
                      ? availability.stokAktual <= 5
                      : availability.rawStock <= retailThreshold);
                  const menuActive = isMenuAvailable(menu);
                  const isToggling = togglingMenuId === menu.id;

                  return (
                    <tr
                      key={menu.id}
                      className={`transition-colors ${
                        menuActive
                          ? 'hover:bg-[#F4F8FB]'
                          : 'bg-[#F8FAFC]/85 text-[#64748B] hover:bg-[#F1F5F9]'
                      }`}
                    >
                      <td className="py-3.5 px-5 font-semibold whitespace-nowrap">
                        <span className={menuActive ? 'text-[#0F172A]' : 'text-[#64748B] line-through'}>
                          {menu.nama}
                        </span>
                        {!menuActive && (
                          <span className="ml-2 px-1.5 py-0.5 text-[11px] font-semibold bg-slate-100 text-slate-600 border border-slate-200 rounded">
                            Nonaktif
                          </span>
                        )}
                        {addonCount > 0 && (
                          <span className="ml-2 px-1.5 py-0.5 text-[11px] font-medium bg-[#E8F7FE] text-[#0077AD] border border-[#CBEAF9] rounded">
                            +{addonCount} add-on
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-[#475569] whitespace-nowrap">
                        {menu.kategori || '-'}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums font-semibold text-[#0F172A] whitespace-nowrap">
                        {formatRupiah(hargaJual)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums text-[#475569] whitespace-nowrap">
                        <span>{formatRupiah(hpp)}</span>
                        {availability.isRacikan && availability.hasRecipe && (
                          <span className="block text-[10px] text-[#0077AD]">otomatis resep</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        <span
                          className={`font-semibold ${
                            margin >= 0 ? 'text-emerald-700' : 'text-red-600'
                          }`}
                        >
                          {formatRupiah(margin)}
                        </span>
                        <span className="text-xs text-[#64748B] ml-1.5">
                          ({marginPct.toFixed(0)}%)
                        </span>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={menuActive}
                          aria-label={`Ubah status aktif menu ${menu.nama}`}
                          disabled={isToggling}
                          onClick={() => handleToggleMenuAvailability(menu)}
                          className="inline-flex items-center gap-2 group disabled:opacity-60"
                        >
                          <span
                            className={`relative inline-flex h-5 w-9 shrink-0 rounded-full border-2 border-transparent transition-colors ${
                              menuActive ? 'bg-[#00A2E8]' : 'bg-[#CBD5E1]'
                            }`}
                          >
                            <span
                              className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                                menuActive ? 'translate-x-4' : 'translate-x-0'
                              }`}
                            />
                          </span>
                          <span
                            className={`text-xs font-semibold ${
                              menuActive ? 'text-emerald-700' : 'text-slate-500'
                            }`}
                          >
                            {isToggling ? 'Menyimpan...' : menuActive ? 'Aktif' : 'Nonaktif'}
                          </span>
                        </button>
                      </td>
                      <td className="py-3.5 px-4 whitespace-nowrap text-xs">
                        {!availability.isRacikan ? (
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                                  isEmpty
                                    ? 'bg-red-50 border-red-200 text-red-700'
                                    : isThin
                                      ? 'bg-amber-50 border-amber-200 text-amber-800'
                                      : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                }`}
                              >
                                {isEmpty ? 'Habis' : isThin ? 'Stok Menipis' : 'Tersedia'}
                              </span>
                              <span className="text-[#0F172A] font-medium">
                                Produk Retail ·{' '}
                                <span className="font-mono font-semibold text-[#0077AD]">
                                  {formatNumber(availability.rawStock)} pcs
                                </span>
                              </span>
                            </div>
                            <span className="text-[11px] text-[#64748B] block">
                              Batas stok menipis: &le; {formatNumber(retailThreshold)} pcs
                            </span>
                          </div>
                        ) : availability.hasRecipe ? (
                          <div className="space-y-1">
                            <div className="flex items-center gap-2">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold ${
                                  isEmpty
                                    ? 'bg-red-50 border-red-200 text-red-700'
                                    : isThin
                                      ? 'bg-amber-50 border-amber-200 text-amber-800'
                                      : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                }`}
                              >
                                {isEmpty ? 'Habis' : isThin ? 'Stok Tipis' : 'Siap Jual'}
                              </span>
                              <span className="text-[#0F172A] font-medium">
                                Racikan ({recipeCount} bahan) ·{' '}
                                <span className="font-mono font-semibold text-[#0077AD]">
                                  {formatNumber(availability.stokAktual)} porsi
                                </span>
                              </span>
                            </div>
                            {availability.limitingBahan && (
                              <span className="text-[11px] text-[#64748B] block">
                                Pembatas: {availability.limitingBahan.nama} (
                                {formatNumber(availability.limitingBahan.stok)}{' '}
                                {availability.limitingBahan.satuan})
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="flex items-center gap-2">
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-semibold bg-amber-50 border-amber-200 text-amber-800">
                              Belum Ada Resep
                            </span>
                            <span className="text-[#64748B]">Racikan · Siap Jual</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openEditModal(menu)}
                            title="Edit menu"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#0077AD] bg-[#F4F8FB] hover:bg-[#E8F7FE] border border-[#CBD9E6] rounded-lg transition-colors"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(menu)}
                            title="Hapus menu"
                            aria-label={`Hapus ${menu.nama}`}
                            className="p-1.5 text-[#64748B] hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add / Edit Menu Modal */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-[#0F172A]/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="menu-modal-title"
        >
          <div className="w-full max-w-6xl bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden flex flex-col max-h-[94vh]">
            <div className="flex items-center justify-between px-5 sm:px-6 py-3 border-b border-[#E6EEF5] shrink-0">
              <h2 id="menu-modal-title" className="text-lg font-bold text-[#0F172A]">
                {form.id ? 'Edit Menu' : 'Tambah Menu Baru'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                disabled={saving}
                aria-label="Tutup form menu"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveMenu} className="flex-1 flex flex-col min-h-0">
              <div className="flex-1 overflow-y-auto p-4 sm:p-5">
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-start">
                  {/* Kolom Kiri: Info Dasar, Status, Harga & Margin */}
                  <div className="lg:col-span-5 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="menu-nama" className="block text-sm font-medium text-[#0F172A] mb-1">
                          Nama Menu
                        </label>
                        <input
                          id="menu-nama"
                          type="text"
                          required
                          value={form.nama}
                          onChange={(e) => setForm((f) => ({ ...f, nama: e.target.value }))}
                          placeholder="Contoh: Es Kopi Susu Gula Aren"
                          className="w-full px-3.5 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                        />
                      </div>

                      <div>
                        <label htmlFor="menu-kategori" className="block text-sm font-medium text-[#0F172A] mb-1">
                          Kategori
                        </label>
                        <SearchDropdown
                          id="menu-kategori"
                          value={form.kategori}
                          onChange={(val) => setForm((f) => ({ ...f, kategori: val }))}
                          options={categoryDropdownOptions}
                          allowCustom
                          clearable
                          required
                          placeholder="Pilih atau ketik kategori..."
                        />
                      </div>
                    </div>

                    {/* Toggle Status Aktif & Produk Retail sejajar horizontal */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="flex items-center justify-between gap-2.5 p-2.5 sm:p-3 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5]">
                        <div className="min-w-0">
                          <span className="text-xs sm:text-sm font-semibold text-[#0F172A] block">
                            Menu Aktif / Dijual
                          </span>
                          <span className="text-[11px] text-[#64748B] block leading-snug mt-0.5">
                            {form.is_available
                              ? 'Tampil di kasir & Menu Online.'
                              : 'Disembunyikan & tidak dijual.'}
                          </span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={form.is_available}
                          aria-label="Status Menu Aktif / Dijual"
                          onClick={() =>
                            setForm((f) => ({ ...f, is_available: !f.is_available }))
                          }
                          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00A2E8] ${
                            form.is_available ? 'bg-[#00A2E8]' : 'bg-[#CBD5E1]'
                          }`}
                        >
                          <span
                            className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                              form.is_available ? 'translate-x-5' : 'translate-x-0'
                            }`}
                          />
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-2.5 p-2.5 sm:p-3 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5]">
                        <div className="min-w-0">
                          <span className="text-xs sm:text-sm font-semibold text-[#0F172A] block">
                            Produk Retail
                          </span>
                          <span className="text-[11px] text-[#64748B] block leading-snug mt-0.5">
                            {form.is_produk_jadi
                              ? 'HPP & stok diisi manual/unit.'
                              : 'HPP & stok otomatis dari resep.'}
                          </span>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={form.is_produk_jadi}
                          onClick={handleToggleProdukJadi}
                          className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00A2E8] ${
                            form.is_produk_jadi ? 'bg-[#00A2E8]' : 'bg-[#CBD5E1]'
                          }`}
                        >
                          <span
                            className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                              form.is_produk_jadi ? 'translate-x-5' : 'translate-x-0'
                            }`}
                          />
                        </button>
                      </div>
                    </div>

                    {/* Harga Jual & HPP */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label htmlFor="menu-harga" className="block text-sm font-medium text-[#0F172A] mb-1">
                          Harga Jual (Rp)
                        </label>
                        <input
                          id="menu-harga"
                          type="number"
                          min="0"
                          step="100"
                          required
                          value={form.harga_jual}
                          onChange={(e) => setForm((f) => ({ ...f, harga_jual: e.target.value }))}
                          placeholder="22000"
                          className="w-full px-3.5 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                        />
                      </div>

                      {form.is_produk_jadi ? (
                        <div>
                          <label htmlFor="menu-hpp" className="block text-sm font-medium text-[#0F172A] mb-1">
                            Modal / HPP (Rp)
                          </label>
                          <input
                            id="menu-hpp"
                            type="number"
                            min="0"
                            step="100"
                            required
                            value={form.hpp}
                            onChange={(e) => setForm((f) => ({ ...f, hpp: e.target.value }))}
                            placeholder="9500"
                            className="w-full px-3.5 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                          />
                        </div>
                      ) : (
                        <div>
                          <span className="block text-sm font-medium text-[#0F172A] mb-1">
                            Modal / HPP Otomatis (Rp)
                          </span>
                          <div className="w-full px-3.5 py-2 bg-[#E8F7FE]/70 border border-[#CBEAF9] rounded-xl flex items-center justify-between gap-2">
                            <span className="text-sm font-mono tabular-nums font-bold text-[#0077AD]">
                              {formatRupiah(draftRecipeMetrics.totalHpp)}
                            </span>
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#0077AD]">
                              <Calculator className="w-3.5 h-3.5" />
                              Dari resep
                            </span>
                          </div>
                        </div>
                      )}
                    </div>

                    {form.is_produk_jadi ? (
                      <div className="space-y-1.5">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label
                              htmlFor="menu-stok"
                              className="block text-sm font-medium text-[#0F172A] mb-1"
                            >
                              Stok Langsung (Pcs)
                            </label>
                            <input
                              id="menu-stok"
                              type="number"
                              step="any"
                              required
                              value={form.stok_langsung}
                              onChange={(e) =>
                                setForm((f) => ({ ...f, stok_langsung: e.target.value }))
                              }
                              placeholder="0"
                              className="w-full px-3.5 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                            />
                          </div>

                          <div>
                            <label
                              htmlFor="menu-stok-minimum"
                              className="block text-sm font-medium text-[#0F172A] mb-1"
                            >
                              Batas Trigger Stok Menipis (Pcs)
                            </label>
                            <input
                              id="menu-stok-minimum"
                              type="number"
                              min="0"
                              step="any"
                              value={form.stok_minimum}
                              onChange={(e) =>
                                setForm((f) => ({ ...f, stok_minimum: e.target.value }))
                              }
                              placeholder="5"
                              className="w-full px-3.5 py-2 bg-[#F4F8FB] border border-[#CBD9E6] rounded-xl text-sm font-mono tabular-nums text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                            />
                          </div>
                        </div>
                        <p className="text-[11px] text-[#64748B]">
                          Status &ldquo;Stok Menipis&rdquo; aktif saat stok &le; batas trigger. Restock &amp; opname di tab{' '}
                          <span className="font-semibold text-[#0077AD]">Stok &amp; Bahan Baku</span>.
                        </p>
                      </div>
                    ) : (
                      <div
                        className={`px-3.5 py-2.5 rounded-xl border text-xs space-y-1 ${
                          !draftRecipeMetrics.hasValidIngredients
                            ? 'bg-amber-50 border-amber-200 text-amber-900'
                            : draftRecipeMetrics.estimatedPortions === 0
                            ? 'bg-red-50 border-red-200 text-red-900'
                            : 'bg-[#E8F7FE]/60 border-[#CBEAF9] text-[#0F172A]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <span className="font-medium">Estimasi Stok Tersedia (Dari Bahan)</span>
                          <span
                            className={`font-mono tabular-nums font-bold ${
                              !draftRecipeMetrics.hasValidIngredients
                                ? 'text-amber-700'
                                : draftRecipeMetrics.estimatedPortions === 0
                                ? 'text-red-600'
                                : 'text-[#0077AD]'
                            }`}
                          >
                            {formatNumber(draftRecipeMetrics.estimatedPortions)} porsi
                          </span>
                        </div>
                        <p className="text-[11px] opacity-85 leading-relaxed">
                          {!draftRecipeMetrics.hasValidIngredients
                            ? 'Tambahkan bahan baku pada resep di samping untuk menghitung HPP dan ketersediaan porsi.'
                            : draftRecipeMetrics.estimatedPortions === 0 && draftRecipeMetrics.limitingBahan
                            ? `Stok ${draftRecipeMetrics.limitingBahan.nama} habis/kurang (tersisa ${formatNumber(
                                draftRecipeMetrics.limitingBahan.stok
                              )} ${draftRecipeMetrics.limitingBahan.satuan}).`
                            : draftRecipeMetrics.limitingBahan
                            ? `Otomatis dari bahan pembatas: ${draftRecipeMetrics.limitingBahan.nama} (sisa ${formatNumber(
                                draftRecipeMetrics.limitingBahan.stok
                              )} ${draftRecipeMetrics.limitingBahan.satuan}).`
                            : 'Dihitung otomatis dari ketersediaan stok bahan baku.'}
                        </p>
                      </div>
                    )}

                    {/* Live Profit Margin Preview */}
                    <div className="flex items-center justify-between px-3.5 py-2.5 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] text-sm">
                      <span className="text-[#475569] font-medium">Estimasi Margin Keuntungan</span>
                      <span
                        className={`font-mono tabular-nums font-bold ${
                          liveMargin >= 0 ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {formatRupiah(liveMargin)} ({liveMarginPct.toFixed(1)}%)
                      </span>
                    </div>
                  </div>

                  {/* Kolom Kanan: Komposisi Resep & Add-On */}
                  <div className="lg:col-span-7 space-y-3">
                    {!form.is_produk_jadi && (
                      <div className="p-3.5 rounded-xl bg-[#F4F8FB] border border-[#E6EEF5] space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[#0F172A]">
                            <Layers className="w-4 h-4 text-[#00A2E8]" />
                            <span>Komposisi Resep Bahan Baku ({recipeRows.length})</span>
                          </div>
                        </div>

                        {recipeRows.length === 0 ? (
                          <div className="rounded-lg bg-white border border-dashed border-[#CBD9E6] px-3 py-2.5 text-xs text-[#64748B]">
                            {bahanBaku.length === 0
                              ? 'Belum ada data bahan baku. Tambahkan bahan baku terlebih dahulu di tab Stok Bahan Baku.'
                              : 'Tambahkan minimal 1 bahan baku agar HPP dan ketersediaan porsi terhitung otomatis.'}
                          </div>
                        ) : (
                          <div className="space-y-2">
                            {recipeRows.map((row, idx) => {
                              const selectedB = bahanBaku.find((b) => b.id === row.bahanId);
                              const qty = Number(row.jumlah);
                              const validQty = Number.isFinite(qty) && qty > 0;
                              const unitCost = Number(
                                selectedB?.harga_modal_satuan ??
                                  selectedB?.harga_beli_per_satuan ??
                                  0
                              );
                              const rowCost = validQty ? qty * unitCost : 0;
                              const stokBahan = Number(selectedB?.stok ?? 0);
                              const rowPortions =
                                selectedB && validQty && stokBahan > 0
                                  ? Math.floor(stokBahan / qty)
                                  : 0;

                              return (
                                <div
                                  key={idx}
                                  className="px-3 py-2 rounded-lg bg-white border border-[#DCE7F0] space-y-1"
                                >
                                  <div className="flex items-center gap-2.5">
                                    <div className="flex-1 min-w-0">
                                      <SearchDropdown
                                        size="sm"
                                        searchable
                                        value={row.bahanId}
                                        onChange={(nextBahanId) =>
                                          setRecipeRows((prev) =>
                                            prev.map((r, i) =>
                                              i === idx ? { ...r, bahanId: nextBahanId } : r
                                            )
                                          )
                                        }
                                        options={bahanDropdownOptions}
                                        placeholder="Pilih bahan baku..."
                                        searchPlaceholder="Cari bahan baku..."
                                      />
                                    </div>
                                    <input
                                      type="number"
                                      min="0.01"
                                      step="any"
                                      required
                                      value={row.jumlah}
                                      onChange={(e) =>
                                        setRecipeRows((prev) =>
                                          prev.map((r, i) =>
                                            i === idx ? { ...r, jumlah: e.target.value } : r
                                          )
                                        )
                                      }
                                      placeholder="Takaran"
                                      className="w-24 sm:w-28 shrink-0 px-2.5 py-1.5 bg-[#F4F8FB] border border-[#CBD9E6] rounded-lg text-xs font-mono text-[#0F172A] focus:outline-none focus:bg-white focus:border-[#00A2E8]"
                                    />
                                    <span className="text-xs text-[#64748B] w-12 shrink-0 truncate">
                                      {selectedB
                                        ? normalizeBahanSatuan(selectedB.satuan ?? selectedB.unit, 'gram')
                                        : ''}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setRecipeRows((prev) => prev.filter((_, i) => i !== idx))
                                      }
                                      aria-label="Hapus baris resep"
                                      className="p-1.5 text-[#64748B] hover:text-red-600 rounded-md hover:bg-red-50 transition-colors shrink-0"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                  {selectedB && (
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B] px-0.5">
                                      <span>
                                        Modal takaran:{' '}
                                        <span className="font-mono font-semibold text-[#0F172A]">
                                          {formatRupiah(Math.round(rowCost))}
                                        </span>
                                      </span>
                                      <span
                                        className={
                                          rowPortions === 0
                                            ? 'text-red-600 font-semibold'
                                            : 'text-[#0077AD] font-medium'
                                        }
                                      >
                                        Sisa {formatNumber(stokBahan)}{' '}
                                        {normalizeBahanSatuan(selectedB.satuan ?? selectedB.unit, 'gram')}{' '}
                                        (cukup {formatNumber(rowPortions)} porsi)
                                      </span>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {bahanBaku.length > 0 && (
                          <button
                            type="button"
                            onClick={handleAddRecipeRow}
                            className="w-full py-2 px-3 rounded-lg border border-dashed border-[#93C5FD] bg-white hover:bg-[#E8F7FE] text-xs font-semibold text-[#0077AD] inline-flex items-center justify-center gap-1.5 transition-colors"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            Tambah Bahan
                          </button>
                        )}
                      </div>
                    )}

                    {/* Add-On / Topping Selection */}
                    <div className="p-3.5 rounded-xl bg-[#F4F8FB]/70 border border-[#E6EEF5] space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <Sparkles className="w-4 h-4 text-[#00A2E8]" />
                          <span className="text-xs sm:text-sm font-semibold text-[#0F172A]">
                            Add-On / Topping ({selectedAddonIds.length} dipilih)
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setQuickAddonOpen((v) => !v)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-[#0077AD] hover:underline"
                        >
                          <Plus className="w-3.5 h-3.5" />
                          {quickAddonOpen ? 'Tutup Form' : 'Buat Add-On Baru'}
                        </button>
                      </div>

                      {quickAddonOpen && (
                        <div className="p-2.5 rounded-xl bg-[#E8F7FE]/60 border border-[#CBEAF9] space-y-2">
                          <span className="text-xs font-semibold text-[#0077AD] block">
                            Tambah Add-On Baru Langsung
                          </span>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            <input
                              type="text"
                              value={quickAddonNama}
                              onChange={(e) => setQuickAddonNama(e.target.value)}
                              placeholder="Nama add-on (misal: Oat Milk)"
                              className="sm:col-span-2 px-3 py-1.5 bg-white border border-[#CBD9E6] rounded-lg text-xs text-[#0F172A]"
                            />
                            <input
                              type="number"
                              min="0"
                              step="100"
                              value={quickAddonHarga}
                              onChange={(e) => setQuickAddonHarga(e.target.value)}
                              placeholder="Harga (Rp)"
                              className="px-3 py-1.5 bg-white border border-[#CBD9E6] rounded-lg text-xs font-mono text-[#0F172A]"
                            />
                          </div>
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={handleQuickCreateAddon}
                              disabled={savingQuickAddon}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-lg disabled:opacity-60"
                            >
                              {savingQuickAddon && <Loader2 className="w-3 h-3 animate-spin" />}
                              Simpan &amp; Pasang ke Menu
                            </button>
                          </div>
                        </div>
                      )}

                      {addOns.length === 0 ? (
                        <p className="text-xs text-[#64748B] bg-white border border-[#E6EEF5] rounded-xl p-3">
                          Belum ada add-on tersedia. Klik &ldquo;Buat Add-On Baru&rdquo; di atas untuk menambahkan topping atau varian.
                        </p>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2">
                          {addOns.map((ao) => {
                            const checked = selectedAddonIds.includes(ao.id);
                            const harga = Number(ao.harga_tambahan ?? ao.harga ?? 0);
                            return (
                              <label
                                key={ao.id}
                                className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs cursor-pointer transition-colors ${
                                  checked
                                    ? 'bg-[#E8F7FE] border-[#00A2E8] text-[#0F172A]'
                                    : 'bg-white border-[#E6EEF5] text-[#475569] hover:bg-[#F4F8FB]'
                                }`}
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => handleToggleMenuAddon(ao.id)}
                                    className="rounded border-[#CBD9E6] text-[#00A2E8] focus:ring-[#00A2E8]"
                                  />
                                  <span className="font-medium text-[#0F172A] truncate">{ao.nama}</span>
                                </span>
                                <span className="font-mono text-[11px] font-semibold text-[#0077AD] shrink-0">
                                  +{formatRupiah(harga)}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div className="px-5 sm:px-6 py-3 bg-[#F4F8FB] border-t border-[#E6EEF5] flex items-center justify-end gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  disabled={saving}
                  className="px-4 py-2 text-sm font-medium text-[#0F172A] bg-white border border-[#CBD9E6] rounded-xl hover:bg-[#F4F8FB] transition-colors"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-5 py-2 text-sm font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-xl transition-colors disabled:opacity-60"
                >
                  {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                  {form.id ? 'Simpan Perubahan' : 'Simpan Menu'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Kelola Kategori Menu Modal */}
      {categoryModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="category-modal-title"
        >
          <div className="w-full max-w-lg bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E6EEF5]">
              <div>
                <h2 id="category-modal-title" className="text-lg font-bold text-[#0F172A]">
                  Kelola Kategori Menu
                </h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Tambah, ubah urutan, atau hapus kategori kasir dengan <code className="font-mono">local_id</code> otomatis.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCategoryModalOpen(false)}
                aria-label="Tutup kelola kategori"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5">
              <form onSubmit={handleSaveCategory} className="p-4 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] space-y-3">
                <span className="text-xs font-bold text-[#0F172A] block">
                  {editingKategori ? `Edit Kategori: ${editingKategori.nama}` : 'Tambah Kategori Baru'}
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <input
                    type="text"
                    required
                    value={kategoriNama}
                    onChange={(e) => setKategoriNama(e.target.value)}
                    placeholder="Nama kategori..."
                    className="sm:col-span-2 px-3 py-2 bg-white border border-[#CBD9E6] rounded-lg text-sm text-[#0F172A]"
                  />
                  <input
                    type="number"
                    min="0"
                    value={kategoriUrutan}
                    onChange={(e) => setKategoriUrutan(e.target.value)}
                    placeholder={String(kategoriList.length + 1)}
                    aria-label="Urutan kategori"
                    className="px-3 py-2 bg-white border border-[#CBD9E6] rounded-lg text-sm font-mono text-[#0F172A]"
                  />
                </div>
                <div className="flex items-center justify-end gap-2">
                  {editingKategori && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingKategori(null);
                        setKategoriNama('');
                        setKategoriUrutan('');
                      }}
                      className="px-3 py-1.5 text-xs font-medium text-[#475569] bg-white border border-[#CBD9E6] rounded-lg"
                    >
                      Batal Edit
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={savingKategori}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-lg disabled:opacity-60"
                  >
                    {savingKategori && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {editingKategori ? 'Perbarui Kategori' : 'Tambah Kategori'}
                  </button>
                </div>
              </form>

              <div className="divide-y divide-[#EAF1F7] border border-[#E6EEF5] rounded-xl overflow-hidden">
                {kategoriList.length === 0 ? (
                  <p className="p-6 text-center text-xs text-[#64748B]">
                    Belum ada data di tabel kategori. Tambahkan kategori pertama di atas.
                  </p>
                ) : (
                  kategoriList.map((kat) => (
                    <div
                      key={kat.id}
                      className="px-4 py-3 flex items-center justify-between gap-3 bg-white hover:bg-[#F4F8FB]"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="px-2 py-0.5 text-[11px] font-mono font-bold bg-[#F4F8FB] border border-[#DCE7F0] rounded text-[#0077AD]">
                          #{kat.urutan ?? '-'}
                        </span>
                        <span className="text-sm font-semibold text-[#0F172A] truncate">
                          {kat.nama}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingKategori(kat);
                            setKategoriNama(kat.nama);
                            setKategoriUrutan(String(kat.urutan ?? 1));
                          }}
                          className="p-1.5 text-[#0077AD] hover:bg-[#E8F7FE] rounded-lg"
                          aria-label={`Edit kategori ${kat.nama}`}
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteKategoriTarget(kat)}
                          className="p-1.5 text-[#64748B] hover:text-red-600 hover:bg-red-50 rounded-lg"
                          aria-label={`Hapus kategori ${kat.nama}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Kelola Add-On Modal */}
      {addonModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0F172A]/45 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="addon-modal-title"
        >
          <div className="w-full max-w-lg bg-white border border-[#DCE7F0] rounded-2xl shadow-xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#E6EEF5]">
              <div>
                <h2 id="addon-modal-title" className="text-lg font-bold text-[#0F172A]">
                  Kelola Add-On / Topping
                </h2>
                <p className="text-xs text-[#64748B] mt-0.5">
                  Tersinkron ke kasir Android beserta komposisi bahan bakunya (<code className="font-mono">resep_add_on</code>).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddonModalOpen(false)}
                aria-label="Tutup kelola add-on"
                className="p-1.5 rounded-lg text-[#64748B] hover:text-[#0F172A] hover:bg-[#F4F8FB]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5">
              <form onSubmit={handleSaveAddon} className="p-4 rounded-xl bg-[#F4F8FB] border border-[#DCE7F0] space-y-3">
                <span className="text-xs font-bold text-[#0F172A] block">
                  {editingAddon ? `Edit Add-On: ${editingAddon.nama}` : 'Tambah Add-On Baru'}
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <input
                    type="text"
                    required
                    value={addonNama}
                    onChange={(e) => setAddonNama(e.target.value)}
                    placeholder="Contoh: Extra Espresso Shot"
                    className="sm:col-span-2 px-3 py-2 bg-white border border-[#CBD9E6] rounded-lg text-sm text-[#0F172A]"
                  />
                  <input
                    type="number"
                    min="0"
                    step="100"
                    required
                    value={addonHarga}
                    onChange={(e) => setAddonHarga(e.target.value)}
                    placeholder="Harga (Rp)"
                    className="px-3 py-2 bg-white border border-[#CBD9E6] rounded-lg text-sm font-mono text-[#0F172A]"
                  />
                </div>

                {bahanBaku.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#475569]">Resep Bahan Add-On</span>
                      <button
                        type="button"
                        onClick={() =>
                          setAddonRecipes((prev) => [
                            ...prev,
                            { bahanId: '', jumlah: '' },
                          ])
                        }
                        className="text-[#0077AD] font-semibold hover:underline"
                      >
                        + Tambah Bahan
                      </button>
                    </div>
                    {addonRecipes.map((row, idx) => (
                      <div key={idx} className="flex items-center gap-2">
                        <div className="flex-1 min-w-0">
                          <SearchDropdown
                            size="sm"
                            searchable
                            value={row.bahanId}
                            onChange={(nextBahanId) =>
                              setAddonRecipes((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, bahanId: nextBahanId } : r))
                              )
                            }
                            options={bahanDropdownOptions}
                            placeholder="Pilih bahan baku..."
                            searchPlaceholder="Cari bahan baku..."
                          />
                        </div>
                        <input
                          type="number"
                          min="0.01"
                          step="any"
                          value={row.jumlah}
                          onChange={(e) =>
                            setAddonRecipes((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, jumlah: e.target.value } : r))
                            )
                          }
                          placeholder="Takaran"
                          className="w-20 px-2.5 py-1.5 bg-white border border-[#CBD9E6] rounded-lg text-xs font-mono"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setAddonRecipes((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="p-1 text-[#64748B] hover:text-red-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2">
                  {editingAddon && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAddon(null);
                        setAddonNama('');
                        setAddonHarga('');
                        setAddonRecipes([]);
                      }}
                      className="px-3 py-1.5 text-xs font-medium text-[#475569] bg-white border border-[#CBD9E6] rounded-lg"
                    >
                      Batal Edit
                    </button>
                  )}
                  <button
                    type="submit"
                    disabled={savingAddon}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold text-white bg-[#00A2E8] hover:bg-[#008AC7] rounded-lg disabled:opacity-60"
                  >
                    {savingAddon && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {editingAddon ? 'Perbarui Add-On' : 'Simpan Add-On'}
                  </button>
                </div>
              </form>

              <div className="divide-y divide-[#EAF1F7] border border-[#E6EEF5] rounded-xl overflow-hidden">
                {addOns.length === 0 ? (
                  <p className="p-6 text-center text-xs text-[#64748B]">
                    Belum ada add-on atau topping terdaftar.
                  </p>
                ) : (
                  addOns.map((ao) => (
                    <div
                      key={ao.id}
                      className="px-4 py-3 flex items-center justify-between gap-3 bg-white hover:bg-[#F4F8FB]"
                    >
                      <div className="min-w-0">
                        <span className="text-sm font-semibold text-[#0F172A] block truncate">
                          {ao.nama}
                        </span>
                        <span className="text-xs font-mono text-[#0077AD]">
                          +{formatRupiah(ao.harga_tambahan ?? ao.harga ?? 0)}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => startEditAddon(ao)}
                          className="p-1.5 text-[#0077AD] hover:bg-[#E8F7FE] rounded-lg"
                          aria-label={`Edit add-on ${ao.nama}`}
                        >
                          <Edit3 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteAddonTarget(ao)}
                          className="p-1.5 text-[#64748B] hover:text-red-600 hover:bg-red-50 rounded-lg"
                          aria-label={`Hapus add-on ${ao.nama}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Delete Menu Confirmation Modal */}
      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Hapus Menu?"
        description={`Menu "${deleteTarget?.nama ?? ''}" akan dihapus permanen dari daftar menu dan kasir Android.`}
        confirmLabel="Ya, Hapus Menu"
        loading={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />

      {/* Delete Category Confirmation Modal */}
      <ConfirmModal
        open={Boolean(deleteKategoriTarget)}
        title="Hapus Kategori Menu?"
        description={`Kategori "${deleteKategoriTarget?.nama ?? ''}" akan dihapus dari daftar kategori.`}
        confirmLabel="Ya, Hapus Kategori"
        loading={deletingKategori}
        onConfirm={handleConfirmDeleteCategory}
        onCancel={() => setDeleteKategoriTarget(null)}
      />

      {/* Delete Add-on Confirmation Modal */}
      <ConfirmModal
        open={Boolean(deleteAddonTarget)}
        title="Hapus Add-On?"
        description={`Add-on "${deleteAddonTarget?.nama ?? ''}" akan dihapus dari daftar topping kasir.`}
        confirmLabel="Ya, Hapus Add-On"
        loading={deletingAddon}
        onConfirm={handleConfirmDeleteAddon}
        onCancel={() => setDeleteAddonTarget(null)}
      />
    </div>
  );
}

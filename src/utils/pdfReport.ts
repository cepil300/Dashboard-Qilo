import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  getExpensePaymentMethod,
  type PengeluaranKas,
  type Transaksi,
} from '../lib/supabase';
import {
  computeTransaksiFinancials,
  formatDateTime,
  formatNumber,
  formatRupiah,
  formatSignedRupiah,
  getSortableTimeMs,
  normalizePaymentMethodCategory,
  normalizeTimestamp,
  resolveOrderNumber,
} from './format';

export interface PdfReportProductRow {
  nama: string;
  kategori?: string;
  qty: number;
  omzet: number;
  profit: number;
}

export interface GenerateFinancialPdfParams {
  storeName?: string;
  storeAddress?: string;
  storePhone?: string;
  periodLabel: string;
  periodFileSlug: string;
  monthlyYear: number;
  monthlyMonth: number;
  transaksi: Transaksi[];
  pengeluaranKas: PengeluaranKas[];
  allTransaksi?: Transaksi[];
  allPengeluaranKas?: PengeluaranKas[];
  productRows: PdfReportProductRow[];
}

const BULAN_INDO_UPPER = [
  'JANUARI',
  'FEBRUARI',
  'MARET',
  'APRIL',
  'MEI',
  'JUNI',
  'JULI',
  'AGUSTUS',
  'SEPTEMBER',
  'OKTOBER',
  'NOVEMBER',
  'DESEMBER',
] as const;

function getAutoTableFinalY(doc: jsPDF, fallbackY: number): number {
  const withTable = doc as jsPDF & { lastAutoTable?: { finalY?: number } };
  return typeof withTable.lastAutoTable?.finalY === 'number'
    ? withTable.lastAutoTable.finalY
    : fallbackY;
}

function sanitizeFilePart(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned || fallback;
}

function formatShortTime(ts: number | string | null | undefined): string {
  const ms = getSortableTimeMs(ts);
  if (!ms) return '-';
  return new Intl.DateTimeFormat('id-ID', {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ms));
}

function formatPaymentLabel(rawMethod: string | null | undefined): string {
  const cat = normalizePaymentMethodCategory(rawMethod);
  if (cat === 'Tunai') return 'Cash';
  if (cat === 'QRIS') return 'QRIS';
  if (cat === 'Transfer') return 'Transfer';
  const raw = (rawMethod ?? '').trim();
  return raw || 'Lainnya';
}

export function generateFinancialPdfReport(params: GenerateFinancialPdfParams): string {
  const storeTitle = params.storeName?.trim() || 'Qilo POS';
  const storeAddress = params.storeAddress?.trim() || '';
  const storePhone = params.storePhone?.trim() || '';
  const printedAtMs = Date.now();
  const printedAtText = formatDateTime(printedAtMs);

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 14;
  const contentWidth = pageWidth - marginX * 2;
  const bottomSafeMargin = 18;

  const ensureSpace = (currentY: number, neededHeight: number): number => {
    if (currentY + neededHeight > pageHeight - bottomSafeMargin) {
      doc.addPage();
      return 16;
    }
    return currentY;
  };

  const drawSectionHeading = (title: string, yPos: number): number => {
    const startY = ensureSpace(yPos, 24);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text(title, marginX, startY);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.3);
    doc.line(marginX, startY + 1.8, marginX + contentWidth, startY + 1.8);
    return startY + 4.5;
  };

  // --- Compute all metrics from period transactions & expenses ---
  const paidTransaksi = params.transaksi
    .filter((t) => !t.is_void)
    .sort((a, b) => normalizeTimestamp(a.tanggal) - normalizeTimestamp(b.tanggal));
  const voidCount = params.transaksi.filter((t) => Boolean(t.is_void)).length;

  let subtotal = 0;
  let diskon = 0;
  let pajak = 0;
  let service = 0;
  let pembulatan = 0;
  let omzet = 0;
  let hpp = 0;
  let labaKotor = 0;

  let cashTxCount = 0;
  let cashIn = 0;
  let qrisTxCount = 0;
  let qrisIn = 0;
  let transferTxCount = 0;
  let transferIn = 0;
  let otherTxCount = 0;
  let otherIn = 0;

  for (const trx of paidTransaksi) {
    const fin = computeTransaksiFinancials(trx);
    subtotal += fin.subtotal;
    diskon += fin.diskon;
    pajak += fin.pajak;
    service += fin.service;
    pembulatan += fin.pembulatanRupiah;
    omzet += fin.totalBayar;
    hpp += fin.totalHpp;
    labaKotor += fin.labaKotor;

    const methodCat = normalizePaymentMethodCategory(trx.metode_bayar);
    if (methodCat === 'Tunai') {
      cashTxCount += 1;
      cashIn += fin.totalBayar;
    } else if (methodCat === 'QRIS') {
      qrisTxCount += 1;
      qrisIn += fin.totalBayar;
    } else if (methodCat === 'Transfer') {
      transferTxCount += 1;
      transferIn += fin.totalBayar;
    } else {
      otherTxCount += 1;
      otherIn += fin.totalBayar;
    }
  }

  const netProductSales = subtotal - diskon;
  const grossMarginBase = netProductSales > 0 ? netProductSales : omzet;
  const grossMarginPct = grossMarginBase > 0 ? (labaKotor / grossMarginBase) * 100 : 0;

  const sortedExpenses = [...params.pengeluaranKas].sort(
    (a, b) =>
      getSortableTimeMs(a.waktu ?? a.tanggal ?? a.created_at) -
      getSortableTimeMs(b.waktu ?? b.tanggal ?? b.created_at)
  );

  let totalPengeluaranCash = 0;
  let totalPengeluaranQris = 0;
  for (const exp of sortedExpenses) {
    const amt = Number(exp.jumlah ?? exp.nominal ?? 0);
    if (getExpensePaymentMethod(exp) === 'QRIS') {
      totalPengeluaranQris += amt;
    } else {
      totalPengeluaranCash += amt;
    }
  }
  const totalPengeluaran = totalPengeluaranCash + totalPengeluaranQris;
  const labaBersih = labaKotor - totalPengeluaran;
  const netMarginPct = omzet > 0 ? (labaBersih / omzet) * 100 : 0;

  const saldoAkhirTunai = cashIn - totalPengeluaranCash;
  const saldoAkhirQris = qrisIn - totalPengeluaranQris;

  // --- HEADER LAPORAN ---
  let y = 15;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(15, 23, 42);
  doc.text(storeTitle.toUpperCase(), marginX, y);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text('LAPORAN KEUANGAN & PENJUALAN', pageWidth - marginX, y, { align: 'right' });

  let leftY = y + 4.8;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(71, 85, 105);

  if (storeAddress) {
    const addrLines = doc.splitTextToSize(storeAddress, 98) as string[];
    doc.text(addrLines, marginX, leftY);
    leftY += addrLines.length * 3.8;
  }
  if (storePhone) {
    doc.text(`Telp / Kontak: ${storePhone}`, marginX, leftY);
    leftY += 3.8;
  }
  if (!storeAddress && !storePhone) {
    doc.text('Sistem Kasir & Backoffice Qilo POS', marginX, leftY);
    leftY += 3.8;
  }

  let rightY = y + 4.8;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(71, 85, 105);
  doc.text(`Periode: ${params.periodLabel}`, pageWidth - marginX, rightY, { align: 'right' });
  rightY += 3.8;
  doc.text(`Dicetak: ${printedAtText}`, pageWidth - marginX, rightY, {
    align: 'right',
  });
  rightY += 3.8;

  y = Math.max(leftY, rightY) + 1.5;
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.6);
  doc.line(marginX, y, marginX + contentWidth, y);
  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.2);
  doc.line(marginX, y + 1, marginX + contentWidth, y + 1);
  y += 6.5;

  // --- 1. RINGKASAN KEUANGAN UTAMA ---
  y = drawSectionHeading('1. RINGKASAN KEUANGAN UTAMA', y);

  const summaryRows: Array<[string, string, boolean?]> = [
    [
      'Total Transaksi (Struk Lunas)',
      `${formatNumber(paidTransaksi.length)} transaksi${voidCount > 0 ? ` (${formatNumber(voidCount)} void)` : ''}`,
    ],
    ['Penjualan Kotor / Subtotal (Sebelum Diskon)', formatRupiah(subtotal)],
    ['Total Diskon Diberikan', diskon > 0 ? `-${formatRupiah(diskon)}` : formatRupiah(0)],
  ];
  if (pajak + service > 0) {
    summaryRows.push(['Pajak & Service Charge', `+${formatRupiah(pajak + service)}`]);
  }
  if (pembulatan !== 0) {
    summaryRows.push(['Selisih Pembulatan Tunai', formatSignedRupiah(pembulatan)]);
  }
  summaryRows.push(
    ['Omzet Bersih (Setelah Diskon)', formatRupiah(omzet), true],
    ['Total HPP (Modal Bahan Baku)', hpp > 0 ? `-${formatRupiah(hpp)}` : formatRupiah(0)],
    [
      `Laba Kotor (Margin ${grossMarginPct.toFixed(1)}%)`,
      formatRupiah(labaKotor),
      true,
    ],
    [
      'Total Pengeluaran Kas',
      totalPengeluaran > 0 ? `-${formatRupiah(totalPengeluaran)}` : formatRupiah(0),
    ],
    [
      '   • Pengeluaran Cash (Tunai)',
      totalPengeluaranCash > 0 ? `-${formatRupiah(totalPengeluaranCash)}` : formatRupiah(0),
    ],
    [
      '   • Pengeluaran QRIS',
      totalPengeluaranQris > 0 ? `-${formatRupiah(totalPengeluaranQris)}` : formatRupiah(0),
    ],
    [
      `LABA BERSIH (Margin ${netMarginPct.toFixed(1)}%)`,
      formatRupiah(labaBersih),
      true,
    ]
  );

  autoTable(doc, {
    startY: y,
    margin: { left: marginX, right: marginX, top: 14, bottom: bottomSafeMargin },
    theme: 'grid',
    showHead: 'firstPage',
    rowPageBreak: 'avoid',
    head: [['Komponen Laporan Keuangan', 'Nilai']],
    body: summaryRows.map(([label, val]) => [label, val]),
    styles: {
      font: 'helvetica',
      fontSize: 8.5,
      cellPadding: { top: 2.2, right: 3, bottom: 2.2, left: 3 },
      textColor: [30, 41, 59],
      lineColor: [203, 213, 225],
      lineWidth: 0.2,
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8.5,
    },
    columnStyles: {
      0: { cellWidth: contentWidth * 0.65 },
      1: { cellWidth: contentWidth * 0.35, halign: 'right' },
    },
    didParseCell: (data) => {
      if (data.section === 'body') {
        const meta = summaryRows[data.row.index];
        if (meta?.[2]) {
          data.cell.styles.fontStyle = 'bold';
          data.cell.styles.fillColor =
            data.row.index === summaryRows.length - 1 ? [241, 245, 249] : [248, 250, 252];
          data.cell.styles.textColor = [15, 23, 42];
        }
      }
    },
  });

  y = getAutoTableFinalY(doc, y) + 7;

  // --- 2. RINCIAN METODE PEMBAYARAN & REKONSILIASI SALDO ---
  y = drawSectionHeading('2. RINCIAN METODE PEMBAYARAN & REKONSILIASI SALDO', y);

  const paymentMethodRows: Array<[string, string, string, string]> = [
    [
      'Tunai / Cash',
      `${formatNumber(cashTxCount)} trx`,
      formatRupiah(cashIn),
      `${(omzet > 0 ? (cashIn / omzet) * 100 : 0).toFixed(1)}%`,
    ],
    [
      'QRIS',
      `${formatNumber(qrisTxCount)} trx`,
      formatRupiah(qrisIn),
      `${(omzet > 0 ? (qrisIn / omzet) * 100 : 0).toFixed(1)}%`,
    ],
    [
      'Transfer',
      `${formatNumber(transferTxCount)} trx`,
      formatRupiah(transferIn),
      `${(omzet > 0 ? (transferIn / omzet) * 100 : 0).toFixed(1)}%`,
    ],
  ];
  if (otherTxCount > 0) {
    paymentMethodRows.push([
      'Campuran / Lainnya',
      `${formatNumber(otherTxCount)} trx`,
      formatRupiah(otherIn),
      `${(omzet > 0 ? (otherIn / omzet) * 100 : 0).toFixed(1)}%`,
    ]);
  }

  autoTable(doc, {
    startY: y,
    margin: { left: marginX, right: marginX, top: 14, bottom: bottomSafeMargin },
    theme: 'grid',
    showHead: 'everyPage',
    rowPageBreak: 'avoid',
    head: [['Metode Pembayaran', 'Jumlah Transaksi', 'Total Pemasukan', 'Porsi']],
    body: paymentMethodRows,
    foot: [['Total Pemasukan', `${formatNumber(paidTransaksi.length)} trx`, formatRupiah(omzet), '100.0%']],
    styles: {
      font: 'helvetica',
      fontSize: 8.2,
      cellPadding: { top: 2, right: 2.8, bottom: 2, left: 2.8 },
      textColor: [30, 41, 59],
      lineColor: [203, 213, 225],
      lineWidth: 0.2,
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    footStyles: {
      fillColor: [241, 245, 249],
      textColor: [15, 23, 42],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: contentWidth * 0.36 },
      1: { cellWidth: contentWidth * 0.2, halign: 'right' },
      2: { cellWidth: contentWidth * 0.28, halign: 'right' },
      3: { cellWidth: contentWidth * 0.16, halign: 'right' },
    },
  });

  y = getAutoTableFinalY(doc, y) + 4;

  const reconciliationRows: Array<[string, string, string, string]> = [
    [
      'Saldo Akhir Laci Kas Tunai (Cash)',
      formatRupiah(cashIn),
      totalPengeluaranCash > 0 ? `-${formatRupiah(totalPengeluaranCash)}` : formatRupiah(0),
      formatRupiah(saldoAkhirTunai),
    ],
    [
      'Saldo Akhir QRIS',
      formatRupiah(qrisIn),
      totalPengeluaranQris > 0 ? `-${formatRupiah(totalPengeluaranQris)}` : formatRupiah(0),
      formatRupiah(saldoAkhirQris),
    ],
  ];
  if (transferIn + otherIn > 0) {
    reconciliationRows.push([
      'Transfer / Campuran',
      formatRupiah(transferIn + otherIn),
      formatRupiah(0),
      formatRupiah(transferIn + otherIn),
    ]);
  }

  autoTable(doc, {
    startY: y,
    margin: { left: marginX, right: marginX, top: 14, bottom: bottomSafeMargin },
    theme: 'grid',
    showHead: 'everyPage',
    rowPageBreak: 'avoid',
    head: [['Rekonsiliasi Saldo Sumber Dana', 'Pemasukan', 'Pengeluaran', 'Saldo Akhir']],
    body: reconciliationRows,
    styles: {
      font: 'helvetica',
      fontSize: 8.2,
      cellPadding: { top: 2, right: 2.8, bottom: 2, left: 2.8 },
      textColor: [30, 41, 59],
      lineColor: [203, 213, 225],
      lineWidth: 0.2,
    },
    headStyles: {
      fillColor: [51, 65, 85],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
    },
    columnStyles: {
      0: { cellWidth: contentWidth * 0.4, fontStyle: 'bold' },
      1: { cellWidth: contentWidth * 0.2, halign: 'right' },
      2: { cellWidth: contentWidth * 0.2, halign: 'right' },
      3: { cellWidth: contentWidth * 0.2, halign: 'right', fontStyle: 'bold' },
    },
  });

  y = getAutoTableFinalY(doc, y) + 7;

  // --- 3. RINCIAN DAFTAR TRANSAKSI ---
  y = drawSectionHeading(`3. RINCIAN DAFTAR TRANSAKSI (${formatNumber(paidTransaksi.length)} Lunas)`, y);

  if (paidTransaksi.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Tidak ada transaksi lunas pada periode ini.', marginX, y + 3);
    y += 9;
  } else {
    const trxBody = paidTransaksi.map((trx) => {
      const fin = computeTransaksiFinancials(trx);
      return [
        resolveOrderNumber(trx),
        formatShortTime(trx.tanggal),
        (trx.nama_kasir || '-').trim() || '-',
        formatPaymentLabel(trx.metode_bayar),
        formatRupiah(fin.subtotal),
        fin.diskon > 0 ? `-${formatRupiah(fin.diskon)}` : '-',
        fin.pembulatanRupiah !== 0 ? formatSignedRupiah(fin.pembulatanRupiah) : '-',
        formatRupiah(fin.totalBayar),
        formatRupiah(fin.labaKotor),
      ];
    });

    autoTable(doc, {
      startY: y,
      margin: { left: marginX, right: marginX, top: 14, bottom: bottomSafeMargin },
      theme: 'striped',
      showHead: 'everyPage',
      rowPageBreak: 'avoid',
      head: [['No. Order', 'Waktu', 'Kasir', 'Metode', 'Subtotal', 'Diskon', 'Pembulatan', 'Total Bayar', 'Profit']],
      body: trxBody,
      foot: [
        [
          `Total (${formatNumber(paidTransaksi.length)})`,
          '',
          '',
          '',
          formatRupiah(subtotal),
          diskon > 0 ? `-${formatRupiah(diskon)}` : formatRupiah(0),
          pembulatan !== 0 ? formatSignedRupiah(pembulatan) : formatRupiah(0),
          formatRupiah(omzet),
          formatRupiah(labaKotor),
        ],
      ],
      styles: {
        font: 'helvetica',
        fontSize: 7.1,
        cellPadding: { top: 1.7, right: 1.6, bottom: 1.7, left: 1.6 },
        textColor: [30, 41, 59],
        lineColor: [226, 232, 240],
        lineWidth: 0.15,
        overflow: 'linebreak',
      },
      headStyles: {
        fillColor: [30, 41, 59],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 7.2,
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252],
      },
      footStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
        fontSize: 7.2,
      },
      columnStyles: {
        0: { cellWidth: 20 },
        1: { cellWidth: 23 },
        2: { cellWidth: 20 },
        3: { cellWidth: 14 },
        4: { cellWidth: 21, halign: 'right' },
        5: { cellWidth: 19, halign: 'right' },
        6: { cellWidth: 20, halign: 'right' },
        7: { cellWidth: 23, halign: 'right', fontStyle: 'bold' },
        8: { cellWidth: 22, halign: 'right' },
      },
    });

    y = getAutoTableFinalY(doc, y) + 7;
  }

  // --- 4. RINCIAN PENGELUARAN KAS (JIKA ADA) ---
  let nextSectionNumber = 4;
  if (sortedExpenses.length > 0) {
    y = drawSectionHeading(
      `${nextSectionNumber}. RINCIAN PENGELUARAN KAS (${formatNumber(sortedExpenses.length)} Catatan)`,
      y
    );
    nextSectionNumber += 1;

    const expenseBody = sortedExpenses.map((exp) => {
      const cat = (exp.kategori_pengeluaran ?? exp.kategori_kas ?? exp.kategori ?? '').trim();
      const ket = (exp.keterangan || '-').trim();
      const labelKet = cat ? `[${cat.toUpperCase()}] ${ket}` : ket;
      const sumberDana = getExpensePaymentMethod(exp);
      const amt = Number(exp.jumlah ?? exp.nominal ?? 0);
      return [
        formatShortTime(exp.waktu ?? exp.tanggal ?? exp.created_at),
        labelKet,
        sumberDana,
        `-${formatRupiah(amt)}`,
      ];
    });

    autoTable(doc, {
      startY: y,
      margin: { left: marginX, right: marginX, top: 14, bottom: bottomSafeMargin },
      theme: 'striped',
      showHead: 'everyPage',
      rowPageBreak: 'avoid',
      head: [['Waktu', 'Keterangan Pengeluaran', 'Sumber Dana', 'Nominal']],
      body: expenseBody,
      foot: [
        [
          `Total (${formatNumber(sortedExpenses.length)})`,
          `Cash: ${formatRupiah(totalPengeluaranCash)} · QRIS: ${formatRupiah(totalPengeluaranQris)}`,
          '',
          `-${formatRupiah(totalPengeluaran)}`,
        ],
      ],
      styles: {
        font: 'helvetica',
        fontSize: 7.8,
        cellPadding: { top: 1.9, right: 2.5, bottom: 1.9, left: 2.5 },
        textColor: [30, 41, 59],
        lineColor: [226, 232, 240],
        lineWidth: 0.15,
        overflow: 'linebreak',
      },
      headStyles: {
        fillColor: [30, 41, 59],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252],
      },
      footStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
      },
      columnStyles: {
        0: { cellWidth: 28 },
        1: { cellWidth: contentWidth - 28 - 26 - 34 },
        2: { cellWidth: 26, halign: 'center' },
        3: { cellWidth: 34, halign: 'right' },
      },
    });

    y = getAutoTableFinalY(doc, y) + 7;
  }

  // --- 5. RINGKASAN PRODUK TERLARIS ---
  const sortedProducts = [...params.productRows].sort(
    (a, b) => b.qty - a.qty || b.omzet - a.omzet
  );

  y = drawSectionHeading(
    `${nextSectionNumber}. RINGKASAN PRODUK TERLARIS (${formatNumber(sortedProducts.length)} Menu)`,
    y
  );

  if (sortedProducts.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Belum ada item terjual pada periode ini.', marginX, y + 3);
  } else {
    const totalQtySold = sortedProducts.reduce((acc, r) => acc + r.qty, 0);
    const totalProdOmzet = sortedProducts.reduce((acc, r) => acc + r.omzet, 0);
    const totalProdProfit = sortedProducts.reduce((acc, r) => acc + r.profit, 0);

    const productBody = sortedProducts.map((item, idx) => [
      String(idx + 1),
      item.kategori ? `${item.nama} (${item.kategori})` : item.nama,
      `${formatNumber(item.qty)} pcs`,
      formatRupiah(item.omzet),
      formatRupiah(item.profit),
    ]);

    autoTable(doc, {
      startY: y,
      margin: { left: marginX, right: marginX, top: 14, bottom: bottomSafeMargin },
      theme: 'striped',
      showHead: 'everyPage',
      rowPageBreak: 'avoid',
      head: [['No.', 'Nama Menu', 'Qty Terjual', 'Total Omzet', 'Kontribusi Profit']],
      body: productBody,
      foot: [
        [
          '',
          `Total (${formatNumber(sortedProducts.length)} menu)`,
          `${formatNumber(totalQtySold)} pcs`,
          formatRupiah(totalProdOmzet),
          formatRupiah(totalProdProfit),
        ],
      ],
      styles: {
        font: 'helvetica',
        fontSize: 7.8,
        cellPadding: { top: 1.9, right: 2.5, bottom: 1.9, left: 2.5 },
        textColor: [30, 41, 59],
        lineColor: [226, 232, 240],
        lineWidth: 0.15,
        overflow: 'linebreak',
      },
      headStyles: {
        fillColor: [30, 41, 59],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252],
      },
      footStyles: {
        fillColor: [241, 245, 249],
        textColor: [15, 23, 42],
        fontStyle: 'bold',
      },
      columnStyles: {
        0: { cellWidth: 11, halign: 'center' },
        1: { cellWidth: contentWidth - 11 - 26 - 35 - 35 },
        2: { cellWidth: 26, halign: 'right' },
        3: { cellWidth: 35, halign: 'right' },
        4: { cellWidth: 35, halign: 'right' },
      },
    });
  }

  // --- HALAMAN BARU: REKAP BULANAN & TOTAL AKHIR BERSIH ---
  doc.addPage();

  const targetYear = params.monthlyYear;
  const targetMonth = params.monthlyMonth;
  const monthLabelUpper = BULAN_INDO_UPPER[targetMonth] ?? 'BULAN';
  const daysInMonth = new Date(targetYear, targetMonth + 1, 0).getDate();

  interface DailyRecapBucket {
    tunai: number;
    qris: number;
    cashOut: number;
    qrisOut: number;
    notes: string[];
  }

  const dailyBuckets: DailyRecapBucket[] = Array.from({ length: daysInMonth }, () => ({
    tunai: 0,
    qris: 0,
    cashOut: 0,
    qrisOut: 0,
    notes: [],
  }));

  const sourceTransaksi = params.allTransaksi ?? params.transaksi;
  for (const trx of sourceTransaksi) {
    if (trx.is_void) continue;
    const ms = normalizeTimestamp(trx.tanggal);
    if (!ms) continue;
    const d = new Date(ms);
    if (d.getFullYear() !== targetYear || d.getMonth() !== targetMonth) continue;
    const dayIdx = d.getDate() - 1;
    const bucket = dailyBuckets[dayIdx];
    if (!bucket) continue;

    const fin = computeTransaksiFinancials(trx);
    const methodCat = normalizePaymentMethodCategory(trx.metode_bayar);
    if (methodCat === 'Tunai') {
      bucket.tunai += fin.totalBayar;
    } else {
      bucket.qris += fin.totalBayar;
    }
  }

  const sourceExpenses = params.allPengeluaranKas ?? params.pengeluaranKas;
  const sortedMonthlyExpenses = [...sourceExpenses].sort(
    (a, b) =>
      getSortableTimeMs(a.waktu ?? a.tanggal ?? a.created_at) -
      getSortableTimeMs(b.waktu ?? b.tanggal ?? b.created_at)
  );
  for (const exp of sortedMonthlyExpenses) {
    const ms = getSortableTimeMs(exp.waktu ?? exp.tanggal ?? exp.created_at);
    if (!ms) continue;
    const d = new Date(ms);
    if (d.getFullYear() !== targetYear || d.getMonth() !== targetMonth) continue;
    const dayIdx = d.getDate() - 1;
    const bucket = dailyBuckets[dayIdx];
    if (!bucket) continue;

    const amt = Number(exp.jumlah ?? exp.nominal ?? 0);
    if (getExpensePaymentMethod(exp) === 'QRIS') {
      bucket.qrisOut += amt;
    } else {
      bucket.cashOut += amt;
    }
    const ket = (exp.keterangan ?? '').trim();
    if (ket) {
      bucket.notes.push(ket);
    }
  }

  let monthSumTunai = 0;
  let monthSumQris = 0;
  let monthSumCashOut = 0;
  let monthSumQrisOut = 0;
  let monthSumTotal = 0;

  const monthlyBody = dailyBuckets.map((bucket, idx) => {
    const dailyTotal = bucket.tunai + bucket.qris - (bucket.cashOut + bucket.qrisOut);
    monthSumTunai += bucket.tunai;
    monthSumQris += bucket.qris;
    monthSumCashOut += bucket.cashOut;
    monthSumQrisOut += bucket.qrisOut;
    monthSumTotal += dailyTotal;

    return [
      String(idx + 1),
      formatRupiah(bucket.tunai),
      formatRupiah(bucket.qris),
      formatRupiah(bucket.cashOut),
      formatRupiah(bucket.qrisOut),
      formatRupiah(dailyTotal),
      bucket.notes.join(', '),
    ];
  });

  let monthlyY = 16;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 23, 42);
  doc.text(`REKAP BULANAN ${monthLabelUpper} ${targetYear}`, marginX, monthlyY);
  doc.setDrawColor(15, 23, 42);
  doc.setLineWidth(0.45);
  doc.line(marginX, monthlyY + 2, marginX + contentWidth, monthlyY + 2);
  monthlyY += 5.5;

  autoTable(doc, {
    startY: monthlyY,
    margin: { left: marginX, right: marginX, top: 14, bottom: bottomSafeMargin },
    theme: 'grid',
    showHead: 'everyPage',
    showFoot: 'lastPage',
    rowPageBreak: 'avoid',
    head: [['TGL', 'TUNAI', 'QRIS', 'CASH OUT', 'QRIS OUT', 'TOTAL', 'CATATAN']],
    body: monthlyBody,
    foot: [
      [
        'TOTAL',
        formatRupiah(monthSumTunai),
        formatRupiah(monthSumQris),
        formatRupiah(monthSumCashOut),
        formatRupiah(monthSumQrisOut),
        formatRupiah(monthSumTotal),
        '',
      ],
    ],
    styles: {
      font: 'helvetica',
      fontSize: 7.2,
      cellPadding: { top: 1.35, right: 1.8, bottom: 1.35, left: 1.8 },
      textColor: [30, 41, 59],
      lineColor: [203, 213, 225],
      lineWidth: 0.15,
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 7.3,
      halign: 'center',
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    footStyles: {
      fillColor: [226, 232, 240],
      textColor: [15, 23, 42],
      fontStyle: 'bold',
      fontSize: 7.3,
    },
    columnStyles: {
      0: { cellWidth: 10, halign: 'center' },
      1: { cellWidth: 24, halign: 'right' },
      2: { cellWidth: 24, halign: 'right' },
      3: { cellWidth: 24, halign: 'right' },
      4: { cellWidth: 24, halign: 'right' },
      5: { cellWidth: 26, halign: 'right', fontStyle: 'bold' },
      6: { cellWidth: 50, halign: 'left' },
    },
    didParseCell: (data) => {
      if (data.section === 'foot') {
        if (data.column.index === 0) {
          data.cell.styles.halign = 'center';
        } else if (data.column.index >= 1 && data.column.index <= 5) {
          data.cell.styles.halign = 'right';
        }
      }
    },
  });

  // --- TOTAL AKHIR BERSIH ---
  let finalY = getAutoTableFinalY(doc, monthlyY) + 7;
  finalY = ensureSpace(finalY, 34);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text('TOTAL AKHIR BERSIH', marginX, finalY);
  finalY += 2.8;

  const akhirCash = monthSumTunai - monthSumCashOut;
  const akhirQris = monthSumQris - monthSumQrisOut;
  const akhirTotal = akhirCash + akhirQris;

  autoTable(doc, {
    startY: finalY,
    margin: { left: marginX, right: marginX, top: 14, bottom: bottomSafeMargin },
    theme: 'grid',
    rowPageBreak: 'avoid',
    head: [['CASH', 'QRIS', 'TOTAL']],
    body: [[formatRupiah(akhirCash), formatRupiah(akhirQris), formatRupiah(akhirTotal)]],
    styles: {
      font: 'helvetica',
      fontSize: 9.5,
      cellPadding: { top: 3, right: 4, bottom: 3, left: 4 },
      textColor: [15, 23, 42],
      lineColor: [148, 163, 184],
      lineWidth: 0.25,
      fontStyle: 'bold',
      halign: 'center',
    },
    headStyles: {
      fillColor: [30, 41, 59],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8.5,
      halign: 'center',
    },
    bodyStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles: {
      0: { cellWidth: 60, halign: 'center' },
      1: { cellWidth: 60, halign: 'center' },
      2: { cellWidth: 62, halign: 'center', fillColor: [241, 245, 249] },
    },
  });

  const ketY = getAutoTableFinalY(doc, finalY) + 4.8;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  doc.setTextColor(71, 85, 105);
  doc.text(
    'Ket: CASH = Tunai - Cash Out | QRIS = QRIS - QRIS Out | TOTAL = Cash + QRIS',
    marginX,
    ketY
  );

  // --- PAGE NUMBERING FOOTER ON EVERY PAGE ---
  const totalPages = doc.getNumberOfPages();
  for (let pageNum = 1; pageNum <= totalPages; pageNum += 1) {
    doc.setPage(pageNum);
    const footerLineY = pageHeight - 12.5;
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.line(marginX, footerLineY, marginX + contentWidth, footerLineY);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`${storeTitle} · Laporan Keuangan & Penjualan`, marginX, footerLineY + 4.2);

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(71, 85, 105);
    doc.text(
      `Dicetak dari ${printedAtText} | Halaman ${pageNum} dari ${totalPages}`,
      pageWidth - marginX,
      footerLineY + 4.2,
      {
        align: 'right',
      }
    );
  }

  const storePart = sanitizeFilePart(storeTitle, 'Qilo');
  const periodPart = sanitizeFilePart(params.periodFileSlug, 'Periode');
  const filename = `Laporan_${storePart}_${periodPart}.pdf`;
  doc.save(filename);
  return filename;
}

/**
 * Kontrak tipe TypeScript murni untuk Marked VHP Report (99 laporan berpanah merah
 * lintas 14 modul e1-VHP Pro, periode kustom, tanpa kolom 2025 Last Year).
 */

export type MarkedRid =
  | "R008" | "R010" | "R011" | "R012"
  | "R019" | "R022" | "R025" | "R026" | "R028"
  | "R035" | "R036" | "R037" | "R038" | "R040"
  | "R046" | "R047" | "R048"
  | "R052" | "R053" | "R055" | "R058" | "R059"
  | "R064"
  | "R072" | "R073" | "R074" | "R075"
  | "R076" | "R079" | "R089" | "R090" | "R091"
  | "R098" | "R099"
  | "R104" | "R110" | "R111" | "R112" | "R113"
  | "R120" | "R124"
  | "R125" | "R126" | "R127" | "R129" | "R130"
  | "R133" | "R135" | "R136" | "R137" | "R138" | "R139" | "R140" | "R141"
  | "R143" | "R144" | "R145" | "R146" | "R147" | "R148" | "R149"
  | "R150" | "R151" | "R154" | "R155" | "R156"
  | "R158" | "R164" | "R165" | "R167" | "R168"
  | "R169" | "R175" | "R176"
  | "R177"
  | "R181"
  | "R183" | "R184" | "R185" | "R186" | "R187" | "R188" | "R189"
  | "R190" | "R191" | "R192" | "R193" | "R194" | "R195" | "R196" | "R197"
  | "R198" | "R199" | "R200" | "R201" | "R202" | "R203" | "R204" | "R205";

export interface VhpHotelInfo {
  htlName?: string;
  htlCity?: string;
  htlAdr?: string;
  htlTel?: string;
  licNr?: string;
  "htl-name"?: string;
  "htl-city"?: string;
  "htl-adr"?: string;
  "htl-tel"?: string;
  "lic-nr"?: string;
}

export interface VhpHtparamEntry {
  fdate?: string | null;
  fchar?: string | null;
  finteger?: number | null;
  fdecimal?: number | null;
  flogical?: boolean | null;
  bezeich?: string | null;
}

export interface VhpGlDepartment {
  nr: number;
  bezeich: string;
  fodept?: number | null;
}

export interface VhpGlFsType {
  nr: number;
  bezeich: string;
  kurzbez?: string;
}

export interface VhpGlAccount {
  fiscalYear?: number;
  fiscal_year?: number;
  fibukonto: string;
  accountName?: string;
  account_name?: string;
  bezeich?: string;
  fsType?: number;
  fs_type?: number;
  "fs-type"?: number;
  deptNo?: number;
  dept_no?: number;
  deptnr?: number;
  deptName?: string;
  dept_name?: string;
  /** Saldo penutupan Desember tahun sebelumnya (dari VHP gl-acct.last-yr[11]) sebagai saldo awal Januari. */
  openingBalance?: number;
  opening_balance?: number;
  /** Saldo tutup buku bulanan Jan..Des (indeks 0..11) dari VHP gl-acct.actual. */
  actualMonths?: number[];
  actual_months?: number[];
  actual?: number[];
}

export interface VhpGlMovement {
  entryDate?: string;
  entry_date?: string;
  periodMonth?: string;
  period_month?: string;
  jtype: number;
  fibukonto: string;
  debit: number;
  credit: number;
}

export interface VhpGlVoucher {
  jnr: number;
  entryDate?: string;
  entry_date?: string;
  datum?: string;
  jtype?: number;
  refno?: string;
  description?: string;
  bezeich?: string;
  debit: number;
  credit: number;
}

export interface VhpPnlRow {
  fibukonto: string;
  accountName?: string;
  account_name?: string;
  deptNo?: number;
  dept_no?: number;
  deptName?: string;
  dept_name?: string;
  fsType?: 7 | 8 | 9 | 10;
  fs_type?: 7 | 8 | 9 | 10;
  /** Nilai normal-positif: Revenue (fs=7) positif kredit, Cost/Exp/NonOp (fs=8..10) positif debit. */
  amount: number;
  periodMonth?: string;
  period_month?: string;
  entryDate?: string;
  entry_date?: string;
  sourceKind?: "closed_gl" | "gl_journal" | "stock_out" | "store_transfer";
  source_kind?: "closed_gl" | "gl_journal" | "stock_out" | "store_transfer";
  jtype?: number;
}

export interface VhpPnlMonthStatus {
  periodMonth?: string;
  period_month?: string;
  status: "closed_gl" | "gl_with_inv" | "live_provisional";
  hasCloseMonth?: boolean;
  has_close_month?: boolean;
  hasOutToGl?: boolean;
  has_out_to_gl?: boolean;
  hasJvInv?: boolean;
  has_jv_inv?: boolean;
  hasRcvToGl?: boolean;
  has_rcv_to_gl?: boolean;
  hasPayroll?: boolean;
  has_payroll?: boolean;
  accountingCloseDate?: string | null;
  accounting_close_date?: string | null;
  inventoryGlDate?: string | null;
  inventory_gl_date?: string | null;
  rcvGlDate?: string | null;
  rcv_gl_date?: string | null;
  dataThrough?: string | null;
  data_through?: string | null;
}

export interface VhpOutOfOrderRow {
  zinr?: string;
  roomNo?: string;
  gespstart?: string;
  fromDate?: string;
  gespende?: string;
  toDate?: string;
  gespgrund?: string;
  reason?: string;
  betriebsnr?: number;
}

export interface VhpResplanRow {
  zikatnr?: number;
  datum: string;
  anzzim: number | number[];
  betriebsnr?: number;
}

export interface VhpDailyArchive {
  reportDate?: string;
  report_date?: string;
  /** Peta nomor laporan NiteHist ("11", "20", "24", "25", "52", "53", "54", "56", "58", "70", "74", "85", dst.) -> baris teks asli VHP. */
  nitehistReports?: Record<string, string[]>;
  nitehist_reports?: Record<string, string[]>;
  outOfOrder?: VhpOutOfOrderRow[];
  out_of_order?: VhpOutOfOrderRow[];
  resplanRows?: VhpResplanRow[];
  resplan_rows?: VhpResplanRow[];
}

export interface VhpFoOutletRow {
  deptNo?: number | string;
  dept_no?: number | string;
  name: string;
  /** Omzet bruto periode pilihan (Rp). */
  currentGross?: number;
  current_gross?: number;
  mtdGross?: number;
  mtd_gross?: number;
  /** Omzet bruto periode pembanding (Rp). */
  comparisonGross?: number;
  comparison_gross?: number;
  /** Omzet bersih periode pilihan (opsional). */
  currentNet?: number;
  current_net?: number;
}

export interface VhpPosDeptRow {
  deptNo?: number;
  dept_no?: number;
  department: string;
  rows: number;
  qty: number;
  sales: number;
  settlements?: number;
  net?: number;
}

export interface VhpPosDailyRow {
  txDate?: string;
  tx_date?: string;
  date?: string;
  rows: number;
  qty: number;
  sales: number;
}

export interface VhpPosCompRow {
  txDate?: string;
  tx_date?: string;
  department: string;
  billNo?: string | number;
  bill_no?: string | number;
  description: string;
  qty: number;
  amount: number;
  guestName?: string;
  guest_name?: string;
}

export interface VhpPosSummary {
  totalRows?: number;
  total_rows?: number;
  totalQty?: number;
  total_qty?: number;
  salesAmount?: number;
  sales_amount?: number;
  cancellationRows?: number;
  cancellation_rows?: number;
}

export interface VhpBanquetGroupRow {
  groupName: string;
  qty: number;
  amount: number;
}

export interface VhpReceivingSupplierRow {
  supplierName?: string;
  supplier_name?: string;
  rows: number;
  totalValue?: number;
  total_value?: number;
}

export interface VhpReceivingGroupRow {
  mainGroup?: string;
  main_group?: string;
  rows: number;
  totalValue?: number;
  total_value?: number;
}

export interface VhpReceivingItemRow {
  receiveDate?: string;
  receive_date?: string;
  storeNo?: string | number;
  store_no?: string | number;
  artNo?: string | number;
  art_no?: string | number;
  description: string;
  qty?: number | null;
  unitPrice?: number | null;
  unit_price?: number | null;
  qtyIsPhysical?: boolean;
  qty_is_physical?: boolean;
  value: number;
  docNo?: string;
  doc_no?: string;
  supplierName?: string;
  supplier_name?: string;
  mainGroup?: string;
  main_group?: string;
  operatorId?: string;
  operator_id?: string;
  rcvKind?: string;
  rcv_kind?: string;
}

export interface VhpReceivingFixedAssetRow {
  receiveDate?: string;
  receive_date?: string;
  artNo?: string | number;
  art_no?: string | number;
  description: string;
  value: number;
  supplierName?: string;
  supplier_name?: string;
}

export interface VhpStoreRow {
  storeNo?: number | string;
  store_no?: number | string;
  "lager-nr"?: number | string;
  name?: string;
  bezeich?: string;
}

export interface VhpSupplierRow {
  supplierNo?: number | string;
  supplier_no?: number | string;
  "lief-nr"?: number | string;
  name?: string;
  firma?: string;
  address?: string;
  adresse1?: string;
  city?: string;
  wohnort?: string;
  phone?: string;
  telefon?: string;
}

export interface VhpOpenBillRow {
  rechnr?: number | string;
  zinr?: string;
  name?: string;
  datum?: string;
  saldo?: number;
  resnr?: number;
}

export interface VhpSegmentSummaryRow {
  segmentCode?: number | string;
  segment_code?: number | string;
  segmentName?: string;
  segment_name?: string;
  periodRooms: number;
  periodPax: number | null;
  periodLodging: number;
  ytdRooms: number;
  ytdPax: number | null;
  ytdLodging: number;
}

export interface MarkedVhpReportInput {
  /** Tanggal awal periode pilihan (YYYY-MM-DD). */
  startDate: string;
  /** Tanggal akhir periode pilihan (YYYY-MM-DD). */
  endDate: string;
  /** Tanggal awal periode pembanding (YYYY-MM-DD). */
  comparisonStartDate: string;
  /** Tanggal akhir periode pembanding (YYYY-MM-DD). */
  comparisonEndDate: string;
  /** Label ringkas periode pembanding, mis. "01/10/26 - 30/10/26" atau "Okt 2026". */
  comparisonLabel: string;
  /** Stempel waktu cetak/snapshot WIB, mis. "09/12/26 10:51 WIB". */
  printedAtWib: string;
  businessDate: string | null;
  accountingCloseDate: string | null;
  hotelInfo: VhpHotelInfo;
  htparams: Record<string, VhpHtparamEntry>;
  glDepartments: VhpGlDepartment[];
  glFsTypes: VhpGlFsType[];
  glAccounts: VhpGlAccount[];
  glMovements: VhpGlMovement[];
  glVouchers: VhpGlVoucher[];
  pnlCurrentRows: VhpPnlRow[];
  pnlComparisonRows: VhpPnlRow[];
  pnlYtdRows: VhpPnlRow[];
  pnlMonthStatuses: VhpPnlMonthStatus[];
  dailyArchives: VhpDailyArchive[];
  foOutlets: VhpFoOutletRow[];
  posByDept: VhpPosDeptRow[];
  posDaily: VhpPosDailyRow[];
  posComp: VhpPosCompRow[];
  posSummary: VhpPosSummary;
  receivingBySupplier: VhpReceivingSupplierRow[];
  receivingByGroup: VhpReceivingGroupRow[];
  receivingItems: VhpReceivingItemRow[];
  receivingFixedAssets: VhpReceivingFixedAssetRow[];
  receivingTotalDebit: number;
  receivingLineCount: number;
  stores: VhpStoreRow[];
  suppliers: VhpSupplierRow[];
  openBills: VhpOpenBillRow[];
  resplan12m: VhpResplanRow[];
  hRezeptCount: number;
  inventoryArticlesCount: number;
  segmentSummary: VhpSegmentSummaryRow[];
  /** Opsional: rincian grup/acara Banquet Dept 11 untuk R099. */
  banquetByGroup?: VhpBanquetGroupRow[];
  /** Opsional: jumlah kamar jual (default dihitung dari arsip rf=24 atau 61). */
  saleableRooms?: number;
}

export interface MarkedVhpReportStats {
  registeredRids: number;
  periodMode: "closed" | "open" | "cross_boundary";
  tbOpenDiff: number;
  tbMovDiff: number;
  tbEndDiff: number;
  bsOpenDiff: number;
  bsMovDiff: number;
  bsEndDiff: number;
  totAssetsOpen: number;
  totAssetsEnd: number;
  openingUnclosedPnl: number;
  periodUnclosedPnl: number;
  endingUnclosedPnl: number;
  pnlCurrentRevenue: number;
  pnlCurrentCost: number;
  pnlCurrentExpenses: number;
  pnlCurrentNonOp: number;
  pnlCurrentGop: number;
  pnlCurrentNetProfit: number;
  pnlComparisonNetProfit: number;
  pnlYtdNetProfit: number;
  glAccountsCount: number;
  glVouchersCount: number;
  glStatusDetail: string;
  printedAtWib: string;
}

export interface MarkedVhpIndexMeta {
  startDate: string;
  endDate: string;
  comparisonLabel: string;
  printedAtWib: string;
  hotelName: string;
  licNr: string;
}

export interface Rf25Row {
  date: string;
  guest: string;
  companyTa: string;
  roomNo: string;
  pax: number;
  arrival: string;
  depart: string;
  nat: string;
  segment: string;
  rmRate: number;
  rateLocal: number;
  curr: string;
  billNo: number;
}

export interface Rf24CategoryStat {
  saleable: number;
  occ: number;
  du: number;
  comp: number;
  vac: number;
  ooo: number;
}

export interface Rf24DailyRow {
  date: string;
  saleable: number;
  occupied: number;
  dayuse: number;
  compl: number;
  vacant: number;
  ooo: number;
  walkin: number;
  reserved: number;
  noshow: number;
  byCat: Record<string, Rf24CategoryStat>;
}

export interface Rf21Or22Row {
  date: string;
  guest: string;
  otherDate: string;
  rmcat: string;
  rmno: string;
  adult: number;
  child: number;
  comp: number;
  argt: string;
  companyTa: string;
}

export interface Rf62Row {
  date: string;
  ledger: string;
  receiver: string;
  guest: string;
  billNo: string;
  rmno: string;
  amount: number;
  uid: string;
}

export interface Rf56Row {
  date: string;
  user: string;
  dep: number;
  rmno: string;
  billNo: string;
  artno: number;
  qty: number;
  desc: string;
  amount: number;
  time: string;
  uid: string;
}

export interface Rf58Row {
  date: string;
  rmno: string;
  billNo: string;
  guest: string;
  receiver: string;
  amount: number;
}

export interface Rf54Row {
  date: string;
  rmno: string;
  billNo: string;
  artno: number;
  qty: number;
  desc: string;
  amount: number;
  time: string;
  uid: string;
}

export interface NonEmptyCancelBlock {
  date: string;
  lines: string[];
}

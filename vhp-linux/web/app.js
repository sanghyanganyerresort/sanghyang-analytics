/* Frontend ES6 modular untuk e1-VHP Ubuntu */

const state = {
  view: "dashboard",
  master: null,
  businessDate: "2026-11-23",
  totalCapacityRooms: 61,
  activeDrrSheet: "Summary",
  activeDrrSnapshotId: null,
  activeFolioId: null,
  activeFolioVersion: null,
  activeFolioBalance: 0,
  posLimit: 100,
  posOffset: 0,
  invLimit: 100,
  invOffset: 0,
  posReqSeq: 0,
  invReqSeq: 0,
  reaReqSeq: 0,
  ownerReqSeq: 0,
  ownerActiveTable: null,
  ownerLimit: 100,
  ownerOffset: 0,
  ownerLnlReqSeq: 0,
  ownerLnlLimit: 100,
  ownerLnlOffset: 0,
  ownerAccess: null,
  apiPrefix: "/api/v1",
  pendingCheckin: null,
};

const fmtIdr = (val) => {
  const num = Number(val || 0);
  return new Intl.NumberFormat("id-ID", { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(num);
};

const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

function addDaysIso(isoDate, days) {
  const parts = String(isoDate || "").split("-").map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return "";
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + days));
  return dt.toISOString().slice(0, 10);
}

function setDefaultReservationDates() {
  const resForm = document.getElementById("reservationForm");
  if (!resForm) return;
  const arr = state.businessDate || new Date().toISOString().slice(0, 10);
  const dep = addDaysIso(arr, 1);
  resForm.querySelector('[name="arrival_date"]').value = arr;
  resForm.querySelector('[name="departure_date"]').value = dep;
}

function debounce(fn, waitMs = 200) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), waitMs);
  };
}

function setSidebarOpen(open) {
  document.getElementById("sidebar").classList.toggle("open", open);
  document.getElementById("sidebarBackdrop").classList.toggle("hidden", !open);
}

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const isText = (res.headers.get("content-type") || "").startsWith("text/plain");
  const body = isText ? await res.text() : await res.json();
  if (!res.ok) {
    const msg = typeof body === "object" && body.error ? body.error : `Galat HTTP ${res.status}`;
    throw new Error(msg);
  }
  return body;
}

function toast(msg, isError = false) {
  const area = document.getElementById("toastArea");
  const el = document.createElement("div");
  el.className = `toast${isError ? " error" : ""}`;
  el.textContent = msg;
  area.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

const VIEW_TITLES = {
  dashboard: "Ikhtisar & Daily Revenue Report",
  frontoffice: "Front Office & Reservasi",
  rooms: "Room Rack & Housekeeping",
  folios: "Kasir & Guest Folio",
  pos: "POS & Restaurant Transaction Journal",
  inventory: "Inventory & Supplier Receiving",
  rea: "Rekayasa Balik (REA) Skema & Relasi e1-VHP",
  owner: "Data Owner Penuh & REST API Modern (v1)",
};

function switchView(name) {
  state.view = name;
  document.querySelectorAll(".nav-item").forEach((btn) => {
    const active = btn.dataset.view === name;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  document.querySelectorAll(".view").forEach((sec) => {
    sec.classList.toggle("active", sec.id === `view-${name}`);
  });
  document.getElementById("pageTitle").textContent = VIEW_TITLES[name] || name;
  setSidebarOpen(false);

  if (name === "dashboard") loadDashboard();
  if (name === "frontoffice") loadFrontOffice();
  if (name === "rooms") loadRooms();
  if (name === "folios") loadFolios();
  if (name === "pos") loadPos();
  if (name === "inventory") loadInventory();
  if (name === "rea") loadRea();
  if (name === "owner") loadOwnerView();
}

async function loadMaster() {
  state.master = await api("/api/master");

  const catOptions = state.master.categories
    .map((c) => `<option value="${esc(c.code)}">${esc(c.code)} — ${esc(c.description)}</option>`)
    .join("");
  document.getElementById("resCatSelect").innerHTML = catOptions;
  document.getElementById("addRoomCatSelect").innerHTML = catOptions;
  document.getElementById("roomFilterCat").innerHTML = `<option value="">Semua Kategori</option>${catOptions}`;

  const segOptions = state.master.segments
    .map((s) => `<option value="${esc(s.code)}">${esc(s.code)} — ${esc(s.name)} (${esc(s.segment_group)})</option>`)
    .join("");
  document.getElementById("resSegSelect").innerHTML = segOptions;

  const deptOptions = state.master.departments
    .filter((d) => d.name !== "Front Office")
    .map((d) => `<option value="${esc(d.name)}">${esc(d.name)}</option>`)
    .join("");
  document.getElementById("posDeptSelect").innerHTML = deptOptions;
  document.getElementById("posFilterDept").innerHTML = `<option value="">Semua Outlet</option>${deptOptions}`;

  const supOptions = state.master.suppliers
    .map((s) => `<option value="${esc(s.name)}">${esc(s.name)}</option>`)
    .join("");
  document.getElementById("invFilterSupplier").innerHTML = `<option value="">Semua Pemasok</option>${supOptions}`;
  document.getElementById("supplierDatalist").innerHTML = supOptions;

  populateFolioArticleOptions("CHARGE");
}

function populateFolioArticleOptions(mode) {
  if (!state.master) return;
  const activeOnly = state.master.articles.filter((a) => a.active !== 0);
  const items = activeOnly
    .filter((a) => (mode === "PAYMENT" ? a.article_kind === "PAYMENT" : a.article_kind !== "PAYMENT"))
    .sort((a, b) => {
      if (mode !== "PAYMENT") {
        const ra = a.article_kind === "REVENUE" ? 0 : 1;
        const rb = b.article_kind === "REVENUE" ? 0 : 1;
        if (ra !== rb) return ra - rb;
      }
      const da = a.cloud_dept_no ?? 999;
      const db = b.cloud_dept_no ?? 999;
      if (da !== db) return da - db;
      return String(a.art_no).localeCompare(String(b.art_no), undefined, { numeric: true });
    });
  document.getElementById("folioArticleSelect").innerHTML = items
    .map(
      (a) =>
        `<option value="${esc(a.art_no)}">${esc(a.art_no)} — ${esc(a.name)}${
          a.dept_name && a.dept_name !== "Front Office" ? ` (${esc(a.dept_name)})` : ""
        }</option>`
    )
    .join("");
}

/* --------------------------------------------------------- Dashboard & DRR */
async function loadDashboard() {
  try {
    const ov = await api("/api/overview");
    state.businessDate = ov.hotel.business_date || state.businessDate;
    state.totalCapacityRooms = Number(ov.hotel.total_rooms || 61);
    document.getElementById("hotelMeta").textContent = `${ov.hotel.hotel_name} · ${ov.hotel.address} · ${ov.hotel.phone}`;
    document.getElementById("sidebarBusinessDate").textContent = `Tanggal Bisnis: ${ov.hotel.business_date}`;
    document.getElementById("dataBoundaryNotice").textContent = ov.data_boundary_notice;

    const d = ov.latest_drr;
    document.getElementById("dashboardKpis").innerHTML = [
      {
        label: "Gross Revenue DRR Terakhir",
        val: d ? `Rp ${fmtIdr(d.gross_revenue_today)}` : "-",
        note: d ? `Tanggal ${d.report_date} (${d.source})` : "Belum ada snapshot DRR (sinkron Cloud atau Night Audit)",
      },
      {
        label: "Okupansi DRR / Kamar",
        val: d ? `${d.occupancy_pct}% (${d.rooms_occupied}/${d.total_rooms_available})` : "-",
        note: d ? `ADR: Rp ${fmtIdr(d.adr)}` : "Belum ada snapshot DRR",
      },
      {
        label: "Kamar Aktif / Terdaftar",
        val: `${ov.rooms.sleeping_rooms ?? ov.hotel.total_rooms} aktif / ${ov.rooms.configured_rooms} total`,
        note: `VC ${ov.rooms.vc || 0} · VD ${ov.rooms.vd || 0} · OC ${ov.rooms.oc || 0} · OD ${ov.rooms.od || 0} · OOO ${ov.rooms.ooo || 0}`,
      },
      {
        label: "Jurnal POS Tersalin",
        val: `${fmtIdr(ov.pos.tx_count)} baris`,
        note: `Penjualan: Rp ${fmtIdr(ov.pos.gross_sales)}`,
      },
      {
        label: "Receiving Inventory Tersalin",
        val: `Rp ${fmtIdr(ov.inventory.total_value)}`,
        note: `${fmtIdr(ov.inventory.row_count)} baris (${fmtIdr(ov.inventory.total_qty)} unit)`,
      },
      {
        label: "Guest Folio Aktif",
        val: `${ov.open_folios.count} OPEN`,
        note: `Saldo terbuka: Rp ${fmtIdr(ov.open_folios.total_balance)}`,
      },
    ]
      .map(
        (k) =>
          `<div class="kpi-box"><div class="kpi-label">${esc(k.label)}</div><div class="kpi-value">${esc(
            k.val
          )}</div><div class="kpi-note">${esc(k.note)}</div></div>`
      )
      .join("");

    await loadDrrTable();
  } catch (err) {
    toast(err.message, true);
  }
}

async function loadDrrTable() {
  const qs = new URLSearchParams({ sheet: state.activeDrrSheet });
  if (state.activeDrrSnapshotId) qs.set("snapshot_id", String(state.activeDrrSnapshotId));
  let data;
  try {
    data = await api(`/api/drr?${qs.toString()}`);
  } catch (err) {
    if (state.activeDrrSnapshotId) {
      state.activeDrrSnapshotId = null;
      state.activeDrrSheet = "Summary";
      return loadDrrTable();
    }
    throw err;
  }

  const snapSel = document.getElementById("drrSnapshotSelect");
  if (!data.snapshot) {
    state.activeDrrSnapshotId = null;
    snapSel.innerHTML = `<option value="">Belum ada snapshot DRR</option>`;
    document.getElementById("drrMeta").textContent =
      "Belum ada snapshot DRR. Jalankan sinkronisasi VHP Cloud Read-Only atau Night Audit Linux.";
    document.getElementById("drrSheetTabs").innerHTML = "";
    document.getElementById("drrTableBody").innerHTML =
      `<tr><td colspan="6" class="panel-sub">Belum ada data DRR. Sinkronkan dari VHP Cloud atau jalankan Night Audit.</td></tr>`;
    return;
  }

  snapSel.innerHTML = data.snapshots
    .map(
      (s) =>
        `<option value="${s.id}" ${s.id === data.snapshot.id ? "selected" : ""}>${esc(s.report_date)} — ${esc(
          s.source
        )}</option>`
    )
    .join("");
  state.activeDrrSnapshotId = data.snapshot.id;

  if (data.sheets.length && data.active_sheet !== "ALL" && !data.sheets.includes(data.active_sheet)) {
    state.activeDrrSheet = data.sheets[0];
    return loadDrrTable();
  }

  document.getElementById("drrMeta").textContent =
    `Tanggal Laporan: ${data.snapshot.report_date} · Sumber: ${data.snapshot.source} · Nett Today: Rp ${fmtIdr(
      data.snapshot.nett_revenue_today
    )} · Service 10%: Rp ${fmtIdr(data.snapshot.service_charge_today)} · PB1 10%: Rp ${fmtIdr(
      data.snapshot.gov_tax_today
    )}`;

  document.getElementById("drrSheetTabs").innerHTML = data.sheets
    .map(
      (sh) =>
        `<button class="seg-tab ${sh === data.active_sheet ? "active" : ""}" data-sheet="${esc(sh)}">${esc(
          sh
        )}</button>`
    )
    .join("");
  document.querySelectorAll("#drrSheetTabs .seg-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeDrrSheet = btn.dataset.sheet;
      loadDrrTable();
    });
  });

  document.getElementById("drrTableBody").innerHTML = data.lines
    .map(
      (ln) => `<tr>
        <td>${esc(ln.section)}</td>
        <td class="mono">${esc(ln.code)}</td>
        <td>${esc(ln.label)}</td>
        <td class="num">${fmtIdr(ln.today_actual)}</td>
        <td class="num">${fmtIdr(ln.mtd_actual)}</td>
        <td class="num">${fmtIdr(ln.ytd_actual)}</td>
      </tr>`
    )
    .join("");
}

/* --------------------------------------------------------- Front Office */
async function loadFrontOffice() {
  try {
    const [roomsData, resData] = await Promise.all([
      api("/api/rooms"),
      api(`/api/reservations?status=${encodeURIComponent(document.getElementById("resFilterStatus").value)}`),
    ]);

    const reservableRooms = roomsData.items.filter((r) => r.hk_status !== "OOO" && r.hk_status !== "OS");
    const vcRooms = roomsData.items.filter((r) => r.hk_status === "VC" && r.fo_status === "VACANT");
    document.getElementById("resRoomSelect").innerHTML =
      `<option value="">Tetapkan saat Check-In</option>` +
      reservableRooms
        .map(
          (r) =>
            `<option value="${esc(r.room_no)}">${esc(r.room_no)} (${esc(r.category_code)} · ${esc(r.hk_status)})</option>`
        )
        .join("");

    document.getElementById("checkinRoomSelect").innerHTML = vcRooms.length
      ? vcRooms.map((r) => `<option value="${esc(r.room_no)}">${esc(r.room_no)} (${esc(r.category_code)} · ${esc(r.floor)})</option>`).join("")
      : `<option value="">Tidak ada kamar VC siap huni</option>`;

    const badgeFor = (st) => {
      if (st === "CHECKED_IN") return "badge-info";
      if (st === "RESERVED") return "badge-warn";
      if (st === "CHECKED_OUT") return "badge-ok";
      return "badge-err";
    };

    const tbody = document.getElementById("reservationTableBody");
    if (!resData.items.length) {
      tbody.innerHTML = `<tr><td colspan="7" class="panel-sub">Belum ada reservasi lokal di Ubuntu. Buat reservasi baru di formulir sebelah kiri.</td></tr>`;
      return;
    }

    tbody.innerHTML = resData.items
      .map((r) => {
        let actions = "";
        if (r.status === "RESERVED") {
          actions = `<button class="btn btn-primary btn-sm" data-act="checkin" data-id="${r.resnr}" data-ver="${r.version}" data-room="${esc(
            r.room_no || ""
          )}">Check-In</button>
          <button class="btn btn-secondary btn-sm" data-act="cancel" data-id="${r.resnr}" data-ver="${r.version}">Batal</button>`;
        } else if (r.status === "CHECKED_IN") {
          actions = `<button class="btn btn-primary btn-sm" data-act="checkout" data-id="${r.resnr}" data-ver="${r.version}">Check-Out</button>
          <button class="btn btn-secondary btn-sm" data-act="openfolio" data-folio="${r.folio_no || ""}">Folio #${r.folio_no || "-"}</button>`;
        }
        return `<tr>
          <td class="mono">#${r.resnr}</td>
          <td>${esc(r.guest_name)}<div class="panel-sub">${esc(r.segment_name)}</div></td>
          <td class="mono">${esc(r.room_no || "-")} / ${esc(r.category_code)}</td>
          <td class="mono">${esc(r.arrival_date)} &rarr; ${esc(r.departure_date)}</td>
          <td class="num">${fmtIdr(r.room_rate)}</td>
          <td><span class="badge ${badgeFor(r.status)}">${esc(r.status)}</span></td>
          <td>${actions}</td>
        </tr>`;
      })
      .join("");

    tbody.querySelectorAll("button[data-act]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const act = btn.dataset.act;
        const id = Number(btn.dataset.id);
        const ver = Number(btn.dataset.ver);
        try {
          if (act === "checkin") {
            const roomNo = btn.dataset.room;
            if (!roomNo) {
              state.pendingCheckin = { resnr: id, version: ver };
              document.getElementById("checkinModalInfo").textContent =
                `Pilih kamar berstatus Vacant Clean (VC) untuk Check-In reservasi #${id}.`;
              document.getElementById("checkinModal").classList.remove("hidden");
              return;
            }
            await api(`/api/reservations/${id}/checkin`, {
              method: "POST",
              body: JSON.stringify({ room_no: roomNo.trim(), version: ver }),
            });
            toast(`Reservasi #${id} berhasil Check-In ke kamar ${roomNo}. Folio otomatis dibuka.`);
          } else if (act === "checkout") {
            await api(`/api/reservations/${id}/checkout`, {
              method: "POST",
              body: JSON.stringify({ version: ver }),
            });
            toast(`Reservasi #${id} selesai Check-Out. Status kamar menjadi VD.`);
          } else if (act === "cancel") {
            await api(`/api/reservations/${id}/cancel`, {
              method: "POST",
              body: JSON.stringify({ version: ver }),
            });
            toast(`Reservasi #${id} dibatalkan.`);
          } else if (act === "openfolio") {
            state.activeFolioId = Number(btn.dataset.folio);
            switchView("folios");
            return;
          }
          await loadFrontOffice();
        } catch (err) {
          toast(err.message, true);
        }
      });
    });
  } catch (err) {
    toast(err.message, true);
  }
}

/* --------------------------------------------------------- Rooms & HK */
async function loadRooms() {
  try {
    const qs = new URLSearchParams();
    const hk = document.getElementById("roomFilterHk").value;
    const cat = document.getElementById("roomFilterCat").value;
    if (hk) qs.set("hk_status", hk);
    if (cat) qs.set("category", cat);
    const [rooms, allRooms, cats] = await Promise.all([
      api(`/api/rooms?${qs.toString()}`),
      hk || cat ? api("/api/rooms") : Promise.resolve(null),
      api("/api/categories"),
    ]);
    const totalRegistered = allRooms ? allRooms.items.length : rooms.items.length;
    document.getElementById("roomRackSub").textContent =
      `${totalRegistered} kamar terdaftar (${state.totalCapacityRooms} kamar aktif dijual) — menampilkan ${rooms.items.length} kamar.`;

    const grid = document.getElementById("roomRackGrid");
    grid.innerHTML = rooms.items
      .map((r) => {
        const isOccupied = r.fo_status === "OCCUPIED" || r.fo_status === "DEPARTURE";
        const allowedStatuses = isOccupied ? ["OC", "OD"] : ["VC", "VD", "OOO", "OS"];
        const metaParts = [r.fo_status, r.floor ? `Lt ${r.floor}` : ""];
        if (r.sleeping === 0) metaParts.push("Non-Sale");
        const oooLine = r.outorder_reason
          ? `<div class="panel-sub" title="${esc(r.outorder_reason)}">OOO: ${esc(
              String(r.outorder_reason).slice(0, 28)
            )}</div>`
          : "";
        return `<div class="room-tile" data-hk="${esc(r.hk_status)}">
          <div class="room-tile-head">
            <span class="room-no">${esc(r.room_no)}</span>
            <span class="room-cat">${esc(r.category_code)}</span>
          </div>
          <div class="panel-sub">${esc(metaParts.filter(Boolean).join(" · "))}</div>
          ${oooLine}
          <select class="room-select" data-room="${esc(r.room_no)}" data-ver="${r.version}">
            ${allowedStatuses
              .map((st) => `<option value="${st}" ${r.hk_status === st ? "selected" : ""}>${st}</option>`)
              .join("")}
          </select>
        </div>`;
      })
      .join("");

    grid.querySelectorAll(".room-select").forEach((sel) => {
      sel.addEventListener("change", async () => {
        try {
          await api(`/api/rooms/${encodeURIComponent(sel.dataset.room)}`, {
            method: "PATCH",
            body: JSON.stringify({ hk_status: sel.value, version: Number(sel.dataset.ver) }),
          });
          toast(`Status housekeeping kamar ${sel.dataset.room} diubah ke ${sel.value}.`);
          await loadRooms();
        } catch (err) {
          toast(err.message, true);
          await loadRooms();
        }
      });
    });

    document.getElementById("catTableBody").innerHTML = cats.items
      .map(
        (c) => `<tr>
          <td class="mono">${esc(c.code)}</td>
          <td>${esc(c.description)}</td>
          <td class="num">${fmtIdr(c.base_rate)}</td>
          <td class="num">${c.room_count}</td>
        </tr>`
      )
      .join("");
  } catch (err) {
    toast(err.message, true);
  }
}

/* --------------------------------------------------------- Folios */
function resetFolioDetail() {
  state.activeFolioId = null;
  state.activeFolioVersion = null;
  state.activeFolioBalance = 0;
  document.getElementById("folioDetailTitle").textContent = "Pilih Folio untuk Rincian";
  document.getElementById("folioDetailMeta").textContent =
    "Aturan pajak otomatis Sanghyang: 10% Service Charge + 10% PB1 (21% majemuk).";
  document.getElementById("btnPrintFolio").disabled = true;
  document.getElementById("folioPostForm").classList.add("hidden");
  document.getElementById("folioLinesBody").innerHTML = "";
}

async function loadFolios() {
  try {
    const st = document.getElementById("folioFilterStatus").value;
    const data = await api(`/api/folios${st ? `?status=${encodeURIComponent(st)}` : ""}`);
    const tbody = document.getElementById("folioListBody");
    if (!data.items.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="panel-sub">Belum ada Guest Folio pada filter ini. Check-In reservasi di Front Office untuk membuka Folio.</td></tr>`;
      resetFolioDetail();
      return;
    }
    tbody.innerHTML = data.items
      .map(
        (f) => `<tr class="clickable" data-id="${f.rechnr}">
          <td class="mono">#${f.rechnr}</td>
          <td class="mono">${esc(f.room_no)}</td>
          <td>${esc(f.guest_name || "-")}</td>
          <td><span class="badge ${f.status === "OPEN" ? "badge-info" : "badge-ok"}">${esc(f.status)}</span></td>
          <td class="num">${fmtIdr(f.balance)}</td>
          <td><button class="btn btn-secondary btn-sm">Buka</button></td>
        </tr>`
      )
      .join("");

    tbody.querySelectorAll("tr[data-id]").forEach((tr) => {
      tr.addEventListener("click", () => loadFolioDetail(Number(tr.dataset.id)));
    });

    const activeStillListed = state.activeFolioId && data.items.some((f) => f.rechnr === state.activeFolioId);
    if (activeStillListed) {
      await loadFolioDetail(state.activeFolioId);
    } else if (state.activeFolioId) {
      resetFolioDetail();
    }
  } catch (err) {
    toast(err.message, true);
  }
}

async function loadFolioDetail(rechnr) {
  try {
    const data = await api(`/api/folios/${rechnr}`);
    const f = data.folio;
    state.activeFolioId = f.rechnr;
    state.activeFolioVersion = f.version;
    state.activeFolioBalance = Number(f.balance || 0);

    document.getElementById("folioDetailTitle").textContent = `Folio #${f.rechnr} — Kamar ${f.room_no} (${f.guest_name || "-"})`;
    document.getElementById("folioDetailMeta").textContent =
      `Status: ${f.status} · Total Tagihan: Rp ${fmtIdr(f.total_charges)} · Pembayaran: Rp ${fmtIdr(
        f.total_payments
      )} · Saldo: Rp ${fmtIdr(f.balance)}`;
    document.getElementById("btnPrintFolio").disabled = false;

    const form = document.getElementById("folioPostForm");
    form.classList.toggle("hidden", f.status !== "OPEN");

    document.getElementById("folioLinesBody").innerHTML = data.lines
      .map(
        (ln) => `<tr>
          <td class="mono">${esc(ln.tx_date)}</td>
          <td class="mono">${esc(ln.art_no)}</td>
          <td>${esc(ln.description)}</td>
          <td><span class="badge ${ln.line_kind === "PAYMENT" ? "badge-ok" : "badge-warn"}">${esc(ln.line_kind)}</span></td>
          <td class="num">${fmtIdr(ln.amount)}</td>
        </tr>`
      )
      .join("");
  } catch (err) {
    toast(err.message, true);
  }
}

/* --------------------------------------------------------- POS */
async function loadPos() {
  const reqId = ++state.posReqSeq;
  try {
    const qs = new URLSearchParams({
      department: document.getElementById("posFilterDept").value,
      search: document.getElementById("posSearch").value,
      reveal_pii: String(document.getElementById("posRevealPii").checked),
      limit: String(state.posLimit),
      offset: String(state.posOffset),
    });
    const data = await api(`/api/pos/transactions?${qs.toString()}`);
    if (reqId !== state.posReqSeq) return;

    const totalRows = Number(data.summary.total_rows || 0);
    document.getElementById("posTableHeading").textContent =
      `Jurnal Transaksi Restaurant (${fmtIdr(totalRows)} baris)`;
    const startIdx = totalRows > 0 ? state.posOffset + 1 : 0;
    const endIdx = Math.min(state.posOffset + data.items.length, totalRows);
    document.getElementById("posPageInfo").textContent =
      `Menampilkan ${fmtIdr(startIdx)}–${fmtIdr(endIdx)} dari ${fmtIdr(totalRows)} baris`;
    document.getElementById("posPrevBtn").disabled = state.posOffset <= 0;
    document.getElementById("posNextBtn").disabled = state.posOffset + state.posLimit >= totalRows;

    document.getElementById("posKpis").innerHTML = [
      { label: "Total Baris Transaksi", val: fmtIdr(data.summary.total_rows), note: "VHP Cloud NiteHist rf=10 + Linux" },
      { label: "Total Kuantitas", val: fmtIdr(data.summary.total_qty), note: "Murni dari VHP Cloud ReadOnly" },
      { label: "Total Penjualan Kotor", val: `Rp ${fmtIdr(data.summary.sales_amount)}`, note: "Item menu, paket & ruangan" },
      { label: "Total Settlement", val: `Rp ${fmtIdr(data.summary.payment_amount)}`, note: "Pembayaran kas, kartu & transfer" },
      { label: "Saldo Netto Jurnal", val: `Rp ${fmtIdr(data.summary.net_amount)}`, note: "Rekonsiliasi jurnal POS Cloud" },
    ]
      .map(
        (k) =>
          `<div class="kpi-box"><div class="kpi-label">${esc(k.label)}</div><div class="kpi-value">${esc(
            k.val
          )}</div><div class="kpi-note">${esc(k.note)}</div></div>`
      )
      .join("");

    document.getElementById("posDeptBody").innerHTML = data.by_department
      .map(
        (d) => `<tr>
          <td>${esc(d.department)}</td>
          <td class="num">${fmtIdr(d.rows)}</td>
          <td class="num">${fmtIdr(d.qty)}</td>
          <td class="num">${fmtIdr(d.sales)}</td>
          <td class="num">${fmtIdr(d.settlements)}</td>
          <td class="num">${fmtIdr(d.net_amount)}</td>
        </tr>`
      )
      .join("");

    document.getElementById("posTableBody").innerHTML = data.items
      .map(
        (r) => `<tr>
          <td class="mono">${esc(r.tx_date)}</td>
          <td class="mono">${esc(r.tx_time)}</td>
          <td class="mono">${esc(r.bill_no)}</td>
          <td>${esc(r.department)}</td>
          <td class="mono">${esc(r.art_no)}</td>
          <td>${esc(r.description)}</td>
          <td class="num">${fmtIdr(r.qty)}</td>
          <td class="num">${fmtIdr(r.amount)}</td>
          <td class="mono">${esc(r.room_no)}</td>
          <td>${esc(r.guest_name)}</td>
        </tr>`
      )
      .join("");
  } catch (err) {
    toast(err.message, true);
  }
}

/* --------------------------------------------------------- Inventory */
async function loadInventory() {
  const reqId = ++state.invReqSeq;
  try {
    const qs = new URLSearchParams({
      supplier: document.getElementById("invFilterSupplier").value,
      search: document.getElementById("invSearch").value,
      limit: String(state.invLimit),
      offset: String(state.invOffset),
    });
    const data = await api(`/api/inventory/receivings?${qs.toString()}`);
    if (reqId !== state.invReqSeq) return;

    const totalRows = Number(data.summary.total_rows || 0);
    document.getElementById("invTableHeading").textContent =
      `Daftar Receiving Inventory (${fmtIdr(totalRows)} baris)`;
    const startIdx = totalRows > 0 ? state.invOffset + 1 : 0;
    const endIdx = Math.min(state.invOffset + data.items.length, totalRows);
    document.getElementById("invPageInfo").textContent =
      `Menampilkan ${fmtIdr(startIdx)}–${fmtIdr(endIdx)} dari ${fmtIdr(totalRows)} baris`;
    document.getElementById("invPrevBtn").disabled = state.invOffset <= 0;
    document.getElementById("invNextBtn").disabled = state.invOffset + state.invLimit >= totalRows;

    document.getElementById("invKpis").innerHTML = [
      { label: "Total Baris Receiving", val: fmtIdr(data.summary.total_rows), note: "VHP Cloud RCV To GL (jtype=6) + Linux" },
      { label: "Total Kuantitas Baris", val: fmtIdr(data.summary.total_qty), note: "Dokumen penerimaan GL terrekonsiliasi" },
      { label: "Total Nilai Pembelian", val: `Rp ${fmtIdr(data.summary.total_value)}`, note: "Debit RCV = Kredit AP (100% Cloud)" },
      { label: "Jumlah Pemasok Aktif", val: fmtIdr(data.by_supplier.length), note: "Pemasok terdaftar VHP Cloud" },
    ]
      .map(
        (k) =>
          `<div class="kpi-box"><div class="kpi-label">${esc(k.label)}</div><div class="kpi-value">${esc(
            k.val
          )}</div><div class="kpi-note">${esc(k.note)}</div></div>`
      )
      .join("");

    document.getElementById("invSupplierBody").innerHTML = data.by_supplier
      .map(
        (s) => `<tr>
          <td>${esc(s.supplier_name)}</td>
          <td class="num">${fmtIdr(s.rows)}</td>
          <td class="num">${fmtIdr(s.qty)}</td>
          <td class="num">${fmtIdr(s.value)}</td>
        </tr>`
      )
      .join("");

    document.getElementById("invTableBody").innerHTML = data.items
      .map(
        (r) => `<tr>
          <td class="mono">${esc(r.receive_date)}</td>
          <td>${esc(r.supplier_name)}</td>
          <td class="mono">${esc(r.art_no)}</td>
          <td>${esc(r.description)}</td>
          <td>${esc(r.unit)}</td>
          <td class="num">${fmtIdr(r.unit_price)}</td>
          <td class="num">${fmtIdr(r.qty)}</td>
          <td class="num">${fmtIdr(r.value)}</td>
          <td class="mono">${esc(r.doc_no)}</td>
        </tr>`
      )
      .join("");
  } catch (err) {
    toast(err.message, true);
  }
}

/* --------------------------------------------------------- REA Explorer */
async function loadRea() {
  const reqId = ++state.reaReqSeq;
  try {
    const search = document.getElementById("reaTableSearch").value;
    const [prov, rea] = await Promise.all([
      api("/api/provenance"),
      api(`/api/rea?search=${encodeURIComponent(search)}`),
    ]);
    if (reqId !== state.reaReqSeq) return;

    document.getElementById("provenanceBody").innerHTML = prov.batches
      .map(
        (b) => `<tr>
          <td class="mono">${esc(b.source_name)}</td>
          <td class="mono">${esc(b.sha256.slice(0, 16))}</td>
          <td class="num">${fmtIdr(b.record_count)}</td>
          <td><span class="badge ${b.reconciled ? "badge-ok" : "badge-err"}">${b.reconciled ? "TEREKONSILIASI" : "SELISIH"}</span></td>
          <td class="panel-sub">${esc(JSON.stringify(b.details))}</td>
        </tr>`
      )
      .join("");

    const tBody = document.getElementById("reaTablesBody");
    tBody.innerHTML = rea.tables
      .map(
        (t) => `<tr class="clickable" data-table="${esc(t.table_name)}">
          <td class="mono"><strong>${esc(t.table_name)}</strong></td>
          <td>${esc(t.description)}</td>
          <td class="num">${t.field_count}</td>
          <td class="num">${t.index_count}</td>
          <td class="num">${t.record_count}</td>
        </tr>`
      )
      .join("");
    tBody.querySelectorAll("tr[data-table]").forEach((tr) => {
      tr.addEventListener("click", () => loadReaTableDetail(tr.dataset.table));
    });

    document.getElementById("reaHubsBody").innerHTML = rea.top_relation_hubs
      .map(
        (h) => `<tr class="clickable" data-table="${esc(h.target_table)}">
          <td class="mono"><strong>${esc(h.target_table)}</strong></td>
          <td class="num">${h.incoming_fk_count}</td>
          <td class="mono">${esc(h.join_keys)}</td>
        </tr>`
      )
      .join("");
    document.querySelectorAll("#reaHubsBody tr[data-table]").forEach((tr) => {
      tr.addEventListener("click", () => loadReaTableDetail(tr.dataset.table));
    });

    document.getElementById("reaLibsBody").innerHTML = rea.libraries
      .map(
        (lib) => `<tr>
          <td class="mono">${esc(lib.name)}</td>
          <td>${esc(lib.domain)}</td>
          <td class="num">${fmtIdr(lib.member_count)}</td>
          <td class="num">${(lib.size_bytes / 1048576).toFixed(2)} MB</td>
        </tr>`
      )
      .join("");
  } catch (err) {
    toast(err.message, true);
  }
}

async function loadReaTableDetail(tableName) {
  try {
    const d = await api(`/api/rea?table=${encodeURIComponent(tableName)}`);
    document.getElementById("reaDetailTitle").textContent = `Tabel OpenEdge: ${d.table.table_name} (#${d.table.file_number})`;
    const outChips = d.outgoing_relations
      .map(
        (r) =>
          `<button class="rea-chip" data-jump="${esc(r.target_table)}">&rarr; ${esc(r.target_table)} (${esc(
            r.join_column
          )})</button>`
      )
      .join("");
    const inChips = d.incoming_relations
      .slice(0, 30)
      .map(
        (r) =>
          `<button class="rea-chip" data-jump="${esc(r.source_table)}">&larr; ${esc(r.source_table)} (${esc(
            r.join_column
          )})</button>`
      )
      .join("");

    const box = document.getElementById("reaDetailContent");
    box.innerHTML = `
      <div class="panel-sub">${esc(d.table.description || "Tanpa deskripsi Progress")} · ${d.fields.length} kolom · ${d.indexes.length} indeks · ${d.table.record_count} baris di localDB/vhp.d1</div>
      <div><strong>Relasi Keluar (${d.outgoing_relations.length}):</strong><div class="rea-chip-list mt-16">${outChips || "<span class='panel-sub'>Tidak ada</span>"}</div></div>
      <div><strong>Dirujuk Oleh (${d.incoming_relations.length}):</strong><div class="rea-chip-list mt-16">${inChips || "<span class='panel-sub'>Tidak ada</span>"}</div></div>
      <div><strong>Indeks (${d.indexes.length}):</strong>
        <div class="table-wrap"><table class="data-table">
          <thead><tr><th>Nama Indeks</th><th>Tipe</th><th>Kolom</th></tr></thead>
          <tbody>${d.indexes
            .map(
              (ix) =>
                `<tr><td class="mono">${esc(ix.index_name)}</td><td>${ix.is_primary ? "PRIMARY" : ix.is_unique ? "UNIQUE" : "INDEX"}</td><td class="mono">${esc(
                  ix.fields_csv
                )}</td></tr>`
            )
            .join("")}</tbody>
        </table></div>
      </div>
      <div><strong>Kolom (${d.fields.length}):</strong>
        <div class="table-wrap"><table class="data-table">
          <thead><tr><th>Kolom</th><th>Tipe</th><th>Format</th><th>Label</th></tr></thead>
          <tbody>${d.fields
            .map(
              (f) =>
                `<tr><td class="mono">${esc(f.field_name)}</td><td>${esc(f.data_type)}</td><td class="mono">${esc(
                  f.fmt
                )}</td><td>${esc(f.label)}</td></tr>`
            )
            .join("")}</tbody>
        </table></div>
      </div>
    `;
    box.querySelectorAll("button[data-jump]").forEach((btn) => {
      btn.addEventListener("click", () => loadReaTableDetail(btn.dataset.jump));
    });
  } catch (err) {
    toast(err.message, true);
  }
}

/* --------------------------------------------------------- Print Preview */
async function openPrintPreview(kind, refId = null) {
  try {
    const qs = refId ? `?id=${encodeURIComponent(refId)}` : "";
    const text = await api(`/api/print/${kind}${qs}`);
    document.getElementById("printPreviewContent").textContent = text;
    document.getElementById("printModal").classList.remove("hidden");
  } catch (err) {
    toast(err.message, true);
  }
}

/* --------------------------------------------------------- Event Wiring */
function bindEvents() {
  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });
  document.getElementById("menuToggle").addEventListener("click", () => {
    const isOpen = document.getElementById("sidebar").classList.contains("open");
    setSidebarOpen(!isOpen);
  });
  document.getElementById("sidebarBackdrop").addEventListener("click", () => setSidebarOpen(false));

  const closeCheckinModal = () => {
    state.pendingCheckin = null;
    document.getElementById("checkinModal").classList.add("hidden");
  };
  document.getElementById("btnCloseCheckinModal").addEventListener("click", closeCheckinModal);
  document.getElementById("btnCancelCheckinModal").addEventListener("click", closeCheckinModal);
  document.getElementById("checkinModalForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.pendingCheckin) return;
    const roomNo = document.getElementById("checkinRoomSelect").value.trim();
    if (!roomNo) {
      toast("Tidak ada kamar VC yang tersedia untuk Check-In.", true);
      return;
    }
    const { resnr, version } = state.pendingCheckin;
    try {
      await api(`/api/reservations/${resnr}/checkin`, {
        method: "POST",
        body: JSON.stringify({ room_no: roomNo, version }),
      });
      closeCheckinModal();
      toast(`Reservasi #${resnr} berhasil Check-In ke kamar ${roomNo}. Folio otomatis dibuka.`);
      await loadFrontOffice();
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById("drrSnapshotSelect").addEventListener("change", (e) => {
    state.activeDrrSnapshotId = e.target.value ? Number(e.target.value) : null;
    state.activeDrrSheet = "Summary";
    loadDrrTable();
  });

  document.getElementById("btnNightAudit").addEventListener("click", async () => {
    try {
      const res = await api("/api/night-audit", { method: "POST", body: JSON.stringify({}) });
      state.activeDrrSnapshotId = res.snapshot.id;
      state.activeDrrSheet = "Summary";
      toast(`Night Audit Linux selesai untuk ${res.snapshot.report_date}.`);
      switchView("dashboard");
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById("btnPrintCurrent").addEventListener("click", () => {
    if (state.view === "pos") return openPrintPreview("pos_summary");
    if (state.view === "inventory") return openPrintPreview("receiving_summary");
    if (state.view === "folios" && state.activeFolioId) return openPrintPreview("folio", state.activeFolioId);
    return openPrintPreview("drr", state.activeDrrSnapshotId);
  });
  document.getElementById("btnPrintFolio").addEventListener("click", () => {
    if (state.activeFolioId) openPrintPreview("folio", state.activeFolioId);
  });
  document.getElementById("btnCloseModal").addEventListener("click", () => {
    document.getElementById("printModal").classList.add("hidden");
  });
  document.getElementById("btnTriggerBrowserPrint").addEventListener("click", () => window.print());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      document.getElementById("printModal").classList.add("hidden");
      closeCheckinModal();
      setSidebarOpen(false);
    }
  });

  // Form Reservasi
  document.getElementById("reservationForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = Object.fromEntries(fd.entries());
    payload.adults = Number(payload.adults);
    payload.children = Number(payload.children || 0);
    payload.room_rate = Number(payload.room_rate);
    try {
      const created = await api("/api/reservations", { method: "POST", body: JSON.stringify(payload) });
      toast(`Reservasi #${created.resnr} berhasil dibuat.`);
      e.target.reset();
      setDefaultReservationDates();
      await loadFrontOffice();
    } catch (err) {
      toast(err.message, true);
    }
  });
  document.getElementById("resFilterStatus").addEventListener("change", loadFrontOffice);

  // Form Kamar
  document.getElementById("addRoomForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = Object.fromEntries(new FormData(e.target).entries());
    try {
      await api("/api/rooms", { method: "POST", body: JSON.stringify(payload) });
      toast(`Kamar ${payload.room_no} berhasil ditambahkan.`);
      e.target.reset();
      await Promise.all([loadRooms(), loadMaster()]);
    } catch (err) {
      toast(err.message, true);
    }
  });
  document.getElementById("roomFilterHk").addEventListener("change", loadRooms);
  document.getElementById("roomFilterCat").addEventListener("change", loadRooms);

  // Folio Posting
  document.getElementById("folioFilterStatus").addEventListener("change", loadFolios);
  document.getElementById("folioPostMode").addEventListener("change", (e) => populateFolioArticleOptions(e.target.value));
  document.getElementById("btnFillFolioBalance").addEventListener("click", () => {
    if (state.activeFolioBalance <= 0) {
      toast("Saldo folio sudah lunas (Rp 0).", false);
      return;
    }
    const modeSel = document.getElementById("folioPostMode");
    modeSel.value = "PAYMENT";
    populateFolioArticleOptions("PAYMENT");
    const amtInput = document.querySelector('#folioPostForm [name="amount"]');
    amtInput.value = Number(state.activeFolioBalance).toFixed(2);
    amtInput.focus();
  });
  document.getElementById("folioPostForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!state.activeFolioId) return;
    const fd = new FormData(e.target);
    const mode = fd.get("mode");
    const amt = Number(fd.get("amount"));
    const payload = {
      mode,
      art_no: fd.get("art_no"),
      description: fd.get("description"),
      reference_no: fd.get("reference_no"),
      version: state.activeFolioVersion,
    };
    if (mode === "PAYMENT") {
      payload.amount = amt;
    } else {
      payload.unit_price = amt;
      payload.qty = Number(fd.get("qty") || 1);
    }
    try {
      await api(`/api/folios/${state.activeFolioId}/lines`, { method: "POST", body: JSON.stringify(payload) });
      toast(`Posting ${mode} berhasil ke Folio #${state.activeFolioId}.`);
      e.target.reset();
      populateFolioArticleOptions("CHARGE");
      await loadFolios();
    } catch (err) {
      toast(err.message, true);
    }
  });

  // POS
  const reloadPosFromStart = () => {
    state.posOffset = 0;
    loadPos();
  };
  document.getElementById("posFilterDept").addEventListener("change", reloadPosFromStart);
  document.getElementById("posSearch").addEventListener("input", debounce(reloadPosFromStart, 200));
  document.getElementById("posRevealPii").addEventListener("change", loadPos);
  document.getElementById("posPrevBtn").addEventListener("click", () => {
    state.posOffset = Math.max(0, state.posOffset - state.posLimit);
    loadPos();
  });
  document.getElementById("posNextBtn").addEventListener("click", () => {
    state.posOffset += state.posLimit;
    loadPos();
  });
  document.getElementById("posForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = Object.fromEntries(fd.entries());
    payload.qty = Number(payload.qty);
    payload.amount = Number(payload.amount);
    payload.transfer_to_room = fd.get("transfer_to_room") === "on";
    try {
      const created = await api("/api/pos/transactions", { method: "POST", body: JSON.stringify(payload) });
      toast(
        created.transferred_folio
          ? `Transaksi POS #${created.bill_no} tersimpan dan ditransfer ke Folio #${created.transferred_folio}.`
          : `Transaksi POS #${created.bill_no} tersimpan.`
      );
      e.target.reset();
      state.posOffset = 0;
      await loadPos();
    } catch (err) {
      toast(err.message, true);
    }
  });

  // Inventory
  const reloadInvFromStart = () => {
    state.invOffset = 0;
    loadInventory();
  };
  document.getElementById("invFilterSupplier").addEventListener("change", reloadInvFromStart);
  document.getElementById("invSearch").addEventListener("input", debounce(reloadInvFromStart, 200));
  document.getElementById("invPrevBtn").addEventListener("click", () => {
    state.invOffset = Math.max(0, state.invOffset - state.invLimit);
    loadInventory();
  });
  document.getElementById("invNextBtn").addEventListener("click", () => {
    state.invOffset += state.invLimit;
    loadInventory();
  });
  document.getElementById("invForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = Object.fromEntries(new FormData(e.target).entries());
    payload.unit_price = Number(payload.unit_price);
    payload.qty = Number(payload.qty);
    try {
      await api("/api/inventory/receivings", { method: "POST", body: JSON.stringify(payload) });
      toast(`Penerimaan barang PO ${payload.doc_no} tersimpan.`);
      e.target.reset();
      state.invOffset = 0;
      await Promise.all([loadMaster(), loadInventory()]);
    } catch (err) {
      toast(err.message, true);
    }
  });

  // REA
  document.getElementById("reaTableSearch").addEventListener("input", debounce(loadRea, 200));

  // Owner Data & Modern API v1
  document.getElementById("btnCloudTest").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "Menguji Cloud...";
    const outPre = document.getElementById("ownerCloudNotice");
    try {
      const res = await api(`${state.apiPrefix}/cloud/test`, { method: "POST", body: JSON.stringify({}) });
      outPre.textContent = JSON.stringify(res.data, null, 2);
      outPre.classList.remove("hidden");
      toast(`Koneksi VHP Cloud baca-saja berhasil (${res.data.operator_verified?.username || "terverifikasi"}).`);
      await loadOwnerView();
    } catch (err) {
      outPre.textContent = err.message;
      outPre.classList.remove("hidden");
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });
  document.getElementById("btnCloudSync").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const orig = btn.textContent;
    btn.textContent = "Menyinkronkan Cloud...";
    const outPre = document.getElementById("ownerCloudNotice");
    try {
      const res = await api(`${state.apiPrefix}/cloud/sync`, { method: "POST", body: JSON.stringify({}) });
      outPre.textContent = JSON.stringify(res.data, null, 2);
      outPre.classList.remove("hidden");
      toast("Sinkronisasi VHP Cloud baca-saja selesai.");
      state.activeDrrSnapshotId = null;
      await Promise.all([loadOwnerView(), loadMaster()]);
    } catch (err) {
      outPre.textContent = err.message;
      outPre.classList.remove("hidden");
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = orig;
    }
  });
  document.getElementById("btnOwnerSync").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const origText = btn.textContent;
    btn.textContent = "Menyinkronkan...";
    try {
      const res = await api(`${state.apiPrefix}/owner/sync`, { method: "POST", body: JSON.stringify({}) });
      toast(`Sinkron ulang baca-saja selesai (${res.data.counts.pos_transactions} baris POS, ${res.data.counts.inv_receivings} receiving).`);
      state.activeDrrSnapshotId = null;
      await Promise.all([loadOwnerView(), loadMaster()]);
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
      btn.textContent = origText;
    }
  });
  document.getElementById("ownerTableSearch").addEventListener(
    "input",
    debounce(() => {
      state.ownerOffset = 0;
      if (state.ownerActiveTable) loadOwnerDatasetRows(state.ownerActiveTable);
    }, 200)
  );
  document.getElementById("ownerPrevBtn").addEventListener("click", () => {
    state.ownerOffset = Math.max(0, state.ownerOffset - state.ownerLimit);
    if (state.ownerActiveTable) loadOwnerDatasetRows(state.ownerActiveTable);
  });
  document.getElementById("ownerNextBtn").addEventListener("click", () => {
    state.ownerOffset += state.ownerLimit;
    if (state.ownerActiveTable) loadOwnerDatasetRows(state.ownerActiveTable);
  });
  document.getElementById("ownerLnlSearch").addEventListener(
    "input",
    debounce(() => {
      state.ownerLnlOffset = 0;
      loadOwnerLnlTemplates();
    }, 200)
  );
  document.getElementById("ownerLnlPrevBtn").addEventListener("click", () => {
    state.ownerLnlOffset = Math.max(0, state.ownerLnlOffset - state.ownerLnlLimit);
    loadOwnerLnlTemplates();
  });
  document.getElementById("ownerLnlNextBtn").addEventListener("click", () => {
    state.ownerLnlOffset += state.ownerLnlLimit;
    loadOwnerLnlTemplates();
  });
}

/* --------------------------------------------------------- Owner Data & API v1 */
async function discoverApiPrefix() {
  try {
    const h = await api("/health");
    if (h && typeof h.api_prefix === "string" && h.api_prefix.startsWith("/")) {
      state.apiPrefix = h.api_prefix.replace(/\/+$/, "") || "/api/v1";
    }
  } catch {
    state.apiPrefix = "/api/v1";
  }
}

async function loadOwnerAccessBanner() {
  try {
    const res = await api(`${state.apiPrefix}/owner/access`);
    state.ownerAccess = res.data;
    const pill = document.getElementById("sidebarModePill");
    if (pill) {
      pill.textContent = res.data.auth_required
        ? `Mode API Key (${res.data.config.host}:${res.data.config.port})`
        : `Owner Lokal (Tanpa Login · ${res.data.config.host}:${res.data.config.port})`;
    }
    const piiToggle = document.getElementById("posRevealPii");
    if (piiToggle && res.data.owner_reveal_pii) {
      piiToggle.checked = true;
    }
  } catch (err) {
    toast(`Status owner gagal dimuat: ${err.message}`, true);
  }
}

async function loadOwnerView() {
  try {
    const p = state.apiPrefix;
    const [accRes, dsRes, profRes, cloudRes] = await Promise.all([
      api(`${p}/owner/access`),
      api(`${p}/owner/datasets`),
      api(`${p}/owner/config-profiles?include_raw=false`),
      api(`${p}/cloud/status?probe=true`),
    ]);
    const acc = accRes.data;
    const cloud = cloudRes.data;
    state.ownerAccess = acc;
    document.getElementById("ownerBoundaryNotice").textContent = acc.data_boundary;
    document.getElementById("ownerEnvPath").textContent = acc.config.env_file
      ? `Berkas .env aktif: ${acc.config.env_file}`
      : "Memakai konfigurasi bawaan lingkungan";

    document.getElementById("ownerKpis").innerHTML = [
      { label: "Total Tabel Lokal", val: fmtIdr(acc.dataset_summary.total_tables), note: `${acc.dataset_summary.populated_tables} tabel terisi data asli` },
      { label: "Total Baris Data Asli", val: fmtIdr(acc.dataset_summary.total_rows), note: "0 data dummy (100% salinan VHP)" },
      { label: "VHP Cloud Read-Only", val: cloud.ready_for_live_queries ? "SIAP LIVE" : (cloud.tcp_probe?.reachable ? "TCP OK · BUTUH JAR/AKUN" : "OFFLINE"), note: `${cloud.target.appserver_url} (${cloud.readonly_allowlist.total_procedures} prosedur read-*bl.p)` },
      { label: "Keamanan Sumber", val: "100% BACA-SAJA", note: "Windows lokal & VHP Cloud dilindungi dari tulis/hapus" },
    ]
      .map(
        (k) =>
          `<div class="kpi-box"><div class="kpi-label">${esc(k.label)}</div><div class="kpi-value">${esc(
            k.val
          )}</div><div class="kpi-note">${esc(k.note)}</div></div>`
      )
      .join("");

    document.getElementById("ownerCloudMeta").textContent =
      `Target: ${cloud.target.appserver_url} (${cloud.target.session_model}) · ` +
      `Allowlist baca-saja: ${cloud.readonly_allowlist.total_procedures} prosedur read-*bl.p ` +
      `(${cloud.readonly_allowlist.rcode_verified_procedures ?? cloud.readonly_allowlist.total_procedures} r-code terverifikasi, ` +
      `${cloud.readonly_allowlist.verified_core_procedures} inti).`;
    const cloudRows = [
      ["Jangkauan TCP AppServer", cloud.tcp_probe?.reachable ? `TERJANGKAU (${cloud.tcp_probe.latency_ms} ms)` : `GAGAL (${cloud.tcp_probe?.error || "-"})`],
      ["OpenJDK (java / javac)", cloud.java_toolchain?.java_available ? (cloud.java_toolchain.java_version || "TERPASANG") : "BELUM TERPASANG"],
      ["Runtime OpenClient (o4glrt.jar)", cloud.openedge_runtime?.o4glrt_jar_present ? `TERSEDIA (${cloud.openedge_runtime.detected_jars.join(", ")})` : `BELUM DISALIN ke ${cloud.openedge_runtime?.runtime_dir}`],
      ["Akun VHP Pemilik (.env)", cloud.credentials?.credentials_ready ? "TERKONFIGURASI (password tersembunyi)" : "BELUM DIISI (VHP_CLOUD_USERNAME + VHP_CLOUD_PASSWORD)"],
      ["Kebijakan Cloud", cloud.readonly_allowlist?.policy || "STRICT_ALLOWLIST_READ_ONLY"],
    ];
    document.getElementById("ownerCloudStatusBody").innerHTML = cloudRows
      .map(([k, v]) => `<tr><td><strong>${esc(k)}</strong></td><td class="mono">${esc(v)}</td></tr>`)
      .join("");
    const cloudPre = document.getElementById("ownerCloudNotice");
    if (cloud.missing_requirements && cloud.missing_requirements.length) {
      cloudPre.textContent = "Langkah melengkapi koneksi live baca-saja:\n- " + cloud.missing_requirements.join("\n- ");
      cloudPre.classList.remove("hidden");
    } else {
      cloudPre.classList.add("hidden");
    }

    const cfgRows = [
      ["VHP_API_BASE_URL", acc.config.api_base_url],
      ["VHP_API_PREFIX", acc.config.api_prefix],
      ["VHP_API_V1_URL", acc.config.api_v1_url],
      ["VHP_API_OPENAPI_URL", acc.config.api_openapi_url],
      ["VHP_API_DOCS_URL", acc.config.api_docs_url],
      ["VHP_API_OWNER_CATALOG_URL", acc.config.api_owner_catalog_url],
      ["VHP_API_CLOUD_STATUS_URL", acc.config.api_cloud_status_url],
      ["VHP_API_CLOUD_PROCEDURES_URL", acc.config.api_cloud_procedures_url],
      ["VHP_API_CLOUD_TEST_URL", acc.config.api_cloud_test_url],
      ["VHP_API_CLOUD_QUERY_URL", acc.config.api_cloud_query_url],
      ["VHP_API_CLOUD_SYNC_URL", acc.config.api_cloud_sync_url],
      ["VHP_CLOUD_APPSERVER_URL", acc.config.cloud_appserver_url],
      ["VHP_CLOUD_READONLY", String(acc.config.cloud_readonly)],
      ["VHP_LINUX_DB_PATH", acc.config.db_path],
      ["VHP_SOURCE_DIR", acc.config.vhp_source_dir],
      ["VHP_ACCESS_MODE / VHP_AUTH_REQUIRED", `${acc.config.access_mode} / auth_required=${acc.config.auth_required}`],
      ["VHP_OWNER_REVEAL_PII", String(acc.config.owner_reveal_pii)],
      ["VHP_DATA_MODE", acc.config.data_mode],
    ];
    document.getElementById("ownerConfigBody").innerHTML = cfgRows
      .map(([k, v]) => `<tr><td class="mono"><strong>${esc(k)}</strong></td><td class="mono">${esc(v)}</td></tr>`)
      .join("");

    const dsBody = document.getElementById("ownerDatasetsBody");
    dsBody.innerHTML = dsRes.data
      .map(
        (d) => `<tr>
          <td class="mono"><strong>${esc(d.table_name)}</strong></td>
          <td>${esc(d.description)}</td>
          <td class="panel-sub">${esc(d.origin)}</td>
          <td class="num">${fmtIdr(d.row_count)}</td>
          <td class="num">${d.column_count}</td>
          <td>
            <div class="toolbar">
              <button type="button" class="btn btn-primary btn-sm" data-open-ds="${esc(d.table_name)}">Lihat</button>
              <a class="btn btn-secondary btn-sm btn-link" href="${esc(p)}/owner/datasets/${encodeURIComponent(d.table_name)}/export?format=json" target="_blank">JSON</a>
              <a class="btn btn-secondary btn-sm btn-link" href="${esc(p)}/owner/datasets/${encodeURIComponent(d.table_name)}/export?format=csv" target="_blank">CSV</a>
            </div>
          </td>
        </tr>`
      )
      .join("");

    dsBody.querySelectorAll("button[data-open-ds]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.ownerActiveTable = btn.dataset.openDs;
        state.ownerOffset = 0;
        document.getElementById("ownerTableSearch").value = "";
        loadOwnerDatasetRows(state.ownerActiveTable);
      });
    });

    const profBody = document.getElementById("ownerProfilesBody");
    profBody.innerHTML = profRes.data
      .map(
        (pItem) => `<tr>
          <td class="mono"><strong>${esc(pItem.name)}</strong></td>
          <td>${esc(pItem.kind)}</td>
          <td class="mono">${esc(pItem.relative_path)}</td>
          <td><button type="button" class="btn btn-secondary btn-sm" data-open-prof="${esc(pItem.name)}">Buka Isi</button></td>
        </tr>`
      )
      .join("");
    profBody.querySelectorAll("button[data-open-prof]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const detail = await api(`${state.apiPrefix}/owner/config-profiles/${encodeURIComponent(btn.dataset.openProf)}`);
          const pre = document.getElementById("ownerProfileRaw");
          pre.textContent = detail.data.raw_content || "";
          pre.classList.remove("hidden");
        } catch (err) {
          toast(err.message, true);
        }
      });
    });

    await loadOwnerLnlTemplates();
    if (!state.ownerActiveTable && dsRes.data.length) {
      const hasPos = dsRes.data.some((d) => d.table_name === "pos_transactions");
      state.ownerActiveTable = hasPos ? "pos_transactions" : dsRes.data[0].table_name;
    }
    if (state.ownerActiveTable) {
      await loadOwnerDatasetRows(state.ownerActiveTable);
    }
  } catch (err) {
    toast(err.message, true);
  }
}

async function loadOwnerDatasetRows(tableName) {
  const reqId = ++state.ownerReqSeq;
  try {
    const qs = new URLSearchParams({
      search: document.getElementById("ownerTableSearch").value,
      limit: String(state.ownerLimit),
      offset: String(state.ownerOffset),
    });
    const res = await api(`${state.apiPrefix}/owner/datasets/${encodeURIComponent(tableName)}?${qs.toString()}`);
    if (reqId !== state.ownerReqSeq) return;

    const meta = res.meta;
    document.getElementById("ownerViewerTitle").textContent = `Tabel: ${meta.table_name} (${fmtIdr(meta.total)} baris)`;
    document.getElementById("ownerViewerMeta").textContent = `${meta.description} · Sumber: ${meta.origin}`;

    const cols = meta.columns.map((c) => c.name);
    document.getElementById("ownerViewerHead").innerHTML = `<tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr>`;
    document.getElementById("ownerViewerBody").innerHTML = res.data.length
      ? res.data
          .map(
            (row) => `<tr>${cols.map((c) => `<td class="mono">${esc(row[c] ?? "")}</td>`).join("")}</tr>`
          )
          .join("")
      : `<tr><td colspan="${Math.max(cols.length, 1)}" class="panel-sub">Tidak ada baris yang cocok.</td></tr>`;

    const startIdx = meta.total > 0 ? meta.offset + 1 : 0;
    const endIdx = Math.min(meta.offset + meta.count, meta.total);
    document.getElementById("ownerViewerPageInfo").textContent =
      `Menampilkan ${fmtIdr(startIdx)}–${fmtIdr(endIdx)} dari ${fmtIdr(meta.total)} baris`;
    document.getElementById("ownerPrevBtn").disabled = meta.offset <= 0;
    document.getElementById("ownerNextBtn").disabled = !meta.has_more;
  } catch (err) {
    toast(err.message, true);
  }
}

async function loadOwnerLnlTemplates() {
  const reqId = ++state.ownerLnlReqSeq;
  try {
    const qs = new URLSearchParams({
      search: document.getElementById("ownerLnlSearch").value,
      limit: String(state.ownerLnlLimit),
      offset: String(state.ownerLnlOffset),
    });
    const res = await api(`${state.apiPrefix}/owner/lnl-templates?${qs.toString()}`);
    if (reqId !== state.ownerLnlReqSeq) return;

    const meta = res.meta;
    document.getElementById("ownerLnlHeading").textContent = `Katalog Templat Laporan LNL/ (${fmtIdr(meta.total)})`;
    document.getElementById("ownerLnlBody").innerHTML = res.data.length
      ? res.data
          .map(
            (t) => `<tr>
              <td class="mono">${esc(t.filename)}</td>
              <td>${esc(t.category)}</td>
              <td class="mono">${esc(t.extension)}</td>
              <td class="num">${fmtIdr(t.size_bytes)} B</td>
            </tr>`
          )
          .join("")
      : `<tr><td colspan="4" class="panel-sub">Tidak ada templat yang cocok.</td></tr>`;

    const startIdx = meta.total > 0 ? meta.offset + 1 : 0;
    const endIdx = Math.min(meta.offset + meta.count, meta.total);
    document.getElementById("ownerLnlPageInfo").textContent =
      `Menampilkan ${fmtIdr(startIdx)}–${fmtIdr(endIdx)} dari ${fmtIdr(meta.total)} templat`;
    document.getElementById("ownerLnlPrevBtn").disabled = meta.offset <= 0;
    document.getElementById("ownerLnlNextBtn").disabled = !meta.has_more;
  } catch (err) {
    toast(err.message, true);
  }
}

async function boot() {
  bindEvents();
  await discoverApiPrefix();
  await loadOwnerAccessBanner();
  await loadMaster();
  await loadDashboard();
  setDefaultReservationDates();
}

boot();

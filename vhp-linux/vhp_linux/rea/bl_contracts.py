"""Ekstraktor kontrak prosedur baca-saja (read-*bl.p) dari vhplib/BL/vhpbl.pl.

Membaca TOC biner Progress .pl serta segmen biner r-code OpenEdge 10.2B
(daftar berantai parameter pada base+68, deskriptor temp-table 0x81000000
dengan pengurutan field menurut rpos, dan blok string TXS) secara 100%
baca-saja untuk membentuk katalog 1:1 dan allowlist ketat 139 prosedur
AppServer yang aman dipanggil terhadap VHP Cloud (54.151.254.231:3101).
"""

from __future__ import annotations

import re
import struct
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .vhplib_graph import read_pl_toc_entries

RCODE_MAGIC_V10 = b"\x09\xd3\xce\x56"
TOKEN_RE = re.compile(rb"[A-Za-z][A-Za-z0-9_-]{1,40}")
READONLY_PROC_RE = re.compile(r"^read-[a-z0-9][a-z0-9_-]*bl\.p$")

# 6 prosedur berawalan read- yang terbukti melakukan CREATE/ASSIGN/DELETE/EXCLUSIVE-LOCK pada DB Cloud
# dari audit biner r-code OpenEdge 10.2B (flag tabel DB 0x304/0x08000000, NEXT-VALUE(seq_texts),
# opcode DELETE 0x3a, opcode ASSIGN 0x56, atau subcall Night Audit tulis).
# Seluruhnya tetap dicatat pada katalog REA/MCP dengan live_execution_allowed=False agar AI mengetahui batasnya,
# tetapi DIBLOKIR KERAS pada lapis Python dan Java sebelum membuka koneksi AppServer.
BLOCKED_WRITE_RISK_READ_PROCEDURES: dict[str, str] = {
    "read-checklistbl.p": (
        "DIBLOKIR KERAS (risiko tulis Cloud): biner r-code memiliki 21 INPUT TEMP-TABLE, 0 OUTPUT, dan 21 tabel DB "
        "berflag CREATE 0x304; dipanggil vhpC1ui.pl:read-checklistui.r untuk membuat master hotel di DB Cloud."
    ),
    "read-onlinetaxbl.p": (
        "DIBLOKIR KERAS (risiko tulis Cloud): membuka nbuff (nitehist) dengan flag EXCLUSIVE-LOCK 0x08000000, "
        "memiliki opcode ASSIGN (L35), dan memanggil nt-onlinetax.p yang menulis nitehist serta DPPBRI.LOG."
    ),
    "read-bill-line1bl.p": (
        "DIBLOKIR KERAS (risiko tulis Cloud): biner r-code membuka tabel DB sourcetext & desttext dengan flag "
        "CREATE 0x304, memanggil TRANSLATEEXTENDED dengan NEXT-VALUE(seq_texts), dan ASSIGN (L73, L87). "
        "Gunakan read-bill-linebl.p yang 100% baca-saja (tx=0)."
    ),
    "read-mc1-btn-exitbl.p": (
        "DIBLOKIR KERAS (risiko tulis Cloud): biner r-code membuka tabel DB sourcetext & desttext dengan flag "
        "CREATE 0x304, memanggil TRANSLATEEXTENDED dengan NEXT-VALUE(seq_texts), dan ASSIGN (L62, L76)."
    ),
    "read-countersbl.p": (
        "DIBLOKIR KERAS (risiko tulis Cloud): biner r-code membuka tabel DB counters dengan flag EXCLUSIVE-LOCK "
        "0x08000000 dan mengeksekusi ASSIGN (L22) pada case-type=2 untuk menaikkan nilai counter di DB Cloud."
    ),
    "read-akt-custbl.p": (
        "DIBLOKIR KERAS (risiko tulis Cloud): biner r-code membuka tabel DB akt-cust dengan EXCLUSIVE-LOCK (L22) "
        "dan mengeksekusi opcode DELETE (0x3a, L26) pada case-type=2 yang menghapus record akt-cust di DB Cloud."
    ),
}

# Cabang case-type baca-saja per prosedur (enforced di Python & Java sebelum koneksi AppServer).
# Pada read-gl-acctbl.r: case-type 1..7 adalah NO-LOCK -> BUFFER-COPY ke t-gl-acct, sedangkan case-type=8
# (BLK L85..89) mengeksekusi opcode DELETE (0x3a, L88) pada gl-acct!
ALLOWED_CASE_TYPES_BY_PROCEDURE: dict[str, frozenset[int]] = {
    "read-gl-acctbl.p": frozenset({1, 2, 3, 4, 5, 6, 7}),
}
CASE_TYPE_SAFETY_NOTES: dict[str, str] = {
    "read-gl-acctbl.p": (
        "TERBATAS BACA-SAJA (case-type 1..7 saja): cabang case-type=8 pada biner r-code mengeksekusi "
        "DELETE gl-acct (L88) dan DIBLOKIR KERAS di Python & Java."
    ),
}

# Prosedur laporan & dump master baca-saja non-read-* yang telah diaudit penuh dari biner r-code OpenEdge 10.2B
# (seluruh tabel DB berflag NO-LOCK 0x300 / buffer baca, 0 blok transaksi, 0 opcode DELETE/ASSIGN,
# 0 subcall tulis, 0 INPUT TEMP-TABLE, tanpa loose override .r) dan ditegakkan identik di Python serta Java.
# CATATAN PENTING: load-h-artikel1bl.p DILARANG KERAS masuk allowlist karena loose override BL/load-h-artikel1bl.r
# memiliki 1 blok transaksi dengan opcode DELETE.
EXTRA_VERIFIED_READONLY_PROCEDURES: frozenset[str] = frozenset(
    {
        "stock-inlistbl.p",
        "stock-outlist-btn-gobl.p",
        "stock-translist-btn-gobl.p",
        "dump-gl-acctbl.p",
        "dump-l-lagerbl.p",
        "dump-l-untergrupbl.p",
        "dump-h-artikelbl.p",
        "dump-wgrpdepbl.p",
        "dump-h-rezeptbl.p",
        "dump-h-rezlinbl.p",
        "prepare-recipe-listbl.p",
        "dump-l-bestandbl.p",
        "dump-l-opbl.p",
        "dump-l-besthisbl.p",
        "dump-l-ophisbl.p",
        "stock-houtgoing-btn-gobl.p",
        "prepare-sall-onhandhisbl.p",
        "sall-onhandhis-btn-gobl.p",
        "cr-matreconhisbl.p",
    }
)

EXTRA_READONLY_PROCEDURE_SPECS: dict[str, dict[str, Any]] = {
    "stock-inlistbl.p": {
        "domain": "Inventory & Purchasing",
        "sync_target": "inv_receivings",
        "params": [
            {"name": "from-date", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "to-date", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "from-lager", "mode": "INPUT", "type": "INTEGER", "default": 1},
            {"name": "to-lager", "mode": "INPUT", "type": "INTEGER", "default": 999},
            {"name": "from-art", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "to-art", "mode": "INPUT", "type": "INTEGER", "default": 999999999},
            {"name": "user-init", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "stockin-list", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "stockin-list"},
        ],
        "tt_columns": {
            "stockin-list": [
                {"name": "dDate", "type": "DATE", "extent": 0},
                {"name": "iSt", "type": "INTEGER", "extent": 0},
                {"name": "sDocument", "type": "CHARACTER", "extent": 0},
                {"name": "iArticle", "type": "INTEGER", "extent": 0},
                {"name": "sDesc", "type": "CHARACTER", "extent": 0},
                {"name": "dQuantity", "type": "DECIMAL", "extent": 0},
                {"name": "sAmount", "type": "CHARACTER", "extent": 0},
                {"name": "sSupplier", "type": "CHARACTER", "extent": 0},
                {"name": "sDelNote", "type": "CHARACTER", "extent": 0},
                {"name": "sNote", "type": "CHARACTER", "extent": 0},
                {"name": "iMark", "type": "INTEGER", "extent": 0},
                {"name": "ID", "type": "CHARACTER", "extent": 0},
            ]
        },
    },
    "stock-outlist-btn-gobl.p": {
        "domain": "Inventory & Costing",
        "sync_target": "inv_outgoing_cost",
        "params": [
            {"name": "trans-code", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "from-grp", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "mi-alloc", "mode": "INPUT", "type": "LOGICAL", "default": False},
            {"name": "mi-article", "mode": "INPUT", "type": "LOGICAL", "default": False},
            {"name": "mi-docu", "mode": "INPUT", "type": "LOGICAL", "default": False},
            {"name": "mi-date", "mode": "INPUT", "type": "LOGICAL", "default": False},
            {"name": "mattype", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "from-lager", "mode": "INPUT", "type": "INTEGER", "default": 1},
            {"name": "to-lager", "mode": "INPUT", "type": "INTEGER", "default": 999},
            {"name": "from-date", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "to-date", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "from-art", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "to-art", "mode": "INPUT", "type": "INTEGER", "default": 999999999},
            {"name": "show-price", "mode": "INPUT", "type": "LOGICAL", "default": True},
            {"name": "cost-acct", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "deptNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "it-exist", "mode": "OUTPUT", "type": "LOGICAL"},
            {"name": "tot-anz", "mode": "OUTPUT", "type": "DECIMAL"},
            {"name": "tot-amount", "mode": "OUTPUT", "type": "DECIMAL"},
            {"name": "str-list", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "str-list"},
        ],
        "tt_columns": {
            "str-list": [
                {"name": "billdate", "type": "DATE", "extent": 0},
                {"name": "fibu", "type": "CHARACTER", "extent": 0},
                {"name": "other-fibu", "type": "LOGICAL", "extent": 0},
                {"name": "op-recid", "type": "INTEGER", "extent": 0},
                {"name": "lscheinnr", "type": "CHARACTER", "extent": 0},
                {"name": "s", "type": "CHARACTER", "extent": 0},
                {"name": "ID", "type": "CHARACTER", "extent": 0},
            ]
        },
    },
    "stock-translist-btn-gobl.p": {
        "domain": "Inventory & Costing",
        "sync_target": "inv_store_transfers",
        "params": [
            {"name": "main-grp", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "sorttype", "mode": "INPUT", "type": "INTEGER", "default": 1},
            {"name": "mattype", "mode": "INPUT", "type": "INTEGER", "default": 1},
            {"name": "from-lager", "mode": "INPUT", "type": "INTEGER", "default": 1},
            {"name": "to-lager", "mode": "INPUT", "type": "INTEGER", "default": 99},
            {"name": "from-art", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "to-art", "mode": "INPUT", "type": "INTEGER", "default": 999999999},
            {"name": "from-date", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "to-date", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "t-list", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "t-list"},
        ],
        "tt_columns": {
            "t-list": [
                {"name": "nr", "type": "INTEGER", "extent": 0},
                {"name": "f-lager", "type": "INTEGER", "extent": 0},
                {"name": "t-lager", "type": "INTEGER", "extent": 0},
                {"name": "f-bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "t-bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "artnr", "type": "CHARACTER", "extent": 0},
                {"name": "subgr", "type": "INTEGER", "extent": 0},
                {"name": "sub-bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "qty", "type": "DECIMAL", "extent": 0},
                {"name": "val", "type": "DECIMAL", "extent": 0},
                {"name": "t-qty", "type": "DECIMAL", "extent": 0},
                {"name": "t-val", "type": "DECIMAL", "extent": 0},
            ]
        },
    },
    "dump-gl-acctbl.p": {
        "domain": "General Ledger & P&L",
        "sync_target": "gl_accounts_full",
        "params": [
            {"name": "t-gl-acct", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "gl-acct"},
        ],
        "tt_columns": {
            "t-gl-acct": [
                {"name": "fibukonto", "type": "CHARACTER", "extent": 0},
                {"name": "main-nr", "type": "INTEGER", "extent": 0},
                {"name": "bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "b-flag", "type": "LOGICAL", "extent": 0},
                {"name": "acc-type", "type": "INTEGER", "extent": 0},
                {"name": "bemerk", "type": "CHARACTER", "extent": 0},
                {"name": "actual", "type": "DECIMAL", "extent": 12},
                {"name": "modifiable", "type": "LOGICAL", "extent": 0},
                {"name": "fs-type", "type": "INTEGER", "extent": 0},
                {"name": "last-yr", "type": "DECIMAL", "extent": 12},
                {"name": "budget", "type": "DECIMAL", "extent": 12},
                {"name": "deptnr", "type": "INTEGER", "extent": 0},
                {"name": "activeflag", "type": "LOGICAL", "extent": 0},
                {"name": "userinit", "type": "CHARACTER", "extent": 0},
                {"name": "chginit", "type": "CHARACTER", "extent": 0},
                {"name": "c-date", "type": "DATE", "extent": 0},
                {"name": "m-date", "type": "DATE", "extent": 0},
                {"name": "ly-budget", "type": "DECIMAL", "extent": 12},
                {"name": "debit", "type": "DECIMAL", "extent": 12},
                {"name": "credit", "type": "DECIMAL", "extent": 12},
            ]
        },
    },
    "dump-l-lagerbl.p": {
        "domain": "Inventory & Purchasing",
        "sync_target": "inv_stores",
        "params": [
            {"name": "t-l-lager", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "l-lager"},
        ],
        "tt_columns": {
            "t-l-lager": [
                {"name": "bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "lager-nr", "type": "INTEGER", "extent": 0},
                {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
            ]
        },
    },
    "dump-l-untergrupbl.p": {
        "domain": "Inventory & Purchasing",
        "sync_target": "inv_articles",
        "params": [
            {"name": "t-l-untergrup", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "l-untergrup"},
        ],
        "tt_columns": {
            "t-l-untergrup": [
                {"name": "zwkum", "type": "INTEGER", "extent": 0},
                {"name": "bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "fibukonto", "type": "CHARACTER", "extent": 0},
                {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
            ]
        },
    },
    "dump-h-artikelbl.p": {
        "domain": "POS & Outlet",
        "sync_target": "pos_articles",
        "params": [
            {"name": "t-h-artikel", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "h-artikel"},
        ],
        "tt_columns": {
            "t-h-artikel": [
                {"name": "departement", "type": "INTEGER", "extent": 0},
                {"name": "artnr", "type": "INTEGER", "extent": 0},
                {"name": "bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "zwkum", "type": "INTEGER", "extent": 0},
                {"name": "endkum", "type": "INTEGER", "extent": 0},
                {"name": "epreis1", "type": "DECIMAL", "extent": 0},
                {"name": "artart", "type": "INTEGER", "extent": 0},
                {"name": "autosaldo", "type": "LOGICAL", "extent": 0},
                {"name": "bezaendern", "type": "LOGICAL", "extent": 0},
                {"name": "mwst-code", "type": "INTEGER", "extent": 0},
                {"name": "prozent", "type": "DECIMAL", "extent": 0},
                {"name": "epreis2", "type": "DECIMAL", "extent": 0},
                {"name": "lagernr", "type": "INTEGER", "extent": 0},
                {"name": "abbuchung", "type": "INTEGER", "extent": 0},
                {"name": "bondruckernr", "type": "INTEGER", "extent": 4},
                {"name": "aenderwunsch", "type": "LOGICAL", "extent": 0},
                {"name": "artnrfront", "type": "INTEGER", "extent": 0},
                {"name": "artnrlager", "type": "INTEGER", "extent": 0},
                {"name": "artnrrezept", "type": "INTEGER", "extent": 0},
                {"name": "gang", "type": "INTEGER", "extent": 0},
                {"name": "service-code", "type": "INTEGER", "extent": 0},
                {"name": "activeflag", "type": "LOGICAL", "extent": 0},
                {"name": "s-gueltig", "type": "DATE", "extent": 0},
                {"name": "e-gueltig", "type": "DATE", "extent": 0},
                {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
            ]
        },
    },
    "dump-wgrpdepbl.p": {
        "domain": "POS & Outlet",
        "sync_target": "pos_articles",
        "params": [
            {"name": "t-wgrpdep", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "wgrpdep"},
        ],
        "tt_columns": {
            "t-wgrpdep": [
                {"name": "zknr", "type": "INTEGER", "extent": 0},
                {"name": "bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "fibukonto", "type": "CHARACTER", "extent": 0},
                {"name": "departement", "type": "INTEGER", "extent": 0},
                {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
            ]
        },
    },
    "dump-h-rezeptbl.p": {
        "domain": "POS & Outlet",
        "sync_target": "pos_recipes",
        "params": [
            {"name": "t-h-rezept", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "h-rezept"},
        ],
        "tt_columns": {
            "t-h-rezept": [
                {"name": "artnrrezept", "type": "INTEGER", "extent": 0},
                {"name": "bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "kategorie", "type": "INTEGER", "extent": 0},
                {"name": "datumanlage", "type": "DATE", "extent": 0},
                {"name": "datummod", "type": "DATE", "extent": 0},
                {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
                {"name": "portion", "type": "INTEGER", "extent": 0},
            ]
        },
    },
    "dump-h-rezlinbl.p": {
        "domain": "POS & Outlet",
        "sync_target": "pos_recipes",
        "params": [
            {"name": "t-h-rezlin", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "h-rezlin"},
        ],
        "tt_columns": {
            "t-h-rezlin": [
                {"name": "artnrrezept", "type": "INTEGER", "extent": 0},
                {"name": "artnrlager", "type": "INTEGER", "extent": 0},
                {"name": "menge", "type": "DECIMAL", "extent": 0},
                {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
                {"name": "recipe-flag", "type": "LOGICAL", "extent": 0},
                {"name": "lostfact", "type": "DECIMAL", "extent": 0},
            ]
        },
    },
    "prepare-recipe-listbl.p": {
        "domain": "POS & Outlet",
        "sync_target": "pos_recipes",
        "params": [
            {"name": "cost-list", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "cost-list"},
            {"name": "t-h-rezept", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "h-rezept"},
        ],
        "tt_columns": {
            "cost-list": [
                {"name": "artnrrezept", "type": "INTEGER", "extent": 0},
                {"name": "cost", "type": "DECIMAL", "extent": 0},
            ],
            "t-h-rezept": [
                {"name": "artnrrezept", "type": "INTEGER", "extent": 0},
                {"name": "bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "kategorie", "type": "INTEGER", "extent": 0},
                {"name": "datumanlage", "type": "DATE", "extent": 0},
                {"name": "datummod", "type": "DATE", "extent": 0},
                {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
                {"name": "portion", "type": "INTEGER", "extent": 0},
            ],
        },
    },
    "dump-l-bestandbl.p": {
        "domain": "Inventory & Purchasing",
        "sync_target": "inv_stock_balances",
        "params": [
            {"name": "t-l-bestand", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "l-bestand"},
        ],
        "tt_columns": {
            "t-l-bestand": [
                {"name": "anf-best-dat", "type": "DATE", "extent": 0},
                {"name": "artnr", "type": "INTEGER", "extent": 0},
                {"name": "lager-nr", "type": "INTEGER", "extent": 0},
                {"name": "anz-anf-best", "type": "DECIMAL", "extent": 0},
                {"name": "val-anf-best", "type": "DECIMAL", "extent": 0},
                {"name": "anz-eingang", "type": "DECIMAL", "extent": 0},
                {"name": "wert-eingang", "type": "DECIMAL", "extent": 0},
                {"name": "anz-ausgang", "type": "DECIMAL", "extent": 0},
                {"name": "wert-ausgang", "type": "DECIMAL", "extent": 0},
                {"name": "kumrezept", "type": "DECIMAL", "extent": 0},
                {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
            ]
        },
    },
    "dump-l-opbl.p": {
        "domain": "Inventory & Purchasing",
        "sync_target": "inv_stock_operations",
        "params": [
            {"name": "t-l-op", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "l-op"},
        ],
        "tt_columns": {
            "t-l-op": [
                {"name": "artnr", "type": "INTEGER", "extent": 0},
                {"name": "datum", "type": "DATE", "extent": 0},
                {"name": "zeit", "type": "INTEGER", "extent": 0},
                {"name": "lief-nr", "type": "INTEGER", "extent": 0},
                {"name": "lager-nr", "type": "INTEGER", "extent": 0},
                {"name": "anzahl", "type": "DECIMAL", "extent": 0},
                {"name": "einzelpreis", "type": "DECIMAL", "extent": 0},
                {"name": "warenwert", "type": "DECIMAL", "extent": 0},
                {"name": "op-art", "type": "INTEGER", "extent": 0},
                {"name": "herkunftflag", "type": "INTEGER", "extent": 0},
                {"name": "loeschflag", "type": "INTEGER", "extent": 0},
                {"name": "fuellflag", "type": "INTEGER", "extent": 0},
                {"name": "reorgflag", "type": "INTEGER", "extent": 0},
                {"name": "rueckgabegrund", "type": "INTEGER", "extent": 0},
                {"name": "flag", "type": "LOGICAL", "extent": 0},
                {"name": "stornogrund", "type": "CHARACTER", "extent": 0},
                {"name": "docu-nr", "type": "CHARACTER", "extent": 0},
                {"name": "lscheinnr", "type": "CHARACTER", "extent": 0},
                {"name": "pos", "type": "INTEGER", "extent": 0},
                {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
                {"name": "deci1", "type": "DECIMAL", "extent": 4},
            ]
        },
    },
    "dump-l-besthisbl.p": {
        "domain": "Inventory & Purchasing",
        "sync_target": "inv_stock_balances_history",
        "params": [
            {"name": "t-l-besthis", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "l-besthis"},
        ],
        "tt_columns": {
            "t-l-besthis": [
                {"name": "artnr", "type": "INTEGER", "extent": 0},
                {"name": "lager-nr", "type": "INTEGER", "extent": 0},
                {"name": "anf-best-dat", "type": "DATE", "extent": 0},
                {"name": "anz-anf-best", "type": "DECIMAL", "extent": 0},
                {"name": "val-anf-best", "type": "DECIMAL", "extent": 0},
                {"name": "anz-eingang", "type": "DECIMAL", "extent": 0},
                {"name": "wert-eingang", "type": "DECIMAL", "extent": 0},
                {"name": "anz-ausgang", "type": "DECIMAL", "extent": 0},
                {"name": "wert-ausgang", "type": "DECIMAL", "extent": 0},
                {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
            ]
        },
    },
    "dump-l-ophisbl.p": {
        "domain": "Inventory & Purchasing",
        "sync_target": "inv_stock_operations_history",
        "params": [
            {"name": "t-l-ophis", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "l-ophis"},
        ],
        "tt_columns": {
            "t-l-ophis": [
                {"name": "artnr", "type": "INTEGER", "extent": 0},
                {"name": "datum", "type": "DATE", "extent": 0},
                {"name": "lief-nr", "type": "INTEGER", "extent": 0},
                {"name": "lager-nr", "type": "INTEGER", "extent": 0},
                {"name": "anzahl", "type": "DECIMAL", "extent": 0},
                {"name": "einzelpreis", "type": "DECIMAL", "extent": 0},
                {"name": "warenwert", "type": "DECIMAL", "extent": 0},
                {"name": "op-art", "type": "INTEGER", "extent": 0},
                {"name": "docu-nr", "type": "CHARACTER", "extent": 0},
                {"name": "lscheinnr", "type": "CHARACTER", "extent": 0},
                {"name": "fibukonto", "type": "CHARACTER", "extent": 0},
            ]
        },
    },
    "stock-houtgoing-btn-gobl.p": {
        "domain": "Inventory & Costing",
        "sync_target": "inv_outgoing_history",
        "params": [
            {"name": "from-lager", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "to-lager", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "from-date", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "to-date", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "from-art", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "to-art", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "from-grp", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "to-grp", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "t-list", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "list"},
        ],
        "tt_columns": {
            "t-list": [
                {"name": "nr", "type": "INTEGER", "extent": 0},
                {"name": "f-lager", "type": "INTEGER", "extent": 0},
                {"name": "fibu", "type": "CHARACTER", "extent": 0},
                {"name": "f-bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "t-bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "artnr", "type": "CHARACTER", "extent": 0},
                {"name": "bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "qty", "type": "DECIMAL", "extent": 0},
                {"name": "price", "type": "DECIMAL", "extent": 0},
                {"name": "val", "type": "DECIMAL", "extent": 0},
                {"name": "t-qty", "type": "DECIMAL", "extent": 0},
                {"name": "t-price", "type": "DECIMAL", "extent": 0},
                {"name": "t-val", "type": "DECIMAL", "extent": 0},
            ]
        },
    },
    "prepare-sall-onhandhisbl.p": {
        "domain": "Inventory & Costing",
        "sync_target": "inv_onhand_history_meta",
        "params": [
            {"name": "show-price", "mode": "OUTPUT", "type": "LOGICAL"},
            {"name": "avail-l-untergrup", "mode": "OUTPUT", "type": "LOGICAL"},
            {"name": "t-l-lager", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "l-lager"},
            {"name": "t-l-hauptgrp", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "l-hauptgrp"},
        ],
        "tt_columns": {
            "t-l-lager": [
                {"name": "bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "lager-nr", "type": "INTEGER", "extent": 0},
                {"name": "betriebsnr", "type": "INTEGER", "extent": 0},
            ],
            "t-l-hauptgrp": [
                {"name": "endkum", "type": "INTEGER", "extent": 0},
                {"name": "bezeich", "type": "CHARACTER", "extent": 0},
            ],
        },
    },
    "sall-onhandhis-btn-gobl.p": {
        "domain": "Inventory & Costing",
        "sync_target": "inv_onhand_history",
        "params": [
            {"name": "anf-date", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "end-date", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "all-flag", "mode": "INPUT", "type": "LOGICAL", "default": False},
            {"name": "show-price", "mode": "INPUT", "type": "LOGICAL", "default": False},
            {"name": "zero-flag", "mode": "INPUT", "type": "LOGICAL", "default": False},
            {"name": "from-grp", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "from-lager", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "to-lager", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "sorttype", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "mattype", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "done", "mode": "OUTPUT", "type": "LOGICAL"},
            {"name": "str-list", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "str-list"},
        ],
        "tt_columns": {
            "str-list": [
                {"name": "flag", "type": "INTEGER", "extent": 0},
                {"name": "s", "type": "CHARACTER", "extent": 0},
            ]
        },
    },
    "cr-matreconhisbl.p": {
        "domain": "Inventory & Costing",
        "sync_target": "inv_reconciliation_history_detail",
        "params": [
            {"name": "to-date", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "lager-no", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "from-main", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "to-main", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "sort-type", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "art-bestand", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "art-bestand"},
        ],
        "tt_columns": {
            "art-bestand": [
                {"name": "nr", "type": "INTEGER", "extent": 0},
                {"name": "zwkum", "type": "INTEGER", "extent": 0},
                {"name": "bezeich", "type": "CHARACTER", "extent": 0},
                {"name": "prevval", "type": "DECIMAL", "extent": 0},
                {"name": "adjust", "type": "DECIMAL", "extent": 0},
                {"name": "inval", "type": "DECIMAL", "extent": 0},
                {"name": "outval", "type": "DECIMAL", "extent": 0},
                {"name": "actval", "type": "DECIMAL", "extent": 0},
                {"name": "inv-acct", "type": "CHARACTER", "extent": 0},
                {"name": "fibukonto", "type": "CHARACTER", "extent": 0},
                {"name": "artnr", "type": "INTEGER", "extent": 0},
            ]
        },
    },
}

# Panduan case-type & parameter terverifikasi live pada AppServer Cloud untuk konteks agen MCP
CASE_TYPE_HINTS: dict[str, dict[str, str]] = {
    "read-todaybl.p": {"usage": "Tanpa input; mengembalikan tanggal bisnis aktif hotel (to-day)."},
    "read-hotelinfobl.p": {"usage": "Tanpa input; mengembalikan nama hotel, kota, alamat, telepon, nomor lisensi."},
    "read-htparambl.p": {"1": "Baca 1 parameter hotel menurut paramNo (1-4=PPN/PB1, 10=Service, 152=Mata Uang, 479=Service taxable)."},
    "read-waehrungbl.p": {"3": "Daftar seluruh mata uang aktif (currencyNo=0, currBez='')."},
    "read-bedienerbl.p": {"usage": "Baca 1 operator menurut userNo atau user-init (usercode disamarkan otomatis)."},
    "read-bedienerlistbl.p": {"3": "Daftar seluruh operator aktif & user-group (uname=''); kolom password disamarkan."},
    "read-zimkategbl.p": {"3": "Daftar seluruh kategori kamar (zikatNo=0, shortBez='')."},
    "read-zimmerbl.p": {"7": "Daftar seluruh kamar terdaftar beserta zistatus, etage, sleeping, verbindung[3]."},
    "read-outorderbl.p": {"2": "Alasan kamar OOO/OS untuk rmNo pada rentang ci-date..to-date."},
    "read-ratecodebl.p": {"9": "Tarif per kode (mis. codeStr='RACK', int1=zikatnr, datum1=datum2=tanggal)."},
    "read-hoteldptbl.p": {"usage": "Baca 1 departemen/outlet menurut deptNo (0..30)."},
    "read-segmentbl.p": {"5": "Daftar seluruh segmen pasar (segmentNo=0, segmName='')."},
    "read-segmentstatbl.p": {"1": "Statistik kamar & room revenue per segmen (int1=segmentcode, date1..date2)."},
    "read-artikel1bl.p": {"5": "Daftar artikel per dept & actFlag (true/false).", "6": "Daftar artikel khusus FO dept=0 (pembayaran/deposit)."},
    "read-res-linebl.p": {"1": "Filter resNo/reslinNo spesifik.", "77": "Daftar SELURUH res-line aktif (in-house + reserved, assigned maupun unassigned)."},
    "read-reservationbl.p": {"1": "Header reservasi untuk rsvNo (deposit, segmen, pemesan)."},
    "read-guestbl.p": {"1": "Profil tamu untuk gastNo (PII disamarkan kecuali diminta eksplisit oleh owner)."},
    "read-billbl.p": {"1": "Folio menurut billNo.", "2": "Semua folio untuk pasangan resNo + reslinNo."},
    "read-bill-linebl.p": {"2": "Seluruh baris posting folio untuk rechNo (artNo=0)."},
    "read-umsatzbl.p": {"1": "Turnover harian per artikel (artNo, deptNo, datum)."},
    "read-genstatbl.p": {"1": "Statistik harian kamar/reservasi historis."},
    "read-nitehistbl.p": {
        "2": (
            "Laporan Night Audit resmi per tanggal (int1=reihenfolge, date1=YYYY-MM-DD). "
            "Laporan aktif: rf=10 (POS Journal), rf=50 (FO Journal), rf=65 (Restaurant Turnover), "
            "rf=85 (Daily Turnover Report), rf=93 (Finance Recapitulation DRR), serta 17 laporan lain "
            "(rf=9,11,16,20,21,22,23,24,25,26,52,53,54,56,58,62,70,74)."
        )
    },
    "read-nightauditbl.p": {"usage": "Katalog definisi seluruh laporan Night Audit (reihenfolge, bezeichnung)."},
    "read-h-journalbl.p": {"1": "Detail jurnal POS per billNo dan dept."},
    "read-h-bill1bl.p": {"1": "Header bill POS per rechNo dan deptNo."},
    "read-h-bill-linebl.p": {"1": "Detail baris menu bill POS (int1=billNo, int2=dept)."},
    "read-l-lagerbl.p": {"usage": "Baca 1 gudang inventory menurut lagerNo (1..20); output TEMP-TABLE bernama t-lager."},
    "read-l-hauptgrpbl.p": {"usage": "Baca 1 grup utama inventory menurut grpNo (1..14)."},
    "read-l-artikelbl.p": {"3": "Seluruh katalog barang inventory l-artikel (zwkum=0, artNo=0, s-artnr=0, s-bezeich='')."},
    "read-l-lieferant1bl.p": {"1": "Seluruh daftar pemasok resmi l-lieferant (char1='', int1=0)."},
    "read-l-kreditbl.p": {"1": "Entri hutang pemasok (AP l-kredit) menurut case-typ & ap-recid."},
    "read-gl-acctbl.p": {
        "1": "Baca 1 akun GL menurut frAcctNo eksak (mis. frAcctNo='15200006', toAcctNo=''); memuat actual[12], last-yr[12], budget[12].",
        "2": "Sample/lookup akun GL bertipe Revenue (frAcctNo='', toAcctNo='99999999').",
        "3": "Sample/lookup akun GL bertipe Asset/Cash.",
        "4": "Sample/lookup akun GL bertipe Liability/Equity.",
        "5": "Lookup rentang akun GL baca-saja (case-type 5).",
        "6": "Lookup rentang akun GL baca-saja (case-type 6).",
        "7": "Lookup rentang akun GL baca-saja (case-type 7).",
        "8": "DIBLOKIR KERAS: mengeksekusi DELETE gl-acct (L88) di DB Cloud.",
    },
    "read-gl-mainbl.p": {"4": "Seluruh 90 grup akun utama General Ledger (t-gl-main; int1=0, int2=0, char1='', char2='')."},
    "read-gl-fstypebl.p": {"2": "Seluruh 11 klasifikasi Laporan Keuangan GL (t-gl-fstype; int1=0, char1='', char2='')."},
    "read-gl-jouhdrbl.p": {"4": "Seluruh header jurnal GL aktif (jtype=6 adalah RCV To GL / penerimaan inventory terbukukan)."},
    "read-gl-journal1bl.p": {"1": "Baris detail jurnal GL untuk int1=jnr pada date1..date2 (termasuk rincian RCV To GL)."},
    "read-debitorbl.p": {"1": "Lookup entri piutang AR (t-debitor) menurut artNo (mis. 21=TA Ledger), billNo, dan billDate."},
}

# Peta kode tipe data & mode parameter biner r-code OpenEdge 10.2B
OE_DTYPE_BY_CODE: dict[int, str] = {
    1: "CHARACTER",
    2: "DATE",
    3: "LOGICAL",
    4: "INTEGER",
    5: "DECIMAL",
    7: "RECID",
    8: "RAW",
    10: "HANDLE",
    13: "ROWID",
    14: "COM-HANDLE",
    18: "BLOB",
    19: "CLOB",
    34: "DATETIME",
    39: "LONGCHAR",
    40: "DATETIME-TZ",
    41: "INT64",
}

OE_PARAM_MODE_BY_CODE: dict[int, str] = {
    1: "INPUT",
    2: "OUTPUT",
    3: "INPUT-OUTPUT",
}

# 15 spesifikasi inti terverifikasi terhadap biner r-code BL/vhpbl.pl (dipakai pada katalog inti & pengujian)
CORE_READ_PROCEDURE_SPECS: dict[str, dict[str, Any]] = {
    "read-todaybl.p": {
        "domain": "Sistem & Tanggal Bisnis",
        "sync_target": "hotel_config",
        "params": [{"name": "to-day", "mode": "OUTPUT", "type": "DATE"}],
    },
    "read-hotelnamebl.p": {
        "domain": "Identitas Hotel",
        "sync_target": "hotel_config",
        "params": [
            {"name": "param-str", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "hotel-name", "mode": "OUTPUT", "type": "CHARACTER"},
        ],
    },
    "read-hotelinfobl.p": {
        "domain": "Identitas Hotel",
        "sync_target": "hotel_config",
        "params": [
            {"name": "htl-name", "mode": "OUTPUT", "type": "CHARACTER"},
            {"name": "htl-city", "mode": "OUTPUT", "type": "CHARACTER"},
            {"name": "htl-adr", "mode": "OUTPUT", "type": "CHARACTER"},
            {"name": "htl-tel", "mode": "OUTPUT", "type": "CHARACTER"},
            {"name": "lic-nr", "mode": "OUTPUT", "type": "CHARACTER"},
        ],
    },
    "read-bedienerbl.p": {
        "domain": "Autentikasi Operator VHP",
        "sync_target": None,
        "params": [
            {"name": "userNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "user-init", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "t-bediener", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "bediener"},
        ],
    },
    "read-bedienerlistbl.p": {
        "domain": "Autentikasi Operator VHP",
        "sync_target": None,
        "params": [
            {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "default": 3},
            {"name": "uname", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "t-bediener", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "bediener"},
        ],
    },
    "read-zimkategbl.p": {
        "domain": "Master Kategori Kamar",
        "sync_target": "zimkateg",
        "params": [
            {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "default": 3},
            {"name": "zikatNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "shortBez", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "t-zimkateg", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "zimkateg"},
        ],
    },
    "read-zimmerbl.p": {
        "domain": "Master Kamar & Housekeeping",
        "sync_target": "zimmer",
        "params": [
            {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "default": 7},
            {"name": "rmNo", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "zikatNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "setupNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "t-zimmer", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "zimmer"},
        ],
    },
    "read-hoteldpt1bl.p": {
        "domain": "Master Departemen / Outlet",
        "sync_target": "hoteldpt",
        "params": [
            {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "default": 1},
            {"name": "int1", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "int2", "mode": "INPUT", "type": "INTEGER", "default": 999},
            {"name": "char1", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "t-hoteldpt", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "hoteldpt"},
        ],
    },
    "read-artikel1bl.p": {
        "domain": "Master Artikel Billing & POS",
        "sync_target": "artikel",
        "params": [
            {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "default": 5},
            {"name": "artNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "dept", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "aName", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "artart", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "betriebsNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "actFlag", "mode": "INPUT", "type": "LOGICAL", "default": True},
            {"name": "t-artikel", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "artikel"},
        ],
    },
    "read-l-lieferant1bl.p": {
        "domain": "Inventory & Pemasok",
        "sync_target": "suppliers",
        "params": [
            {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "default": 1},
            {"name": "char1", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "int1", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "t-l-lieferant", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "l-lieferant"},
        ],
    },
    "read-guestbl.p": {
        "domain": "Front Office — Profil Tamu",
        "sync_target": "guest",
        "params": [
            {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "default": 1},
            {"name": "gastNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "gname", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "fname", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "t-guest", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "guest"},
        ],
    },
    "read-res-linebl.p": {
        "domain": "Front Office — Reservasi",
        "sync_target": "reservation",
        "params": [
            {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "default": 1},
            {"name": "resNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "reslinNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "resstat", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "actFlag", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "rmNo", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "arrive", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "depart", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "gastNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "kontigNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "kontcode", "mode": "INPUT", "type": "CHARACTER", "default": ""},
            {"name": "t-res-line", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "res-line"},
        ],
    },
    "read-billbl.p": {
        "domain": "Front Office Cashier — Folio",
        "sync_target": "bill",
        "params": [
            {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "default": 1},
            {"name": "billNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "resNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "reslinNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "actFlag", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "t-bill", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "bill"},
        ],
    },
    "read-bill-linebl.p": {
        "domain": "Front Office Cashier — Detail Folio",
        "sync_target": "bill_line",
        "params": [
            {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "default": 2},
            {"name": "rechNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "artNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "t-bill-line", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "bill-line"},
        ],
    },
    "read-h-journalbl.p": {
        "domain": "Point of Sale — Jurnal Transaksi",
        "sync_target": "pos_transactions",
        "params": [
            {"name": "case-type", "mode": "INPUT", "type": "INTEGER", "default": 1},
            {"name": "billNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "artNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "dept", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "datum", "mode": "INPUT", "type": "DATE", "default": None},
            {"name": "waehrungNo", "mode": "INPUT", "type": "INTEGER", "default": 0},
            {"name": "t-h-journal", "mode": "OUTPUT", "type": "TEMP-TABLE", "table": "h-journal"},
        ],
    },
}

# Target sinkronisasi tambahan untuk prosedur baca-saja 1:1 Cloud (parameter tetap diekstrak dari biner r-code)
SYNC_PROCEDURE_TARGETS: dict[str, dict[str, Any]] = {
    "read-hoteldptbl.p": {"domain": "Master Departemen / Outlet", "sync_target": "hoteldpt"},
    "read-htparambl.p": {"domain": "Sistem, Operator & Parameter", "sync_target": "hotel_config"},
    "read-waehrungbl.p": {"domain": "Sistem, Operator & Parameter", "sync_target": "hotel_config"},
    "read-segmentbl.p": {"domain": "Front Office & Reservasi", "sync_target": "segment"},
    "read-outorderbl.p": {"domain": "Kamar & Housekeeping", "sync_target": "zimmer"},
    "read-l-artikelbl.p": {"domain": "Inventory & Purchasing", "sync_target": "inv_articles"},
    "read-l-hauptgrpbl.p": {"domain": "Inventory & Purchasing", "sync_target": "inv_articles"},
    "read-l-lagerbl.p": {"domain": "Inventory & Purchasing", "sync_target": "inv_stores"},
    "read-gl-acctbl.p": {"domain": "General Ledger & Kasir Umum", "sync_target": "inv_receivings"},
    "read-gl-jouhdrbl.p": {"domain": "General Ledger & Kasir Umum", "sync_target": "inv_receivings"},
    "read-gl-journal1bl.p": {"domain": "General Ledger & Kasir Umum", "sync_target": "inv_receivings"},
    "read-reservationbl.p": {"domain": "Front Office & Reservasi", "sync_target": "reservation"},
    "read-bill-linebl.p": {"domain": "Front Office Cashier — Detail Folio", "sync_target": "bill_line"},
    "read-umsatzbl.p": {"domain": "Cashier, Billing & AR", "sync_target": "drr_snapshots"},
    "read-genstatbl.p": {"domain": "Front Office & Reservasi", "sync_target": "drr_snapshots"},
    "read-nitehistbl.p": {"domain": "Night Audit & DRR", "sync_target": "drr_snapshots"},
    "read-segmentstatbl.p": {"domain": "Front Office & Reservasi", "sync_target": "drr_snapshots"},
    "read-ratecodebl.p": {"domain": "Tarif & Paket", "sync_target": "zimkateg"},
    "read-resplanbl.p": {"domain": "Front Office & Reservasi", "sync_target": "reservation"},
    "read-paramtextbl.p": {"domain": "Sistem, Operator & Parameter", "sync_target": "hotel_config"},
}


@dataclass(frozen=True)
class CloudReadProcedure:
    proc_name: str
    rcode_name: str
    rcode_size_bytes: int
    rcode_valid: bool
    domain: str
    db_tables: tuple[str, ...]
    temp_tables: tuple[str, ...]
    param_tokens: tuple[str, ...]
    spec_verified: bool
    sync_target: str | None
    params_spec: tuple[dict[str, Any], ...]
    tt_columns: dict[str, tuple[dict[str, Any], ...]]
    rcode_signature_verified: bool = True
    live_execution_allowed: bool = True
    safety_audit_note: str = ""
    ui_callers: tuple[str, ...] = ()
    case_type_hints: dict[str, str] | None = None


def is_blocked_write_risk_proc(proc_name: str) -> bool:
    return proc_name.strip().lower() in BLOCKED_WRITE_RISK_READ_PROCEDURES


def get_allowed_case_types(proc_name: str) -> frozenset[int] | None:
    """Mengembalikan himpunan case-type baca-saja yang diizinkan bila prosedur punya cabang mutasi parsial."""
    return ALLOWED_CASE_TYPES_BY_PROCEDURE.get(proc_name.strip().lower())


def is_valid_readonly_proc_name(proc_name: str, *, allow_blocked_catalog: bool = False) -> bool:
    """Memastikan nama prosedur mengikuti allowlist baca-saja (read-*bl.p atau laporan terverifikasi r-code)."""
    cleaned = proc_name.strip().lower()
    if not cleaned or "/" in cleaned or "\\" in cleaned or ".." in cleaned:
        return False
    if cleaned in EXTRA_VERIFIED_READONLY_PROCEDURES:
        return True
    if not READONLY_PROC_RE.fullmatch(cleaned):
        return False
    return allow_blocked_catalog or cleaned not in BLOCKED_WRITE_RISK_READ_PROCEDURES


def audit_rcode_readonly_safety(blob: bytes) -> dict[str, Any]:
    """Mengaudit biner r-code OpenEdge 10.2B secara empiris untuk mendeteksi risiko mutasi DB.

    Memeriksa 4 indikator biner pasti:
    1) Flag CREATE tabel DB (0x04 pada record referensi tabel vhp, mis. 0x304).
    2) Flag EXCLUSIVE-LOCK tabel DB (0x08000000 pada record referensi tabel vhp).
    3) Blok transaksi e-code (header ff7f0180 byte[+10]&1) disertai opcode DELETE (0x3a, buf>0) atau ASSIGN (0x56).
    4) Referensi sequence DB (seq_*) atau subcall Night Audit (nt-*.p).
    """
    if len(blob) < 0x80 or blob[:4] != RCODE_MAGIC_V10:
        return {"has_write_signals": False, "signals": []}

    seg_total = struct.unpack_from("<I", blob, 0x40)[0]
    init_sz = struct.unpack_from("<I", blob, 0x50)[0]
    act_sz = struct.unpack_from("<I", blob, 0x78)[0]
    base = len(blob) - seg_total if 0x48 < seg_total < len(blob) else 0
    txs = blob.rfind(b"TXS\x00")
    signals: list[str] = []

    def _txs_str(off: int) -> str:
        if off == 0 or txs == -1 or txs + off >= len(blob):
            return ""
        end = blob.find(b"\x00", txs + off)
        return blob[txs + off : end].decode("latin-1", errors="replace") if end > txs + off else ""

    vhp_idx = blob.find(b"vhp\x00")
    if vhp_idx != -1 and txs > vhp_idx:
        # Deteksi dinamis 4-byte DB CRC dari referensi tabel pertama (vhp_idx + 114) agar
        # r-code patch lepas (.r) maupun prosedur dengan CRC skema berbeda tetap diaudit penuh.
        dyn_crc = blob[vhp_idx + 114 : vhp_idx + 118] if vhp_idx + 118 <= txs else b""
        db_crc = dyn_crc if len(dyn_crc) == 4 and dyn_crc != b"\x00\x00\x00\x00" else b"\xa1\x4f\xef\x52"
        pos = vhp_idx
        while True:
            idx = blob.find(db_crc, pos, txs)
            if idx == -1:
                break
            if idx >= vhp_idx + 36 and idx + 28 <= txs:
                tname_off, flags = struct.unpack_from("<II", blob, idx - 28)
                tname = _txs_str(tname_off)
                after5 = struct.unpack_from("<I", blob, idx + 24)[0]
                if tname and all(32 <= ord(c) < 127 for c in tname):
                    if flags & 0x04:
                        signals.append(f"db_create_flag:{tname}({hex(flags)})")
                    if after5 & 0x08000000:
                        signals.append(f"db_excl_lock:{tname}({hex(after5)})")
            pos = idx + 4

    if base > 0 and base + init_sz + act_sz <= len(blob):
        ec = blob[base + init_sz : base + init_sz + act_sz]
        has_tx = False
        pos = 0
        while True:
            idx = ec.find(b"\xff\x7f\x01\x80", pos)
            if idx == -1 or idx + 16 > len(ec):
                break
            if ec[idx + 10] & 0x01:
                has_tx = True
                break
            pos = idx + 4
        if has_tx:
            for off in range(0, len(ec) - 20, 4):
                op, ln, w2, w3, w4 = struct.unpack_from("<5I", ec, off)
                if not (1 <= ln <= 5000):
                    continue
                if op == 0x3A and w2 == 0 and w3 == 0 and 0 < w4 < 50:
                    signals.append(f"ecode_delete:L{ln}:buf{w4}")
                elif op == 0x56 and w4 == 0 and w3 in (0x04FFFFFF, 0xFFFFFFFF):
                    signals.append(f"ecode_assign:L{ln}")

    if txs != -1:
        txs_tail = blob[txs:]
        for m in re.finditer(rb"seq_[A-Za-z0-9_-]+", txs_tail, re.IGNORECASE):
            signals.append(f"db_sequence:{m.group(0).decode('latin-1')}")
        for m in re.finditer(rb"nt-[A-Za-z0-9_-]+\.p", txs_tail, re.IGNORECASE):
            signals.append(f"night_audit_subcall:{m.group(0).decode('latin-1')}")

    return {"has_write_signals": bool(signals), "signals": signals}


def _default_value_for_oe_type(oe_type: str) -> Any:
    upper = oe_type.upper()
    if upper in ("INTEGER", "INT", "INT64", "RECID"):
        return 0
    if upper in ("DECIMAL", "DEC"):
        return 0
    if upper in ("LOGICAL", "BOOL", "BOOLEAN"):
        return False
    if upper in ("CHARACTER", "CHAR", "LONGCHAR"):
        return ""
    return None


def _guess_base_table_name(tt_name: str, known_user_tables: set[str]) -> str:
    low = tt_name.lower()
    for prefix in ("t-", "tp-", "tt-"):
        if low.startswith(prefix):
            cand = low[len(prefix) :]
            if not known_user_tables or cand in known_user_tables:
                return cand
    return low


def extract_rcode_contract(
    blob: bytes,
    *,
    known_user_tables: set[str] | None = None,
) -> dict[str, Any]:
    """Mengekstrak tanda tangan parameter dan skema temp-table persis dari biner r-code OpenEdge 10.2B.

    Layout r-code OpenEdge 10.2B yang telah diverifikasi terhadap seluruh 139 berkas read-*bl.r:
    - seg_total = u32 pada offset 0x40; base = len(blob) - seg_total.
    - Blok string TXS dimulai pada rfind(b'TXS\\x00').
    - Deskriptor temp-table memiliki flags == 0x81000000 pada offset teratur 4-byte dalam [base, txs):
      (tag, f_off, f_cnt, 0, nm_off, 0, 0x81000000, 0, meta_off).
      Array nama kolom (base + f_off) tersusun menurut rpos menaik (urutan kawat AppServer),
      sedangkan array metadata 20-byte (base + meta_off) tersusun menurut _Order dengan
      (dtype_code, extent, pad, rpos) -> diurutkan menurut rpos untuk dipasangkan 1:1.
    - Daftar berantai parameter dimulai pada ptr = u32(base + 68):
      next_ptr = u32(base + ptr), mode_raw = u32(base + ptr + 8).
      Jika (mode_raw & 0x20): parameter TEMP-TABLE dengan indeks 0-based tt_idx = u32(base + ptr + 16).
      Selain itu: parameter skalar dengan name_off = u32(base + ptr - 12),
      dtype_code = u32(base + ptr + 20), extent = u32(base + ptr + 24).
    """
    if len(blob) < 0x60 or blob[:4] != RCODE_MAGIC_V10:
        return {"verified": False, "params": [], "tt_columns": {}, "temp_tables": []}

    seg_total = struct.unpack_from("<I", blob, 0x40)[0]
    if seg_total <= 0x48 or seg_total >= len(blob):
        return {"verified": False, "params": [], "tt_columns": {}, "temp_tables": []}
    base = len(blob) - seg_total
    txs = blob.rfind(b"TXS\x00")
    if txs < base:
        return {"verified": False, "params": [], "tt_columns": {}, "temp_tables": []}
    seg_end = txs - base

    def _txs_str(off: int) -> str:
        if off == 0 or txs + off >= len(blob):
            return ""
        end = blob.find(b"\x00", txs + off)
        if end <= txs + off:
            return ""
        return blob[txs + off : end].decode("latin-1", errors="replace")

    known = {t.lower() for t in (known_user_tables or set())}
    tts: list[dict[str, Any]] = []
    for off in range(24, max(24, seg_end - 16), 4):
        if struct.unpack_from("<I", blob, base + off)[0] != 0x81000000:
            continue
        _tag, f_off, f_cnt, z1, nm_off, z2, _flags, z3, meta_off = struct.unpack_from("<9I", blob, base + off - 24)
        if z1 != 0 or z2 != 0 or z3 != 0:
            continue
        if not (0 < f_cnt < 500 and 0 < f_off < seg_end and 0 < meta_off < seg_end and nm_off > 0):
            continue
        if f_off + f_cnt * 4 > seg_end or meta_off + f_cnt * 20 > seg_end:
            continue
        tt_name = _txs_str(nm_off)
        if not tt_name or not all(32 <= ord(ch) < 127 for ch in tt_name):
            continue

        names = [_txs_str(struct.unpack_from("<I", blob, base + f_off + i * 4)[0]) for i in range(f_cnt)]
        metas = [struct.unpack_from("<HHHH", blob, base + meta_off + i * 20) for i in range(f_cnt)]
        metas_by_rpos = sorted(metas, key=lambda item: item[3])

        cols: list[dict[str, Any]] = []
        valid_tt = True
        for col_name, (dt_code, extent, _pad, _rpos) in zip(names, metas_by_rpos):
            dt_name = OE_DTYPE_BY_CODE.get(dt_code)
            if not col_name or dt_name is None:
                valid_tt = False
                break
            cols.append({"name": col_name, "type": dt_name, "extent": int(extent)})
        if valid_tt:
            tts.append({"name": tt_name, "columns": cols})

    ptr = struct.unpack_from("<I", blob, base + 68)[0]
    params: list[dict[str, Any]] = []
    tt_columns: dict[str, list[dict[str, Any]]] = {}
    tt_names_order: list[str] = []
    seen_ptrs: set[int] = set()
    verified = True

    while ptr != 0 and ptr not in seen_ptrs and base + ptr + 28 <= len(blob):
        seen_ptrs.add(ptr)
        nxt = struct.unpack_from("<I", blob, base + ptr)[0]
        mode_raw = struct.unpack_from("<I", blob, base + ptr + 8)[0]
        mode_code = mode_raw & 0x0F
        mode_name = OE_PARAM_MODE_BY_CODE.get(mode_code)
        if mode_name is None:
            verified = False
            break

        if mode_raw & 0x20:
            tt_idx = struct.unpack_from("<I", blob, base + ptr + 16)[0]
            if not (0 <= tt_idx < len(tts)):
                verified = False
                break
            tt = tts[tt_idx]
            tt_name = tt["name"]
            tt_columns[tt_name] = tt["columns"]
            if tt_name not in tt_names_order:
                tt_names_order.append(tt_name)
            params.append(
                {
                    "name": tt_name,
                    "mode": mode_name,
                    "type": "TEMP-TABLE",
                    "table": _guess_base_table_name(tt_name, known),
                }
            )
        else:
            if base + ptr < 12:
                verified = False
                break
            name_off = struct.unpack_from("<I", blob, base + ptr - 12)[0]
            dt_code = struct.unpack_from("<I", blob, base + ptr + 20)[0]
            extent = struct.unpack_from("<I", blob, base + ptr + 24)[0]
            p_name = _txs_str(name_off)
            dt_name = OE_DTYPE_BY_CODE.get(dt_code)
            if not p_name or dt_name is None:
                verified = False
                break
            entry: dict[str, Any] = {
                "name": p_name,
                "mode": mode_name,
                "type": dt_name,
            }
            if extent > 0:
                entry["extent"] = int(extent)
            if mode_name in ("INPUT", "INPUT-OUTPUT"):
                entry["default"] = _default_value_for_oe_type(dt_name)
            params.append(entry)
        ptr = nxt

    if not params:
        verified = False

    return {
        "verified": verified,
        "params": params,
        "tt_columns": tt_columns,
        "temp_tables": tt_names_order,
    }


def _infer_domain(proc_name: str, db_tables: tuple[str, ...]) -> str:
    low = proc_name.lower()
    if low in CORE_READ_PROCEDURE_SPECS:
        return str(CORE_READ_PROCEDURE_SPECS[low]["domain"])
    if low in SYNC_PROCEDURE_TARGETS:
        return str(SYNC_PROCEDURE_TARGETS[low]["domain"])
    if any(k in low for k in ("guest", "res-", "mainres", "kontline", "nation", "sourccod", "segment")):
        return "Front Office & Reservasi"
    if any(k in low for k in ("zimmer", "zimkateg", "zimplan", "checklist", "outorder")):
        return "Kamar & Housekeeping"
    if any(k in low for k in ("bill", "bline", "debitor", "exrate", "waehrung", "proforma", "umsatz", "fixleist")):
        return "Cashier, Billing & AR"
    if any(k in low for k in ("h-bill", "h-journal", "h-rezept", "kellner", "hoteldpt", "artikel", "zwkum")):
        return "POS & Outlet"
    if any(k in low for k in ("l-bestand", "l-lieferant", "l-lager", "l-hauptgrp", "l-kredit", "l-artikel")):
        return "Inventory & Purchasing"
    if any(k in low for k in ("gl-", "glacct", "gc-", "budget")):
        return "General Ledger & Kasir Umum"
    if any(k in low for k in ("bk-",)):
        return "Banquet & Event"
    if any(k in low for k in ("bediener", "usr", "param", "hotel", "today", "queasy", "printer", "printcod", "counter")):
        return "Sistem, Operator & Parameter"
    if any(k in low for k in ("ratecode", "pricecod", "prmarket", "prtable", "arrangement", "argt")):
        return "Tarif & Paket"
    if db_tables:
        return f"Modul Data ({db_tables[0]})"
    return "Utilitas Baca-Saja e1-VHP"


def _merge_core_spec_with_rcode(
    proc_name: str,
    rcode_params: list[dict[str, Any]],
    core_spec: dict[str, Any] | None,
) -> tuple[dict[str, Any], ...]:
    if not rcode_params:
        return tuple(core_spec["params"]) if core_spec else ()
    if not core_spec:
        return tuple(rcode_params)

    spec_params = list(core_spec["params"])
    if len(spec_params) != len(rcode_params):
        raise ValueError(
            f"Spesifikasi manual {proc_name} tidak cocok dengan biner r-code: "
            f"spec={len(spec_params)} vs rcode={len(rcode_params)}"
        )

    merged: list[dict[str, Any]] = []
    for sp, rc in zip(spec_params, rcode_params):
        if sp["mode"] != rc["mode"] or sp["type"] != rc["type"]:
            raise ValueError(
                f"Ketidakcocokan tipe/mode pada {proc_name} parameter {rc['name']}: "
                f"spec=({sp['mode']}, {sp['type']}) vs rcode=({rc['mode']}, {rc['type']})"
            )
        item = dict(rc)
        if "default" in sp:
            item["default"] = sp["default"]
        if "table" in sp:
            item["table"] = sp["table"]
        merged.append(item)
    return tuple(merged)


def extract_readonly_bl_procedures(
    bl_pl_path: Path,
    known_user_tables: set[str] | None = None,
    table_fields_by_table: dict[str, set[str]] | None = None,
    ui_callers_by_proc: dict[str, set[str]] | None = None,
) -> list[CloudReadProcedure]:
    """Mengekstrak seluruh prosedur read-*bl.r dari TOC vhplib/BL/vhpbl.pl secara baca-saja."""
    if not bl_pl_path.is_file():
        raise FileNotFoundError(f"Pustaka BL OpenEdge tidak ditemukan: {bl_pl_path}")

    entries = read_pl_toc_entries(bl_pl_path)
    known = {t.lower() for t in (known_user_tables or set())}
    fields_map = {k.lower(): {f.lower() for f in v} for k, v in (table_fields_by_table or {}).items()}
    callers_map = {k.lower(): sorted(v) for k, v in (ui_callers_by_proc or {}).items()}
    raw = bl_pl_path.read_bytes()

    results: list[CloudReadProcedure] = []
    seen: set[str] = set()
    for rcode_name, offset, size in entries:
        low_r = rcode_name.lower()
        if not (low_r.startswith("read-") and low_r.endswith("bl.r")):
            continue
        proc_name = low_r[:-2] + ".p"
        if proc_name in seen or not is_valid_readonly_proc_name(proc_name, allow_blocked_catalog=True):
            continue
        seen.add(proc_name)

        blob = raw[offset : offset + size]
        rcode_valid = blob[:4] == RCODE_MAGIC_V10
        rcode_contract = extract_rcode_contract(blob, known_user_tables=known)

        txs_idx = blob.rfind(b"TXS")
        tail = blob[txs_idx:] if txs_idx != -1 else blob[-512:]
        tokens = [m.decode("latin-1") for m in TOKEN_RE.findall(tail)]

        tt_from_rcode = rcode_contract["temp_tables"]
        if tt_from_rcode:
            temp_tables = tuple(tt_from_rcode)
        else:
            temp_tables = tuple(
                sorted({t for t in tokens if t.lower().startswith(("t-", "tp-", "tt-")) and not t.lower().endswith("_ix")})
            )
        db_tables = tuple(sorted({t.lower() for t in tokens if t.lower() in known}))

        if rcode_contract["verified"]:
            param_tokens = tuple(p["name"] for p in rcode_contract["params"])
        else:
            known_fields: set[str] = set()
            for dt in db_tables:
                known_fields |= fields_map.get(dt, set())
            fallback_tokens: list[str] = []
            seen_tok: set[str] = set()
            for tok in tokens:
                low_t = tok.lower()
                if (
                    tok == "TXS"
                    or low_t in seen_tok
                    or low_t in known_fields
                    or low_t in known
                    or low_t.endswith(("_ix", "_index", "index"))
                    or (tok.isupper() and len(tok) > 5)
                ):
                    continue
                seen_tok.add(low_t)
                fallback_tokens.append(tok)
            param_tokens = tuple(fallback_tokens[:24])

        core_spec = CORE_READ_PROCEDURE_SPECS.get(proc_name)
        sync_meta = SYNC_PROCEDURE_TARGETS.get(proc_name)
        sync_target = (
            core_spec.get("sync_target")
            if core_spec
            else (sync_meta.get("sync_target") if sync_meta else None)
        )
        merged_params = _merge_core_spec_with_rcode(proc_name, rcode_contract["params"], core_spec)
        tt_cols_frozen = {k: tuple(v) for k, v in rcode_contract["tt_columns"].items()}

        safety_audit = audit_rcode_readonly_safety(blob)
        blocked_note = BLOCKED_WRITE_RISK_READ_PROCEDURES.get(proc_name, "")
        case_type_note = CASE_TYPE_SAFETY_NOTES.get(proc_name, "")
        has_input_tt = any(
            str(p.get("type", "")).upper() in ("TEMP-TABLE", "TABLE")
            and str(p.get("mode", "")).upper() != "OUTPUT"
            for p in merged_params
        )
        # Fail-closed: bila biner menunjukkan sinyal mutasi DB di luar prosedur yang punya guard case-type ketat,
        # prosedur wajib ditolak untuk eksekusi live.
        auto_blocked = (
            (safety_audit["has_write_signals"] or has_input_tt)
            and proc_name not in ALLOWED_CASE_TYPES_BY_PROCEDURE
        )
        live_allowed = (proc_name not in BLOCKED_WRITE_RISK_READ_PROCEDURES) and (not auto_blocked)
        if blocked_note:
            safety_note = blocked_note
        elif auto_blocked:
            safety_note = (
                f"DIBLOKIR KERAS (audit biner r-code otomatis): terdeteksi sinyal mutasi DB {safety_audit['signals']}."
            )
        elif case_type_note:
            safety_note = case_type_note
        else:
            safety_note = (
                "Terverifikasi baca-saja dari audit biner r-code (0 INPUT TEMP-TABLE, 0 flag CREATE/EXCLUSIVE-LOCK DB, "
                "0 opcode DELETE/ASSIGN DB, >=1 OUTPUT)."
            )
        ui_callers = tuple(callers_map.get(proc_name, [])[:25])
        hints = CASE_TYPE_HINTS.get(proc_name, {})

        results.append(
            CloudReadProcedure(
                proc_name=proc_name,
                rcode_name=rcode_name,
                rcode_size_bytes=size,
                rcode_valid=rcode_valid,
                domain=_infer_domain(proc_name, db_tables),
                db_tables=db_tables,
                temp_tables=temp_tables,
                param_tokens=param_tokens,
                spec_verified=core_spec is not None,
                sync_target=sync_target,
                params_spec=merged_params,
                tt_columns=tt_cols_frozen,
                rcode_signature_verified=bool(rcode_contract["verified"]),
                live_execution_allowed=live_allowed,
                safety_audit_note=safety_note,
                ui_callers=ui_callers,
                case_type_hints=dict(hints),
            )
        )

    results.sort(key=lambda item: (not item.spec_verified, item.proc_name))
    return results

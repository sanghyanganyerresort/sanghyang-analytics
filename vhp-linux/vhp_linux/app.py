"""Aplikasi ASGI Starlette untuk rekreasi e1-VHP versi Ubuntu & REST API Modern (/api/v1)."""

from __future__ import annotations

import hmac
import json
import sqlite3
import uuid
from typing import Any

from starlette.applications import Starlette
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import (
    FileResponse,
    HTMLResponse,
    JSONResponse,
    PlainTextResponse,
    Response,
    StreamingResponse,
)
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .cloud_client import (
    call_cloud_readonly_batch_public,
    call_cloud_readonly_procedure,
    fetch_cloud_finance_gl_ar,
    fetch_cloud_fo_journal,
    fetch_cloud_fo_turnover,
    fetch_cloud_night_audit_report,
    fetch_cloud_occupancy_snapshot,
    fetch_cloud_pos_journal,
    fetch_cloud_receiving_gl,
    get_cloud_access_matrix,
    get_cloud_connection_status,
    get_cloud_procedure_contract,
    list_cloud_readonly_procedures,
    sync_cloud_readonly_to_local,
    test_cloud_connection,
)
from .config import Settings, load_settings
from .db import bootstrap_from_windows_vhp, connect_db, get_bootstrap_summary
from .mcp_server import mcp_http_endpoint
from .openapi import build_openapi_spec, render_api_docs_html
from .services import (
    DomainError,
    ForbiddenError,
    ValidationError,
    cancel_reservation,
    checkin_reservation,
    checkout_reservation,
    count_guests,
    count_reservations,
    create_guest,
    create_inventory_receiving,
    create_pos_transaction,
    create_reservation,
    create_room,
    get_config_profile,
    get_dashboard_overview,
    get_drr_report,
    get_folio_detail,
    get_guest,
    get_hotel_config,
    get_owner_access_status,
    get_pos_summary,
    get_reservation,
    get_room,
    list_articles,
    list_audit_logs,
    list_config_profiles,
    list_departments,
    list_drr_snapshots,
    list_folios,
    list_guests,
    list_inv_articles,
    list_lnl_templates,
    list_owner_datasets,
    list_reservations,
    list_room_categories,
    list_rooms,
    list_segments,
    list_suppliers,
    post_folio_line,
    prepare_owner_dataset_export,
    query_inventory_receivings,
    query_owner_dataset,
    query_pos_transactions,
    query_rea_libraries,
    query_rea_module_edges,
    query_rea_relations,
    query_rea_schema,
    query_rea_tables_paginated,
    render_vhpprint_text,
    run_night_audit_rollup,
    update_hotel_config,
    update_room_status,
    upsert_room_category,
)


async def _json_body(request: Request) -> dict[str, Any]:
    raw = await request.body()
    if not raw:
        return {}
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValidationError(f"Body JSON tidak valid: {exc.msg}") from exc
    if not isinstance(parsed, dict):
        raise ValidationError("Body JSON harus berupa objek.")
    return parsed


def _parse_int(val: str | None, default: int, minimum: int = 0, maximum: int = 1000) -> int:
    if val is None or val == "":
        return default
    try:
        parsed = int(val)
    except ValueError as exc:
        raise ValidationError(f"Parameter angka tidak valid: {val!r}") from exc
    if parsed < minimum:
        raise ValidationError(f"Parameter angka tidak boleh kurang dari {minimum}: {parsed}")
    return min(parsed, maximum)


def _parse_strict_id(val: str | None, field_name: str, minimum: int = 1, maximum: int = 10_000_000) -> int:
    if val is None or val == "":
        raise ValidationError(f"Parameter {field_name} wajib berupa bilangan bulat positif.")
    try:
        parsed = int(val)
    except ValueError as exc:
        raise ValidationError(f"Parameter {field_name} tidak valid: {val!r}") from exc
    if parsed < minimum or parsed > maximum:
        raise ValidationError(f"Parameter {field_name} harus berada pada rentang {minimum}..{maximum}: {parsed}")
    return parsed


def _sanitize_request_id(raw: bytes) -> str:
    decoded = raw.decode("latin-1", errors="ignore").strip()
    cleaned = "".join(ch for ch in decoded if 33 <= ord(ch) <= 126)[:64]
    return cleaned or uuid.uuid4().hex[:16]


def _parse_query_bool(val: str | None, default: bool) -> bool:
    if val is None or val == "":
        return default
    norm = val.strip().lower()
    if norm in ("true", "1", "yes", "on"):
        return True
    if norm in ("false", "0", "no", "off"):
        return False
    raise ValidationError(f"Parameter boolean tidak valid: {val!r} (gunakan true atau false).")


def _extract_request_id(request: Request) -> str:
    req_id = getattr(request.state, "request_id", None)
    return str(req_id) if req_id else uuid.uuid4().hex[:16]


class _ApiContextAndAuthMiddleware:
    """Middleware ASGI murni untuk X-Request-Id, header keamanan/metadata, dan autentikasi opsional."""

    def __init__(self, app: ASGIApp, settings: Settings) -> None:
        self.app = app
        self.settings = settings
        p = settings.api_prefix
        self._public_paths = {
            "/",
            "/favicon.ico",
            "/health",
            "/health/ready",
            "/openapi.json",
            "/docs",
            f"{p}/health",
            f"{p}/health/ready",
            f"{p}/openapi.json",
            f"{p}/docs",
        }

    def _is_protected(self, path: str) -> bool:
        if path in self._public_paths:
            return False
        if path.startswith(("/static/", "/assets/")):
            return False
        if self.settings.mcp_enabled and path == self.settings.mcp_path:
            return True
        return path == self.settings.api_prefix or path.startswith((self.settings.api_prefix + "/", "/api/"))

    def _extract_presented_key(self, headers: list[tuple[bytes, bytes]]) -> str:
        header_map = {k.lower(): v.decode("latin-1", errors="ignore").strip() for k, v in headers}
        auth = header_map.get(b"authorization", "")
        if auth.lower().startswith("bearer "):
            return auth[7:].strip()
        return header_map.get(b"x-api-key", "")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = scope.get("headers", [])
        req_id = ""
        for k, v in headers:
            if k.lower() == b"x-request-id":
                req_id = _sanitize_request_id(v)
                break
        if not req_id:
            req_id = uuid.uuid4().hex[:16]
        state = scope.setdefault("state", {})
        state["request_id"] = req_id

        path = scope.get("path", "")
        method = scope.get("method", "GET").upper()
        is_v1 = path == self.settings.api_prefix or path.startswith(self.settings.api_prefix + "/")

        if self.settings.auth_required and method != "OPTIONS" and self._is_protected(path):
            presented = self._extract_presented_key(headers)
            expected = self.settings.api_key
            if not presented or not hmac.compare_digest(presented, expected):
                resp = JSONResponse(
                    {
                        "type": "about:blank",
                        "title": "Unauthorized",
                        "status": 401,
                        "detail": "Autentikasi API wajib aktif (sertakan header Authorization: Bearer <VHP_API_KEY> atau X-API-Key).",
                        "error": "Kunci API tidak valid atau tidak disertakan.",
                        "code": "Unauthorized",
                        "request_id": req_id,
                    },
                    status_code=401,
                    headers={
                        "WWW-Authenticate": "Bearer",
                        "X-Request-Id": req_id,
                        "X-VHP-Access-Mode": self.settings.access_mode,
                        "X-VHP-Data-Source": "vhp_cloud_readonly",
                        "X-Content-Type-Options": "nosniff",
                        "Referrer-Policy": "no-referrer",
                    },
                )
                await resp(scope, receive, send)
                return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                raw_headers = list(message.get("headers", []))
                extra = [
                    (b"x-request-id", req_id.encode("ascii")),
                    (b"x-vhp-access-mode", self.settings.access_mode.encode("ascii")),
                    (b"x-vhp-data-source", b"vhp_cloud_readonly"),
                    (b"x-content-type-options", b"nosniff"),
                    (b"referrer-policy", b"no-referrer"),
                ]
                if is_v1:
                    extra.append((b"x-api-version", b"v1"))
                existing_keys = {k.lower() for k, _ in raw_headers}
                for ek, ev in extra:
                    if ek not in existing_keys:
                        raw_headers.append((ek, ev))
                message["headers"] = raw_headers
            await send(message)

        await self.app(scope, receive, send_with_headers)


def create_app(settings: Settings | None = None, auto_bootstrap: bool = True) -> Starlette:
    cfg = settings or load_settings()
    if auto_bootstrap:
        bootstrap_from_windows_vhp(cfg, force=False)

    prefix = cfg.api_prefix
    max_limit = cfg.api_max_limit
    def_limit = cfg.api_default_limit

    def with_db(fn):
        conn = connect_db(cfg.db_path)
        try:
            return fn(conn)
        finally:
            conn.close()

    def v1_ok(
        request: Request,
        data: Any,
        *,
        status_code: int = 200,
        meta: dict[str, Any] | None = None,
        summary: Any = None,
    ) -> JSONResponse:
        body: dict[str, Any] = {
            "data": data,
            "meta": {
                "api_version": "v1",
                "access_mode": cfg.access_mode,
                "auth_required": cfg.auth_required,
                "data_source": "vhp_cloud_readonly",
                "request_id": _extract_request_id(request),
                **(meta or {}),
            },
        }
        if summary is not None:
            body["summary"] = summary
        return JSONResponse(body, status_code=status_code)

    async def domain_error_handler(request: Request, exc: DomainError) -> JSONResponse:
        req_id = _extract_request_id(request)
        msg = str(exc)
        code = exc.__class__.__name__
        return JSONResponse(
            {
                "type": "about:blank",
                "title": code,
                "status": exc.status_code,
                "detail": msg,
                "error": msg,
                "code": code,
                "request_id": req_id,
            },
            status_code=exc.status_code,
        )

    async def http_exception_handler(request: Request, exc: StarletteHTTPException) -> Response:
        req_path = request.url.path
        is_api = req_path == prefix or req_path.startswith((prefix + "/", "/api/"))
        if not is_api:
            return PlainTextResponse(str(exc.detail), status_code=exc.status_code, headers=exc.headers)
        req_id = _extract_request_id(request)
        detail = str(exc.detail)
        code = "NotFound" if exc.status_code == 404 else "MethodNotAllowed" if exc.status_code == 405 else f"HTTP{exc.status_code}"
        return JSONResponse(
            {
                "type": "about:blank",
                "title": detail,
                "status": exc.status_code,
                "detail": detail,
                "error": detail,
                "code": code,
                "request_id": req_id,
            },
            status_code=exc.status_code,
            headers=exc.headers,
        )

    # ----------------------------------------------------------------------- Health, OpenAPI & Docs

    async def health(_request: Request) -> JSONResponse:
        return JSONResponse(
            {
                "status": "ok",
                "service": "vhp-linux",
                "access_mode": cfg.access_mode,
                "auth_required": cfg.auth_required,
                "data_mode": cfg.data_mode,
                "headless_mode": cfg.headless_mode,
                "mcp_enabled": cfg.mcp_enabled,
                "data_source": "vhp_cloud_readonly",
                "api_prefix": cfg.api_prefix,
                "api_v1_url": cfg.api_v1_url,
                "api_docs_url": cfg.api_docs_url,
                "api_openapi_url": cfg.api_openapi_url,
                "api_mcp_url": cfg.api_mcp_url if cfg.mcp_enabled else None,
            }
        )

    async def health_ready(_request: Request) -> JSONResponse:
        try:
            summary = with_db(get_bootstrap_summary)
            return JSONResponse(
                {
                    "status": "ready",
                    "access_mode": cfg.access_mode,
                    "data_mode": cfg.data_mode,
                    "data_source": "vhp_cloud_readonly",
                    "counts": summary["counts"],
                }
            )
        except (sqlite3.Error, DomainError, OSError) as exc:
            return JSONResponse({"status": "unready", "error": str(exc)}, status_code=503)

    async def openapi_json(_request: Request) -> JSONResponse:
        return JSONResponse(build_openapi_spec(cfg))

    async def api_docs_page(_request: Request) -> HTMLResponse:
        return HTMLResponse(render_api_docs_html(cfg))

    # ----------------------------------------------------------------------- Legacy /api/* (100% kompatibel mundur)

    async def api_overview(_request: Request) -> JSONResponse:
        return JSONResponse(with_db(get_dashboard_overview))

    async def api_provenance(_request: Request) -> JSONResponse:
        return JSONResponse(with_db(get_bootstrap_summary))

    def _load_master(conn: sqlite3.Connection) -> dict[str, Any]:
        return {
            "categories": list_room_categories(conn),
            "segments": list_segments(conn),
            "departments": list_departments(conn),
            "articles": [
                dict(r)
                for r in conn.execute(
                    """SELECT * FROM artikel
                       ORDER BY CASE article_kind WHEN 'REVENUE' THEN 0 WHEN 'PAYMENT' THEN 1 ELSE 2 END,
                                COALESCE(cloud_dept_no, 999),
                                COALESCE(cloud_artnr, 999999),
                                art_no"""
                ).fetchall()
            ],
            "suppliers": list_suppliers(conn),
            "inv_articles": [dict(r) for r in conn.execute("SELECT * FROM inv_articles ORDER BY stock_value DESC").fetchall()],
        }

    async def api_master_reference(_request: Request) -> JSONResponse:
        return JSONResponse(with_db(_load_master))

    async def api_categories(request: Request) -> JSONResponse:
        if request.method == "POST":
            body = await _json_body(request)
            return JSONResponse(with_db(lambda c: upsert_room_category(c, body)), status_code=201)
        return JSONResponse({"items": with_db(list_room_categories)})

    async def api_rooms(request: Request) -> JSONResponse:
        if request.method == "POST":
            body = await _json_body(request)
            return JSONResponse(with_db(lambda c: create_room(c, body)), status_code=201)
        hk = request.query_params.get("hk_status")
        cat = request.query_params.get("category")
        return JSONResponse({"items": with_db(lambda c: list_rooms(c, hk_status=hk, category=cat))})

    async def api_room_update(request: Request) -> JSONResponse:
        room_no = request.path_params["room_no"]
        body = await _json_body(request)
        return JSONResponse(with_db(lambda c: update_room_status(c, room_no, body)))

    async def api_guests(request: Request) -> JSONResponse:
        if request.method == "POST":
            body = await _json_body(request)
            return JSONResponse(with_db(lambda c: create_guest(c, body)), status_code=201)
        q = request.query_params.get("search", "")
        limit = _parse_int(request.query_params.get("limit"), 100, 1, 500)
        reveal_pii = _parse_query_bool(request.query_params.get("reveal_pii"), cfg.owner_reveal_pii)
        return JSONResponse({"items": with_db(lambda c: list_guests(c, search=q, limit=limit, reveal_pii=reveal_pii))})

    async def api_reservations(request: Request) -> JSONResponse:
        if request.method == "POST":
            body = await _json_body(request)
            return JSONResponse(with_db(lambda c: create_reservation(c, body)), status_code=201)
        status = request.query_params.get("status")
        limit = _parse_int(request.query_params.get("limit"), 200, 1, 500)
        reveal_pii = _parse_query_bool(request.query_params.get("reveal_pii"), cfg.owner_reveal_pii)
        return JSONResponse({"items": with_db(lambda c: list_reservations(c, status=status, limit=limit, reveal_pii=reveal_pii))})

    async def api_reservation_detail(request: Request) -> JSONResponse:
        resnr = _parse_strict_id(request.path_params["resnr"], "resnr")
        reveal_pii = _parse_query_bool(request.query_params.get("reveal_pii"), cfg.owner_reveal_pii)
        return JSONResponse(with_db(lambda c: get_reservation(c, resnr, reveal_pii=reveal_pii)))

    async def api_reservation_checkin(request: Request) -> JSONResponse:
        resnr = _parse_strict_id(request.path_params["resnr"], "resnr")
        body = await _json_body(request)
        return JSONResponse(with_db(lambda c: checkin_reservation(c, resnr, body)))

    async def api_reservation_checkout(request: Request) -> JSONResponse:
        resnr = _parse_strict_id(request.path_params["resnr"], "resnr")
        body = await _json_body(request)
        return JSONResponse(with_db(lambda c: checkout_reservation(c, resnr, body)))

    async def api_reservation_cancel(request: Request) -> JSONResponse:
        resnr = _parse_strict_id(request.path_params["resnr"], "resnr")
        body = await _json_body(request)
        return JSONResponse(with_db(lambda c: cancel_reservation(c, resnr, body)))

    async def api_folios(request: Request) -> JSONResponse:
        status = request.query_params.get("status")
        reveal_pii = _parse_query_bool(request.query_params.get("reveal_pii"), cfg.owner_reveal_pii)
        return JSONResponse({"items": with_db(lambda c: list_folios(c, status=status, reveal_pii=reveal_pii))})

    async def api_folio_detail(request: Request) -> JSONResponse:
        rechnr = _parse_strict_id(request.path_params["rechnr"], "rechnr")
        reveal_pii = _parse_query_bool(request.query_params.get("reveal_pii"), cfg.owner_reveal_pii)
        return JSONResponse(with_db(lambda c: get_folio_detail(c, rechnr, reveal_pii=reveal_pii)))

    async def api_folio_post(request: Request) -> JSONResponse:
        rechnr = _parse_strict_id(request.path_params["rechnr"], "rechnr")
        body = await _json_body(request)
        return JSONResponse(with_db(lambda c: post_folio_line(c, rechnr, body)), status_code=201)

    async def api_pos(request: Request) -> JSONResponse:
        if request.method == "POST":
            body = await _json_body(request)
            return JSONResponse(with_db(lambda c: create_pos_transaction(c, body)), status_code=201)
        qp = request.query_params
        data = with_db(
            lambda c: query_pos_transactions(
                c,
                department=qp.get("department", ""),
                date_from=qp.get("date_from", ""),
                date_to=qp.get("date_to", ""),
                search=qp.get("search", ""),
                reveal_pii=qp.get("reveal_pii", "false").lower() == "true",
                limit=_parse_int(qp.get("limit"), 100, 1, 500),
                offset=_parse_int(qp.get("offset"), 0, 0, 100_000),
            )
        )
        return JSONResponse(data)

    async def api_inventory(request: Request) -> JSONResponse:
        if request.method == "POST":
            body = await _json_body(request)
            return JSONResponse(with_db(lambda c: create_inventory_receiving(c, body)), status_code=201)
        qp = request.query_params
        data = with_db(
            lambda c: query_inventory_receivings(
                c,
                supplier=qp.get("supplier", ""),
                main_group=qp.get("main_group", ""),
                search=qp.get("search", ""),
                limit=_parse_int(qp.get("limit"), 100, 1, 500),
                offset=_parse_int(qp.get("offset"), 0, 0, 100_000),
            )
        )
        return JSONResponse(data)

    async def api_drr(request: Request) -> JSONResponse:
        sheet = request.query_params.get("sheet", "Summary")
        snap_raw = request.query_params.get("snapshot_id")
        snap_id = _parse_strict_id(snap_raw, "snapshot_id") if snap_raw else None
        return JSONResponse(with_db(lambda c: get_drr_report(c, sheet=sheet, snapshot_id=snap_id)))

    async def api_night_audit(request: Request) -> JSONResponse:
        body = await _json_body(request)
        audit_date = body.get("audit_date")
        return JSONResponse(with_db(lambda c: run_night_audit_rollup(c, audit_date=audit_date)), status_code=201)

    async def api_rea(request: Request) -> JSONResponse:
        search = request.query_params.get("search", "")
        table_name = request.query_params.get("table", "")
        return JSONResponse(with_db(lambda c: query_rea_schema(c, search=search, table_name=table_name)))

    async def api_print(request: Request) -> PlainTextResponse:
        kind = request.path_params["kind"]
        ref_raw = request.query_params.get("id")
        ref_id = _parse_strict_id(ref_raw, "id") if ref_raw else None
        text = with_db(lambda c: render_vhpprint_text(c, kind, ref_id=ref_id))
        return PlainTextResponse(text)

    # ----------------------------------------------------------------------- Modern REST API v1 (/api/v1/*)

    async def v1_root(request: Request) -> JSONResponse:
        status = with_db(lambda c: get_owner_access_status(c, cfg))
        return v1_ok(
            request,
            {
                "service": cfg.app_name,
                "version": "1.0.0",
                "access_mode": cfg.access_mode,
                "auth_required": cfg.auth_required,
                "data_mode": cfg.data_mode,
                "dummy_data_used": False,
                "dataset_summary": status["dataset_summary"],
                "links": {
                    "self": cfg.api_v1_url,
                    "openapi": cfg.api_openapi_url,
                    "docs": cfg.api_docs_url,
                    "health": f"{cfg.api_v1_url}/health",
                    "health_ready": f"{cfg.api_v1_url}/health/ready",
                    "owner_access": f"{cfg.api_v1_url}/owner/access",
                    "owner_datasets": f"{cfg.api_v1_url}/owner/datasets",
                    "owner_hotel": f"{cfg.api_v1_url}/owner/hotel",
                    "owner_config_profiles": f"{cfg.api_v1_url}/owner/config-profiles",
                    "owner_lnl_templates": f"{cfg.api_v1_url}/owner/lnl-templates",
                    "owner_audit_logs": f"{cfg.api_v1_url}/owner/audit-logs",
                    "owner_sync": f"{cfg.api_v1_url}/owner/sync",
                    "cloud_status": cfg.api_cloud_status_url,
                    "cloud_procedures": cfg.api_cloud_procedures_url,
                    "cloud_access_matrix": f"{cfg.api_v1_url}/cloud/access-matrix",
                    "cloud_test": cfg.api_cloud_test_url,
                    "cloud_query": cfg.api_cloud_query_url,
                    "cloud_batch": f"{cfg.api_v1_url}/cloud/batch",
                    "cloud_sync": cfg.api_cloud_sync_url,
                    "cloud_stream_fo_turnover": f"{cfg.api_v1_url}/cloud/stream/fo-turnover",
                    "cloud_stream_pos_journal": f"{cfg.api_v1_url}/cloud/stream/pos-journal",
                    "cloud_stream_fo_journal": f"{cfg.api_v1_url}/cloud/stream/fo-journal",
                    "cloud_stream_receiving": f"{cfg.api_v1_url}/cloud/stream/receiving",
                    "cloud_stream_occupancy": f"{cfg.api_v1_url}/cloud/stream/occupancy",
                    "cloud_stream_finance": f"{cfg.api_v1_url}/cloud/stream/finance",
                    "mcp": cfg.api_mcp_url if cfg.mcp_enabled else None,
                    "overview": f"{cfg.api_v1_url}/overview",
                    "provenance": f"{cfg.api_v1_url}/provenance",
                    "master": f"{cfg.api_v1_url}/master",
                    "rooms": f"{cfg.api_v1_url}/rooms",
                    "guests": f"{cfg.api_v1_url}/guests",
                    "reservations": f"{cfg.api_v1_url}/reservations",
                    "folios": f"{cfg.api_v1_url}/folios",
                    "pos_transactions": f"{cfg.api_v1_url}/pos/transactions",
                    "pos_summary": f"{cfg.api_v1_url}/pos/summary",
                    "inventory_receivings": f"{cfg.api_v1_url}/inventory/receivings",
                    "inventory_articles": f"{cfg.api_v1_url}/inventory/articles",
                    "drr": f"{cfg.api_v1_url}/drr",
                    "drr_snapshots": f"{cfg.api_v1_url}/drr/snapshots",
                    "night_audit": f"{cfg.api_v1_url}/night-audit",
                    "rea_tables": f"{cfg.api_v1_url}/rea/tables",
                    "rea_relations": f"{cfg.api_v1_url}/rea/relations",
                    "rea_libraries": f"{cfg.api_v1_url}/rea/libraries",
                    "rea_module_edges": f"{cfg.api_v1_url}/rea/module-edges",
                },
            },
        )

    def _require_owner_full_access() -> None:
        if not cfg.owner_full_data_access:
            raise ForbiddenError("Akses penuh dataset owner dinonaktifkan melalui VHP_OWNER_FULL_DATA_ACCESS=false.")

    async def v1_owner_access(request: Request) -> JSONResponse:
        return v1_ok(request, with_db(lambda c: get_owner_access_status(c, cfg)))

    async def v1_owner_datasets(request: Request) -> JSONResponse:
        _require_owner_full_access()
        items = with_db(lambda c: list_owner_datasets(c, cfg.api_v1_url))
        return v1_ok(
            request,
            items,
            meta={
                "total_tables": len(items),
                "total_rows": sum(d["row_count"] for d in items),
                "owner_full_data_access": cfg.owner_full_data_access,
            },
        )

    async def v1_owner_dataset_rows(request: Request) -> JSONResponse:
        _require_owner_full_access()
        table_name = request.path_params["table_name"]
        qp = request.query_params
        limit = _parse_int(qp.get("limit"), def_limit, 1, max_limit)
        offset = _parse_int(qp.get("offset"), 0, 0, 1_000_000)
        reveal_pii = _parse_query_bool(qp.get("reveal_pii"), cfg.owner_reveal_pii)
        res = with_db(
            lambda c: query_owner_dataset(
                c,
                table_name,
                search=qp.get("search", ""),
                sort_by=qp.get("sort_by", ""),
                sort_dir=qp.get("sort_dir", "asc"),
                limit=limit,
                offset=offset,
                reveal_pii=reveal_pii,
            )
        )
        return v1_ok(
            request,
            res["items"],
            meta={
                "table_name": res["table_name"],
                "description": res["description"],
                "origin": res["origin"],
                "columns": res["columns"],
                "total": res["total"],
                "count": res["count"],
                "limit": res["limit"],
                "offset": res["offset"],
                "has_more": res["has_more"],
                "pii_masked": res["pii_masked"],
            },
        )

    async def v1_owner_dataset_export(request: Request) -> Response:
        _require_owner_full_access()
        table_name = request.path_params["table_name"]
        qp = request.query_params
        fmt = qp.get("format", "json")
        reveal_pii = _parse_query_bool(qp.get("reveal_pii"), cfg.owner_reveal_pii)
        # Koneksi khusus per-permintaan (diakses sekuensial oleh iterate_in_threadpool Starlette, bukan konkuren)
        conn = connect_db(cfg.db_path, check_same_thread=False)
        try:
            media_type, filename, chunks = prepare_owner_dataset_export(
                conn,
                table_name,
                fmt=fmt,
                search=qp.get("search", ""),
                sort_by=qp.get("sort_by", ""),
                sort_dir=qp.get("sort_dir", "asc"),
                reveal_pii=reveal_pii,
            )
        except Exception:
            conn.close()
            raise

        def _stream_and_close():
            try:
                yield from chunks
            finally:
                conn.close()

        return StreamingResponse(
            _stream_and_close(),
            media_type=media_type,
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    async def v1_owner_hotel(request: Request) -> JSONResponse:
        if request.method == "PATCH":
            _require_owner_full_access()
            body = await _json_body(request)
            return v1_ok(request, with_db(lambda c: update_hotel_config(c, body)))
        return v1_ok(request, with_db(get_hotel_config))

    async def v1_owner_config_profiles(request: Request) -> JSONResponse:
        _require_owner_full_access()
        include_raw = _parse_query_bool(request.query_params.get("include_raw"), True)
        items = with_db(lambda c: list_config_profiles(c, include_raw=include_raw))
        return v1_ok(request, items, meta={"total": len(items), "count": len(items)})

    async def v1_owner_config_profile_detail(request: Request) -> JSONResponse:
        _require_owner_full_access()
        name = request.path_params["name"]
        return v1_ok(request, with_db(lambda c: get_config_profile(c, name)))

    async def v1_owner_lnl_templates(request: Request) -> JSONResponse:
        _require_owner_full_access()
        qp = request.query_params
        limit = _parse_int(qp.get("limit"), def_limit, 1, max_limit)
        offset = _parse_int(qp.get("offset"), 0, 0, 1_000_000)
        res = with_db(
            lambda c: list_lnl_templates(
                c,
                category=qp.get("category", ""),
                extension=qp.get("extension", ""),
                search=qp.get("search", ""),
                limit=limit,
                offset=offset,
            )
        )
        return v1_ok(
            request,
            res["items"],
            meta={
                "total": res["total"],
                "count": len(res["items"]),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(res["items"]) < res["total"],
            },
            summary={"by_category": res["by_category"]},
        )

    async def v1_owner_audit_logs(request: Request) -> JSONResponse:
        _require_owner_full_access()
        qp = request.query_params
        limit = _parse_int(qp.get("limit"), def_limit, 1, max_limit)
        offset = _parse_int(qp.get("offset"), 0, 0, 1_000_000)
        res = with_db(
            lambda c: list_audit_logs(
                c,
                entity=qp.get("entity", ""),
                action=qp.get("action", ""),
                limit=limit,
                offset=offset,
            )
        )
        return v1_ok(
            request,
            res["items"],
            meta={
                "total": res["total"],
                "count": len(res["items"]),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(res["items"]) < res["total"],
            },
        )

    async def v1_owner_sync(request: Request) -> JSONResponse:
        _require_owner_full_access()
        summary = await run_in_threadpool(bootstrap_from_windows_vhp, cfg, True)
        return v1_ok(
            request,
            summary,
            meta={"synced_from": str(cfg.vhp_source_dir), "readonly_windows_source": cfg.readonly_windows_source},
        )

    async def v1_overview(request: Request) -> JSONResponse:
        return v1_ok(request, with_db(get_dashboard_overview))

    async def v1_provenance(request: Request) -> JSONResponse:
        return v1_ok(request, with_db(get_bootstrap_summary))

    async def v1_master(request: Request) -> JSONResponse:
        return v1_ok(request, with_db(_load_master))

    async def v1_categories(request: Request) -> JSONResponse:
        if request.method == "POST":
            body = await _json_body(request)
            return v1_ok(request, with_db(lambda c: upsert_room_category(c, body)), status_code=201)
        items = with_db(list_room_categories)
        return v1_ok(request, items, meta={"total": len(items), "count": len(items)})

    async def v1_segments(request: Request) -> JSONResponse:
        items = with_db(list_segments)
        return v1_ok(request, items, meta={"total": len(items), "count": len(items)})

    async def v1_departments(request: Request) -> JSONResponse:
        items = with_db(list_departments)
        return v1_ok(request, items, meta={"total": len(items), "count": len(items)})

    async def v1_articles(request: Request) -> JSONResponse:
        qp = request.query_params
        limit = _parse_int(qp.get("limit"), def_limit, 1, max_limit)
        offset = _parse_int(qp.get("offset"), 0, 0, 1_000_000)
        res = with_db(
            lambda c: list_articles(
                c,
                kind=qp.get("kind", ""),
                department=qp.get("department", ""),
                search=qp.get("search", ""),
                limit=limit,
                offset=offset,
            )
        )
        return v1_ok(
            request,
            res["items"],
            meta={
                "total": res["total"],
                "count": len(res["items"]),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(res["items"]) < res["total"],
            },
        )

    async def v1_suppliers(request: Request) -> JSONResponse:
        items = with_db(lambda c: list_suppliers(c, search=request.query_params.get("search", "")))
        return v1_ok(request, items, meta={"total": len(items), "count": len(items)})

    async def v1_inv_articles(request: Request) -> JSONResponse:
        qp = request.query_params
        limit = _parse_int(qp.get("limit"), def_limit, 1, max_limit)
        offset = _parse_int(qp.get("offset"), 0, 0, 1_000_000)
        res = with_db(
            lambda c: list_inv_articles(
                c,
                main_group=qp.get("main_group", ""),
                search=qp.get("search", ""),
                limit=limit,
                offset=offset,
            )
        )
        return v1_ok(
            request,
            res["items"],
            meta={
                "total": res["total"],
                "count": len(res["items"]),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(res["items"]) < res["total"],
            },
        )

    async def v1_rooms(request: Request) -> JSONResponse:
        if request.method == "POST":
            body = await _json_body(request)
            return v1_ok(request, with_db(lambda c: create_room(c, body)), status_code=201)
        hk = request.query_params.get("hk_status")
        cat = request.query_params.get("category")
        items = with_db(lambda c: list_rooms(c, hk_status=hk, category=cat))
        return v1_ok(request, items, meta={"total": len(items), "count": len(items)})

    async def v1_room_detail(request: Request) -> JSONResponse:
        room_no = request.path_params["room_no"]
        if request.method == "PATCH":
            body = await _json_body(request)
            return v1_ok(request, with_db(lambda c: update_room_status(c, room_no, body)))
        return v1_ok(request, with_db(lambda c: get_room(c, room_no)))

    async def v1_guests(request: Request) -> JSONResponse:
        if request.method == "POST":
            body = await _json_body(request)
            return v1_ok(request, with_db(lambda c: create_guest(c, body)), status_code=201)
        qp = request.query_params
        q = qp.get("search", "")
        limit = _parse_int(qp.get("limit"), def_limit, 1, max_limit)
        offset = _parse_int(qp.get("offset"), 0, 0, 1_000_000)
        reveal_pii = _parse_query_bool(qp.get("reveal_pii"), cfg.owner_reveal_pii)

        def _load_guests(conn: sqlite3.Connection) -> tuple[int, list[dict[str, Any]]]:
            return (
                count_guests(conn, search=q, reveal_pii=reveal_pii),
                list_guests(conn, search=q, limit=limit, offset=offset, reveal_pii=reveal_pii),
            )

        total, items = with_db(_load_guests)
        return v1_ok(
            request,
            items,
            meta={
                "total": total,
                "count": len(items),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(items) < total,
                "pii_masked": not reveal_pii,
            },
        )

    async def v1_guest_detail(request: Request) -> JSONResponse:
        gastnr = _parse_strict_id(request.path_params["gastnr"], "gastnr")
        reveal_pii = _parse_query_bool(request.query_params.get("reveal_pii"), cfg.owner_reveal_pii)
        return v1_ok(request, with_db(lambda c: get_guest(c, gastnr, reveal_pii=reveal_pii)), meta={"pii_masked": not reveal_pii})

    async def v1_reservations(request: Request) -> JSONResponse:
        if request.method == "POST":
            body = await _json_body(request)
            return v1_ok(request, with_db(lambda c: create_reservation(c, body)), status_code=201)
        qp = request.query_params
        status = qp.get("status")
        limit = _parse_int(qp.get("limit"), 200, 1, max_limit)
        offset = _parse_int(qp.get("offset"), 0, 0, 1_000_000)
        reveal_pii = _parse_query_bool(qp.get("reveal_pii"), cfg.owner_reveal_pii)

        def _load_reservations(conn: sqlite3.Connection) -> tuple[int, list[dict[str, Any]]]:
            return (
                count_reservations(conn, status=status),
                list_reservations(conn, status=status, limit=limit, offset=offset, reveal_pii=reveal_pii),
            )

        total, items = with_db(_load_reservations)
        return v1_ok(
            request,
            items,
            meta={
                "total": total,
                "count": len(items),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(items) < total,
                "pii_masked": not reveal_pii,
            },
        )

    async def v1_reservation_detail(request: Request) -> JSONResponse:
        resnr = _parse_strict_id(request.path_params["resnr"], "resnr")
        reveal_pii = _parse_query_bool(request.query_params.get("reveal_pii"), cfg.owner_reveal_pii)
        return v1_ok(request, with_db(lambda c: get_reservation(c, resnr, reveal_pii=reveal_pii)), meta={"pii_masked": not reveal_pii})

    async def v1_reservation_checkin(request: Request) -> JSONResponse:
        resnr = _parse_strict_id(request.path_params["resnr"], "resnr")
        body = await _json_body(request)
        return v1_ok(request, with_db(lambda c: checkin_reservation(c, resnr, body)))

    async def v1_reservation_checkout(request: Request) -> JSONResponse:
        resnr = _parse_strict_id(request.path_params["resnr"], "resnr")
        body = await _json_body(request)
        return v1_ok(request, with_db(lambda c: checkout_reservation(c, resnr, body)))

    async def v1_reservation_cancel(request: Request) -> JSONResponse:
        resnr = _parse_strict_id(request.path_params["resnr"], "resnr")
        body = await _json_body(request)
        return v1_ok(request, with_db(lambda c: cancel_reservation(c, resnr, body)))

    async def v1_folios(request: Request) -> JSONResponse:
        status = request.query_params.get("status")
        reveal_pii = _parse_query_bool(request.query_params.get("reveal_pii"), cfg.owner_reveal_pii)
        items = with_db(lambda c: list_folios(c, status=status, reveal_pii=reveal_pii))
        return v1_ok(request, items, meta={"total": len(items), "count": len(items), "pii_masked": not reveal_pii})

    async def v1_folio_detail(request: Request) -> JSONResponse:
        rechnr = _parse_strict_id(request.path_params["rechnr"], "rechnr")
        reveal_pii = _parse_query_bool(request.query_params.get("reveal_pii"), cfg.owner_reveal_pii)
        return v1_ok(request, with_db(lambda c: get_folio_detail(c, rechnr, reveal_pii=reveal_pii)), meta={"pii_masked": not reveal_pii})

    async def v1_folio_post(request: Request) -> JSONResponse:
        rechnr = _parse_strict_id(request.path_params["rechnr"], "rechnr")
        body = await _json_body(request)
        return v1_ok(request, with_db(lambda c: post_folio_line(c, rechnr, body)), status_code=201)

    async def v1_pos(request: Request) -> JSONResponse:
        if request.method == "POST":
            body = await _json_body(request)
            created = with_db(lambda c: create_pos_transaction(c, body, reveal_pii=cfg.owner_reveal_pii))
            return v1_ok(request, created, status_code=201)
        qp = request.query_params
        limit = _parse_int(qp.get("limit"), def_limit, 1, max_limit)
        offset = _parse_int(qp.get("offset"), 0, 0, 1_000_000)
        reveal_pii = _parse_query_bool(qp.get("reveal_pii"), cfg.owner_reveal_pii)
        res = with_db(
            lambda c: query_pos_transactions(
                c,
                department=qp.get("department", ""),
                date_from=qp.get("date_from", ""),
                date_to=qp.get("date_to", ""),
                room_no=qp.get("room_no", ""),
                bill_no=qp.get("bill_no", ""),
                art_no=qp.get("art_no", ""),
                search=qp.get("search", ""),
                reveal_pii=reveal_pii,
                limit=limit,
                offset=offset,
            )
        )
        total = int(res["summary"]["total_rows"] or 0)
        return v1_ok(
            request,
            res["items"],
            meta={
                "total": total,
                "count": len(res["items"]),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(res["items"]) < total,
                "pii_masked": res["pii_masked"],
            },
            summary={"totals": res["summary"], "by_department": res["by_department"]},
        )

    async def v1_pos_summary(request: Request) -> JSONResponse:
        qp = request.query_params
        res = with_db(
            lambda c: get_pos_summary(
                c,
                date_from=qp.get("date_from", ""),
                date_to=qp.get("date_to", ""),
            )
        )
        return v1_ok(request, res)

    async def v1_inventory(request: Request) -> JSONResponse:
        if request.method == "POST":
            body = await _json_body(request)
            return v1_ok(request, with_db(lambda c: create_inventory_receiving(c, body)), status_code=201)
        qp = request.query_params
        limit = _parse_int(qp.get("limit"), def_limit, 1, max_limit)
        offset = _parse_int(qp.get("offset"), 0, 0, 1_000_000)
        res = with_db(
            lambda c: query_inventory_receivings(
                c,
                supplier=qp.get("supplier", ""),
                main_group=qp.get("main_group", ""),
                date_from=qp.get("date_from", ""),
                date_to=qp.get("date_to", ""),
                search=qp.get("search", ""),
                limit=limit,
                offset=offset,
            )
        )
        total = int(res["summary"]["total_rows"] or 0)
        return v1_ok(
            request,
            res["items"],
            meta={
                "total": total,
                "count": len(res["items"]),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(res["items"]) < total,
            },
            summary={"totals": res["summary"], "by_supplier": res["by_supplier"]},
        )

    async def v1_drr(request: Request) -> JSONResponse:
        sheet = request.query_params.get("sheet", "Summary")
        snap_raw = request.query_params.get("snapshot_id")
        snap_id = _parse_strict_id(snap_raw, "snapshot_id") if snap_raw else None
        return v1_ok(request, with_db(lambda c: get_drr_report(c, sheet=sheet, snapshot_id=snap_id)))

    async def v1_drr_snapshots(request: Request) -> JSONResponse:
        items = with_db(list_drr_snapshots)
        return v1_ok(request, items, meta={"total": len(items), "count": len(items)})

    async def v1_night_audit(request: Request) -> JSONResponse:
        body = await _json_body(request)
        audit_date = body.get("audit_date")
        return v1_ok(request, with_db(lambda c: run_night_audit_rollup(c, audit_date=audit_date)), status_code=201)

    async def v1_rea_tables(request: Request) -> JSONResponse:
        qp = request.query_params
        limit = _parse_int(qp.get("limit"), def_limit, 1, max_limit)
        offset = _parse_int(qp.get("offset"), 0, 0, 1_000_000)
        include_system = _parse_query_bool(qp.get("include_system"), False)
        res = with_db(
            lambda c: query_rea_tables_paginated(
                c,
                search=qp.get("search", ""),
                include_system=include_system,
                limit=limit,
                offset=offset,
            )
        )
        return v1_ok(
            request,
            res["items"],
            meta={
                "total": res["total"],
                "count": len(res["items"]),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(res["items"]) < res["total"],
                "include_system": include_system,
            },
        )

    async def v1_rea_table_detail(request: Request) -> JSONResponse:
        tname = request.path_params["table_name"]
        return v1_ok(request, with_db(lambda c: query_rea_schema(c, table_name=tname)))

    async def v1_rea_relations(request: Request) -> JSONResponse:
        qp = request.query_params
        limit = _parse_int(qp.get("limit"), def_limit, 1, max_limit)
        offset = _parse_int(qp.get("offset"), 0, 0, 1_000_000)
        res = with_db(
            lambda c: query_rea_relations(
                c,
                source_table=qp.get("source_table", ""),
                target_table=qp.get("target_table", ""),
                join_column=qp.get("join_column", ""),
                limit=limit,
                offset=offset,
            )
        )
        return v1_ok(
            request,
            res["items"],
            meta={
                "total": res["total"],
                "count": len(res["items"]),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(res["items"]) < res["total"],
            },
        )

    async def v1_rea_libraries(request: Request) -> JSONResponse:
        items = with_db(query_rea_libraries)
        return v1_ok(request, items, meta={"total": len(items), "count": len(items)})

    async def v1_rea_module_edges(request: Request) -> JSONResponse:
        qp = request.query_params
        limit = _parse_int(qp.get("limit"), def_limit, 1, max_limit)
        offset = _parse_int(qp.get("offset"), 0, 0, 1_000_000)
        res = with_db(
            lambda c: query_rea_module_edges(
                c,
                caller=qp.get("caller", ""),
                callee=qp.get("callee", ""),
                layer_edge=qp.get("layer_edge", ""),
                limit=limit,
                offset=offset,
            )
        )
        return v1_ok(
            request,
            res["items"],
            meta={
                "total": res["total"],
                "count": len(res["items"]),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(res["items"]) < res["total"],
            },
        )

    # ----------------------------------------------------------------------- VHP Cloud Read-Only Connector (/api/v1/cloud/*)

    async def v1_cloud_status(request: Request) -> JSONResponse:
        probe_tcp = _parse_query_bool(request.query_params.get("probe"), True)
        status = await run_in_threadpool(lambda: with_db(lambda c: get_cloud_connection_status(c, cfg, probe_tcp=probe_tcp)))
        return v1_ok(request, status)

    async def v1_cloud_procedures(request: Request) -> JSONResponse:
        qp = request.query_params
        limit = _parse_int(qp.get("limit"), def_limit, 1, max_limit)
        offset = _parse_int(qp.get("offset"), 0, 0, 1_000_000)
        verified_only = _parse_query_bool(qp.get("verified_only"), False)
        executable_only = _parse_query_bool(qp.get("executable_only"), False)
        res = with_db(
            lambda c: list_cloud_readonly_procedures(
                c,
                search=qp.get("search", ""),
                domain=qp.get("domain", ""),
                verified_only=verified_only,
                executable_only=executable_only,
                limit=limit,
                offset=offset,
            )
        )
        return v1_ok(
            request,
            res["items"],
            meta={
                "total": res["total"],
                "verified_total": res["verified_total"],
                "rcode_verified_total": res["rcode_verified_total"],
                "live_allowed_total": res["live_allowed_total"],
                "blocked_write_risk_total": res["blocked_write_risk_total"],
                "count": len(res["items"]),
                "limit": limit,
                "offset": offset,
                "has_more": offset + len(res["items"]) < res["total"],
                "readonly_policy": "STRICT_ALLOWLIST_READ_ONLY",
            },
        )

    async def v1_cloud_procedure_detail(request: Request) -> JSONResponse:
        proc_name = request.path_params["proc_name"]
        return v1_ok(request, with_db(lambda c: get_cloud_procedure_contract(c, proc_name)))

    async def v1_cloud_access_matrix(request: Request) -> JSONResponse:
        probe_live = _parse_query_bool(request.query_params.get("probe_live"), False)
        res = await run_in_threadpool(lambda: with_db(lambda c: get_cloud_access_matrix(c, cfg, probe_live=probe_live)))
        return v1_ok(request, res)

    async def v1_cloud_test(request: Request) -> JSONResponse:
        res = await run_in_threadpool(lambda: with_db(lambda c: test_cloud_connection(c, cfg)))
        return v1_ok(request, res)

    async def v1_cloud_query(request: Request) -> JSONResponse:
        body = await _json_body(request)
        proc = body.get("procedure")
        if not isinstance(proc, str) or not proc.strip():
            raise ValidationError("Kolom 'procedure' wajib berupa string nama prosedur read-*bl.p.")
        input_values = body.get("inputs")
        if input_values is not None and not isinstance(input_values, dict):
            raise ValidationError("Kolom 'inputs' harus berupa objek JSON.")
        custom_params = body.get("params")
        if custom_params is not None and not isinstance(custom_params, list):
            raise ValidationError("Kolom 'params' harus berupa array spesifikasi parameter.")
        res = await run_in_threadpool(
            lambda: with_db(
                lambda c: call_cloud_readonly_procedure(
                    c,
                    cfg,
                    procedure=proc,
                    input_values=input_values,
                    custom_params=custom_params,
                )
            )
        )
        return v1_ok(request, res)

    async def v1_cloud_batch(request: Request) -> JSONResponse:
        body = await _json_body(request)
        calls = body.get("calls")
        if not isinstance(calls, list):
            raise ValidationError("Kolom 'calls' wajib berupa array panggilan prosedur read-*bl.p.")
        res = await run_in_threadpool(lambda: with_db(lambda c: call_cloud_readonly_batch_public(c, cfg, calls)))
        return v1_ok(request, res)

    async def v1_cloud_sync(request: Request) -> JSONResponse:
        body = await _json_body(request)
        targets = body.get("procedures")
        if targets is not None and (not isinstance(targets, list) or not all(isinstance(x, str) for x in targets)):
            raise ValidationError("Kolom 'procedures' harus berupa daftar string nama prosedur read-*bl.p.")
        res = await run_in_threadpool(lambda: with_db(lambda c: sync_cloud_readonly_to_local(c, cfg, targets=targets)))
        return v1_ok(request, res)

    async def v1_cloud_stream_fo_turnover(request: Request) -> JSONResponse:
        rdate = request.query_params.get("report_date")
        res = await run_in_threadpool(lambda: with_db(lambda c: fetch_cloud_fo_turnover(c, cfg, report_date=rdate)))
        return v1_ok(request, res)

    async def v1_cloud_stream_pos_journal(request: Request) -> JSONResponse:
        qp = request.query_params
        inc65 = _parse_query_bool(qp.get("include_article_turnover"), True)
        res = await run_in_threadpool(
            lambda: with_db(
                lambda c: fetch_cloud_pos_journal(
                    c,
                    cfg,
                    date_from=qp.get("date_from"),
                    date_to=qp.get("date_to"),
                    include_article_turnover=inc65,
                )
            )
        )
        return v1_ok(request, res)

    async def v1_cloud_stream_fo_journal(request: Request) -> JSONResponse:
        qp = request.query_params
        res = await run_in_threadpool(
            lambda: with_db(
                lambda c: fetch_cloud_fo_journal(c, cfg, date_from=qp.get("date_from"), date_to=qp.get("date_to"))
            )
        )
        return v1_ok(request, res)

    async def v1_cloud_stream_receiving(request: Request) -> JSONResponse:
        qp = request.query_params
        res = await run_in_threadpool(
            lambda: with_db(
                lambda c: fetch_cloud_receiving_gl(c, cfg, date_from=qp.get("date_from"), date_to=qp.get("date_to"))
            )
        )
        return v1_ok(request, res)

    async def v1_cloud_stream_occupancy(request: Request) -> JSONResponse:
        mask_pii = _parse_query_bool(request.query_params.get("mask_pii"), not cfg.owner_reveal_pii)
        res = await run_in_threadpool(lambda: with_db(lambda c: fetch_cloud_occupancy_snapshot(c, cfg, mask_pii=mask_pii)))
        return v1_ok(request, res)

    async def v1_cloud_stream_finance(request: Request) -> JSONResponse:
        qp = request.query_params
        inc_coa = _parse_query_bool(qp.get("include_coa"), True)
        inc_j = _parse_query_bool(qp.get("include_journals"), True)
        inc_ar = _parse_query_bool(qp.get("include_ar"), True)
        jlim = _parse_int(qp.get("journal_limit"), 200, 1, 2000)
        mask_pii = _parse_query_bool(qp.get("mask_pii"), True)
        res = await run_in_threadpool(
            lambda: with_db(
                lambda c: fetch_cloud_finance_gl_ar(
                    c,
                    cfg,
                    include_coa=inc_coa,
                    include_journals=inc_j,
                    include_ar=inc_ar,
                    journal_limit=jlim,
                    mask_pii=mask_pii,
                )
            )
        )
        return v1_ok(request, res)

    async def v1_cloud_stream_night_audit(request: Request) -> JSONResponse:
        rf = _parse_strict_id(request.path_params["rf"], "rf", minimum=1, maximum=200)
        rdate = request.query_params.get("report_date")
        mask_pii = _parse_query_bool(request.query_params.get("mask_pii"), True)
        res = await run_in_threadpool(
            lambda: with_db(lambda c: fetch_cloud_night_audit_report(c, cfg, rf=rf, report_date=rdate, mask_pii=mask_pii))
        )
        return v1_ok(request, res)

    async def mcp_endpoint(request: Request) -> Response:
        return await mcp_http_endpoint(request, cfg)

    # ----------------------------------------------------------------------- Frontend & Assets

    async def index_page(_request: Request) -> FileResponse:
        return FileResponse(cfg.web_dir / "index.html")

    async def favicon(_request: Request) -> Response:
        logo = cfg.assets_dir / "VHP-LOGO.jpg"
        if logo.is_file():
            return FileResponse(logo, media_type="image/jpeg")
        return Response(status_code=204)

    routes: list[Any] = [
        Route("/health", health, methods=["GET"]),
        Route("/health/ready", health_ready, methods=["GET"]),
        Route("/openapi.json", openapi_json, methods=["GET"]),
        Route("/docs", api_docs_page, methods=["GET"]),
        # Legacy API (/api/*)
        Route("/api/overview", api_overview, methods=["GET"]),
        Route("/api/provenance", api_provenance, methods=["GET"]),
        Route("/api/master", api_master_reference, methods=["GET"]),
        Route("/api/categories", api_categories, methods=["GET", "POST"]),
        Route("/api/rooms", api_rooms, methods=["GET", "POST"]),
        Route("/api/rooms/{room_no}", api_room_update, methods=["PATCH"]),
        Route("/api/guests", api_guests, methods=["GET", "POST"]),
        Route("/api/reservations", api_reservations, methods=["GET", "POST"]),
        Route("/api/reservations/{resnr}", api_reservation_detail, methods=["GET"]),
        Route("/api/reservations/{resnr}/checkin", api_reservation_checkin, methods=["POST"]),
        Route("/api/reservations/{resnr}/checkout", api_reservation_checkout, methods=["POST"]),
        Route("/api/reservations/{resnr}/cancel", api_reservation_cancel, methods=["POST"]),
        Route("/api/folios", api_folios, methods=["GET"]),
        Route("/api/folios/{rechnr}", api_folio_detail, methods=["GET"]),
        Route("/api/folios/{rechnr}/lines", api_folio_post, methods=["POST"]),
        Route("/api/pos/transactions", api_pos, methods=["GET", "POST"]),
        Route("/api/inventory/receivings", api_inventory, methods=["GET", "POST"]),
        Route("/api/drr", api_drr, methods=["GET"]),
        Route("/api/night-audit", api_night_audit, methods=["POST"]),
        Route("/api/rea", api_rea, methods=["GET"]),
        Route("/api/print/{kind}", api_print, methods=["GET"]),
        # Modern REST API v1 (/api/v1/*)
        Route(f"{prefix}", v1_root, methods=["GET"]),
        Route(f"{prefix}/", v1_root, methods=["GET"]),
        Route(f"{prefix}/health", health, methods=["GET"]),
        Route(f"{prefix}/health/ready", health_ready, methods=["GET"]),
        Route(f"{prefix}/openapi.json", openapi_json, methods=["GET"]),
        Route(f"{prefix}/docs", api_docs_page, methods=["GET"]),
        Route(f"{prefix}/owner/access", v1_owner_access, methods=["GET"]),
        Route(f"{prefix}/owner/datasets", v1_owner_datasets, methods=["GET"]),
        Route(f"{prefix}/owner/datasets/{{table_name}}", v1_owner_dataset_rows, methods=["GET"]),
        Route(f"{prefix}/owner/datasets/{{table_name}}/export", v1_owner_dataset_export, methods=["GET"]),
        Route(f"{prefix}/owner/hotel", v1_owner_hotel, methods=["GET", "PATCH"]),
        Route(f"{prefix}/owner/config-profiles", v1_owner_config_profiles, methods=["GET"]),
        Route(f"{prefix}/owner/config-profiles/{{name}}", v1_owner_config_profile_detail, methods=["GET"]),
        Route(f"{prefix}/owner/lnl-templates", v1_owner_lnl_templates, methods=["GET"]),
        Route(f"{prefix}/owner/audit-logs", v1_owner_audit_logs, methods=["GET"]),
        Route(f"{prefix}/owner/sync", v1_owner_sync, methods=["POST"]),
        Route(f"{prefix}/cloud/status", v1_cloud_status, methods=["GET"]),
        Route(f"{prefix}/cloud/procedures", v1_cloud_procedures, methods=["GET"]),
        Route(f"{prefix}/cloud/procedures/{{proc_name}}", v1_cloud_procedure_detail, methods=["GET"]),
        Route(f"{prefix}/cloud/access-matrix", v1_cloud_access_matrix, methods=["GET"]),
        Route(f"{prefix}/cloud/test", v1_cloud_test, methods=["POST"]),
        Route(f"{prefix}/cloud/query", v1_cloud_query, methods=["POST"]),
        Route(f"{prefix}/cloud/batch", v1_cloud_batch, methods=["POST"]),
        Route(f"{prefix}/cloud/sync", v1_cloud_sync, methods=["POST"]),
        Route(f"{prefix}/cloud/stream/fo-turnover", v1_cloud_stream_fo_turnover, methods=["GET"]),
        Route(f"{prefix}/cloud/stream/pos-journal", v1_cloud_stream_pos_journal, methods=["GET"]),
        Route(f"{prefix}/cloud/stream/fo-journal", v1_cloud_stream_fo_journal, methods=["GET"]),
        Route(f"{prefix}/cloud/stream/receiving", v1_cloud_stream_receiving, methods=["GET"]),
        Route(f"{prefix}/cloud/stream/occupancy", v1_cloud_stream_occupancy, methods=["GET"]),
        Route(f"{prefix}/cloud/stream/finance", v1_cloud_stream_finance, methods=["GET"]),
        Route(f"{prefix}/cloud/stream/night-audit/{{rf}}", v1_cloud_stream_night_audit, methods=["GET"]),
        Route(f"{prefix}/overview", v1_overview, methods=["GET"]),
        Route(f"{prefix}/provenance", v1_provenance, methods=["GET"]),
        Route(f"{prefix}/master", v1_master, methods=["GET"]),
        Route(f"{prefix}/categories", v1_categories, methods=["GET", "POST"]),
        Route(f"{prefix}/segments", v1_segments, methods=["GET"]),
        Route(f"{prefix}/departments", v1_departments, methods=["GET"]),
        Route(f"{prefix}/articles", v1_articles, methods=["GET"]),
        Route(f"{prefix}/suppliers", v1_suppliers, methods=["GET"]),
        Route(f"{prefix}/inventory/articles", v1_inv_articles, methods=["GET"]),
        Route(f"{prefix}/rooms", v1_rooms, methods=["GET", "POST"]),
        Route(f"{prefix}/rooms/{{room_no}}", v1_room_detail, methods=["GET", "PATCH"]),
        Route(f"{prefix}/guests", v1_guests, methods=["GET", "POST"]),
        Route(f"{prefix}/guests/{{gastnr}}", v1_guest_detail, methods=["GET"]),
        Route(f"{prefix}/reservations", v1_reservations, methods=["GET", "POST"]),
        Route(f"{prefix}/reservations/{{resnr}}", v1_reservation_detail, methods=["GET"]),
        Route(f"{prefix}/reservations/{{resnr}}/checkin", v1_reservation_checkin, methods=["POST"]),
        Route(f"{prefix}/reservations/{{resnr}}/checkout", v1_reservation_checkout, methods=["POST"]),
        Route(f"{prefix}/reservations/{{resnr}}/cancel", v1_reservation_cancel, methods=["POST"]),
        Route(f"{prefix}/folios", v1_folios, methods=["GET"]),
        Route(f"{prefix}/folios/{{rechnr}}", v1_folio_detail, methods=["GET"]),
        Route(f"{prefix}/folios/{{rechnr}}/lines", v1_folio_post, methods=["POST"]),
        Route(f"{prefix}/pos/transactions", v1_pos, methods=["GET", "POST"]),
        Route(f"{prefix}/pos/summary", v1_pos_summary, methods=["GET"]),
        Route(f"{prefix}/inventory/receivings", v1_inventory, methods=["GET", "POST"]),
        Route(f"{prefix}/drr", v1_drr, methods=["GET"]),
        Route(f"{prefix}/drr/snapshots", v1_drr_snapshots, methods=["GET"]),
        Route(f"{prefix}/night-audit", v1_night_audit, methods=["POST"]),
        Route(f"{prefix}/rea/tables", v1_rea_tables, methods=["GET"]),
        Route(f"{prefix}/rea/tables/{{table_name}}", v1_rea_table_detail, methods=["GET"]),
        Route(f"{prefix}/rea/relations", v1_rea_relations, methods=["GET"]),
        Route(f"{prefix}/rea/libraries", v1_rea_libraries, methods=["GET"]),
        Route(f"{prefix}/rea/module-edges", v1_rea_module_edges, methods=["GET"]),
        Route(f"{prefix}/print/{{kind}}", api_print, methods=["GET"]),
    ]

    if cfg.mcp_enabled:
        routes.append(Route(cfg.mcp_path, mcp_endpoint, methods=["GET", "POST"]))

    if not cfg.headless_mode:
        routes.insert(0, Route("/", index_page, methods=["GET"]))
        routes.insert(1, Route("/favicon.ico", favicon, methods=["GET"]))
        if cfg.web_dir.is_dir():
            routes.append(Mount("/static", app=StaticFiles(directory=str(cfg.web_dir)), name="static"))
        cfg.assets_dir.mkdir(parents=True, exist_ok=True)
        routes.append(Mount("/assets", app=StaticFiles(directory=str(cfg.assets_dir)), name="assets"))

    middleware = [
        Middleware(
            CORSMiddleware,
            allow_origins=list(cfg.cors_origins),
            allow_credentials=False,
            allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
            allow_headers=["Authorization", "Content-Type", "X-API-Key", "X-Request-Id", "Mcp-Session-Id"],
            expose_headers=[
                "X-Request-Id",
                "X-API-Version",
                "X-VHP-Access-Mode",
                "X-VHP-Data-Source",
                "Mcp-Method",
                "Mcp-Name",
            ],
        ),
        Middleware(_ApiContextAndAuthMiddleware, settings=cfg),
    ]

    return Starlette(
        debug=False,
        routes=routes,
        middleware=middleware,
        exception_handlers={
            DomainError: domain_error_handler,
            StarletteHTTPException: http_exception_handler,
        },
    )


def get_asgi_app() -> Starlette:
    return create_app()

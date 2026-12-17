"""Konfigurasi runtime vhp-linux tervalidasi (pydantic-settings v2 + berkas .env).

Menjamin:
- Seluruh konfigurasi API modern dan konektor VHP Cloud baca-saja dibaca dari
  /home/user/Documents/e1-vhp/.env (Zero Hardcode).
- Sumber lokal Windows e1-VHP selalu bersifat baca-saja (VHP_READONLY_WINDOWS_SOURCE=true).
- Koneksi VHP Cloud AppServer (54.151.254.231:3101) dikunci ketat baca-saja
  (VHP_CLOUD_READONLY=true) dan hanya melalui allowlist prosedur read-*bl.p
  dengan autentikasi akun VHP sah milik pemilik.
- Mode akses owner tanpa login (VHP_AUTH_REQUIRED=false) hanya diizinkan pada host loopback.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal
from urllib.parse import urlparse

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

LOOPBACK_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost", "::1"})


def is_loopback_host(host: str) -> bool:
    return host.strip().lower() in LOOPBACK_HOSTS


def _format_host_for_url(host: str) -> str:
    cleaned = host.strip()
    if ":" in cleaned and not cleaned.startswith("["):
        return f"[{cleaned}]"
    return cleaned


class _EnvConfig(BaseSettings):
    model_config = SettingsConfigDict(
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    vhp_app_name: str = Field(default="e1-VHP Ubuntu Modern API")
    vhp_app_env: str = Field(default="local")
    vhp_data_mode: Literal["cloud_readonly_pure", "cloud_readonly_hybrid", "real_local_copy"] = Field(
        default="cloud_readonly_pure"
    )
    vhp_headless_mode: bool = Field(default=False)
    vhp_mcp_enabled: bool = Field(default=True)
    vhp_mcp_path: str = Field(default="/mcp")

    vhp_source_dir: Path | None = Field(default=None)
    vhp_readonly_windows_source: bool = Field(default=True)

    # Konfigurasi konektor VHP Cloud AppServer (WAJIB BACA-SAJA untuk jalur sinkronisasi rutin)
    vhp_cloud_sync_enabled: bool = Field(default=True)
    vhp_cloud_readonly: bool = Field(default=True)
    # Aktivasi opsional jalur tulis terisolasi khusus F&B Recipe (Slot 53 VHP; default nonaktif / fail-closed)
    vhp_cloud_recipe_write_enabled: bool = Field(default=False)
    vhp_cloud_host: str = Field(default="54.151.254.231")
    vhp_cloud_port: int = Field(default=3101, ge=1, le=65535)
    vhp_cloud_protocol: Literal["AppServerDC", "AppServerDCS"] = Field(default="AppServerDC")
    vhp_cloud_session_model: Literal["session-free", "session-managed"] = Field(default="session-free")
    vhp_cloud_ssl: bool = Field(default=False)
    vhp_cloud_connect_timeout_ms: int = Field(default=5000, ge=500, le=30000)
    vhp_cloud_pos_history_days: int = Field(default=30, ge=1, le=365)
    vhp_cloud_runtime_dir: Path | None = Field(default=None)
    vhp_cloud_o4glrt_jar: Path | None = Field(default=None)
    vhp_cloud_userinit: str = Field(default="")
    vhp_cloud_username: str = Field(default="")
    vhp_cloud_password: str = Field(default="")

    vhp_linux_data_dir: Path | None = Field(default=None)
    vhp_linux_db_path: Path | None = Field(default=None)

    vhp_linux_host: str = Field(default="127.0.0.1")
    vhp_linux_port: int = Field(default=8090, ge=1, le=65535)
    vhp_api_prefix: str = Field(default="/api/v1")
    vhp_api_base_url: str = Field(default="")
    vhp_api_v1_url: str = Field(default="")
    vhp_api_openapi_url: str = Field(default="")
    vhp_api_docs_url: str = Field(default="")
    vhp_api_mcp_url: str = Field(default="")
    vhp_api_owner_catalog_url: str = Field(default="")
    vhp_api_cloud_status_url: str = Field(default="")
    vhp_api_cloud_procedures_url: str = Field(default="")
    vhp_api_cloud_test_url: str = Field(default="")
    vhp_api_cloud_query_url: str = Field(default="")
    vhp_api_cloud_sync_url: str = Field(default="")

    vhp_access_mode: Literal["owner_local", "api_key"] = Field(default="owner_local")
    vhp_auth_required: bool = Field(default=False)
    vhp_owner_full_data_access: bool = Field(default=True)
    vhp_owner_reveal_pii: bool = Field(default=True)
    vhp_api_key: str = Field(default="")

    vhp_api_default_limit: int = Field(default=100, ge=1, le=50000)
    vhp_api_max_limit: int = Field(default=10000, ge=100, le=50000)
    vhp_api_cors_origins: str = Field(
        default=(
            "http://127.0.0.1:8090,http://localhost:8090,"
            "http://127.0.0.1:3000,http://localhost:3000,"
            "http://127.0.0.1:3001,http://localhost:3001,"
            "http://127.0.0.1:3002,http://localhost:3002,"
            "http://127.0.0.1:5173,http://localhost:5173"
        )
    )

    @model_validator(mode="after")
    def _validate_invariants(self) -> _EnvConfig:
        if not self.vhp_readonly_windows_source:
            raise ValueError(
                "VHP_READONLY_WINDOWS_SOURCE wajib bernilai true agar berkas asli Windows e1-VHP tidak berubah."
            )
        if not self.vhp_cloud_readonly:
            raise ValueError(
                "VHP_CLOUD_READONLY wajib bernilai true: seluruh operasi tulis/ubah/hapus ke VHP Cloud AppServer "
                "dilarang keras agar tidak ada data cloud yang hilang."
            )
        if not self.vhp_cloud_host.strip():
            raise ValueError("VHP_CLOUD_HOST tidak boleh kosong.")
        if self.vhp_access_mode == "api_key" and not self.vhp_auth_required:
            raise ValueError("VHP_ACCESS_MODE=api_key mewajibkan VHP_AUTH_REQUIRED=true.")
        if self.vhp_auth_required:
            if len(self.vhp_api_key.strip()) < 8:
                raise ValueError("VHP_API_KEY minimal 8 karakter wajib diisi saat VHP_AUTH_REQUIRED=true.")
        elif not is_loopback_host(self.vhp_linux_host):
            raise ValueError(
                f"Mode akses owner tanpa login (VHP_AUTH_REQUIRED=false) hanya diizinkan pada host loopback "
                f"(127.0.0.1, localhost, ::1), bukan {self.vhp_linux_host!r}."
            )
        if self.vhp_api_default_limit > self.vhp_api_max_limit:
            raise ValueError(
                f"VHP_API_DEFAULT_LIMIT ({self.vhp_api_default_limit}) tidak boleh melebihi "
                f"VHP_API_MAX_LIMIT ({self.vhp_api_max_limit})."
            )
        raw_prefix = self.vhp_api_prefix.strip()
        if any(ch.isspace() or ch in "?#" for ch in raw_prefix) or "//" in raw_prefix:
            raise ValueError(f"VHP_API_PREFIX tidak valid: {self.vhp_api_prefix!r}.")
        norm_prefix = "/" + raw_prefix.strip("/")
        if norm_prefix in ("/", "/api"):
            raise ValueError(
                f"VHP_API_PREFIX ({norm_prefix!r}) tidak boleh '/' atau '/api' karena bertabrakan dengan rute legacy."
            )
        return self


@dataclass(frozen=True)
class Settings:
    vhp_source_dir: Path
    data_dir: Path
    db_path: Path
    assets_dir: Path
    web_dir: Path
    host: str
    port: int
    app_name: str = "e1-VHP Ubuntu Modern API"
    app_env: str = "local"
    data_mode: str = "cloud_readonly_pure"
    headless_mode: bool = False
    mcp_enabled: bool = True
    mcp_path: str = "/mcp"
    readonly_windows_source: bool = True
    cloud_sync_enabled: bool = True
    cloud_readonly: bool = True
    cloud_recipe_write_enabled: bool = False
    cloud_host: str = "54.151.254.231"
    cloud_port: int = 3101
    cloud_protocol: str = "AppServerDC"
    cloud_session_model: str = "session-free"
    cloud_ssl: bool = False
    cloud_connect_timeout_ms: int = 5000
    cloud_pos_history_days: int = 30
    cloud_runtime_dir: Path = Path(".")
    cloud_o4glrt_jar: Path = Path(".")
    cloud_userinit: str = ""
    cloud_username: str = ""
    cloud_password: str = ""
    api_prefix: str = "/api/v1"
    api_base_url: str = "http://127.0.0.1:8090"
    api_v1_url: str = "http://127.0.0.1:8090/api/v1"
    api_openapi_url: str = "http://127.0.0.1:8090/openapi.json"
    api_docs_url: str = "http://127.0.0.1:8090/docs"
    api_mcp_url: str = "http://127.0.0.1:8090/mcp"
    api_owner_catalog_url: str = "http://127.0.0.1:8090/api/v1/owner/datasets"
    api_cloud_status_url: str = "http://127.0.0.1:8090/api/v1/cloud/status"
    api_cloud_procedures_url: str = "http://127.0.0.1:8090/api/v1/cloud/procedures"
    api_cloud_test_url: str = "http://127.0.0.1:8090/api/v1/cloud/test"
    api_cloud_query_url: str = "http://127.0.0.1:8090/api/v1/cloud/query"
    api_cloud_sync_url: str = "http://127.0.0.1:8090/api/v1/cloud/sync"
    access_mode: str = "owner_local"
    auth_required: bool = False
    owner_full_data_access: bool = True
    owner_reveal_pii: bool = True
    api_key: str = ""
    api_default_limit: int = 100
    api_max_limit: int = 10000
    cors_origins: tuple[str, ...] = ()
    env_file: Path | None = None

    @property
    def cloud_appserver_url(self) -> str:
        scheme = "AppServerDCS" if self.cloud_ssl or self.cloud_protocol == "AppServerDCS" else "AppServerDC"
        return f"{scheme}://{_format_host_for_url(self.cloud_host)}:{self.cloud_port}"

    @property
    def cloud_credentials_configured(self) -> bool:
        has_identity = bool(self.cloud_userinit.strip() or self.cloud_username.strip())
        return has_identity and bool(self.cloud_password.strip())

    def public_dict(self) -> dict[str, Any]:
        """Ringkasan konfigurasi aktif yang aman ditampilkan (tanpa mencetak VHP_API_KEY atau VHP_CLOUD_PASSWORD)."""
        return {
            "app_name": self.app_name,
            "app_env": self.app_env,
            "data_mode": self.data_mode,
            "headless_mode": self.headless_mode,
            "mcp_enabled": self.mcp_enabled,
            "mcp_path": self.mcp_path,
            "readonly_windows_source": self.readonly_windows_source,
            "cloud_sync_enabled": self.cloud_sync_enabled,
            "cloud_readonly": self.cloud_readonly,
            "cloud_recipe_write_enabled": self.cloud_recipe_write_enabled,
            "cloud_host": self.cloud_host,
            "cloud_port": self.cloud_port,
            "cloud_protocol": self.cloud_protocol,
            "cloud_session_model": self.cloud_session_model,
            "cloud_ssl": self.cloud_ssl,
            "cloud_appserver_url": self.cloud_appserver_url,
            "cloud_connect_timeout_ms": self.cloud_connect_timeout_ms,
            "cloud_pos_history_days": self.cloud_pos_history_days,
            "cloud_runtime_dir": str(self.cloud_runtime_dir),
            "cloud_o4glrt_jar": str(self.cloud_o4glrt_jar),
            "cloud_userinit_configured": bool(self.cloud_userinit.strip()),
            "cloud_username_configured": bool(self.cloud_username.strip()),
            "cloud_password_configured": bool(self.cloud_password.strip()),
            "cloud_credentials_configured": self.cloud_credentials_configured,
            "vhp_source_dir": str(self.vhp_source_dir),
            "data_dir": str(self.data_dir),
            "db_path": str(self.db_path),
            "env_file": str(self.env_file) if self.env_file else None,
            "host": self.host,
            "port": self.port,
            "api_prefix": self.api_prefix,
            "api_base_url": self.api_base_url,
            "api_v1_url": self.api_v1_url,
            "api_openapi_url": self.api_openapi_url,
            "api_docs_url": self.api_docs_url,
            "api_mcp_url": self.api_mcp_url,
            "api_owner_catalog_url": self.api_owner_catalog_url,
            "api_cloud_status_url": self.api_cloud_status_url,
            "api_cloud_procedures_url": self.api_cloud_procedures_url,
            "api_cloud_test_url": self.api_cloud_test_url,
            "api_cloud_query_url": self.api_cloud_query_url,
            "api_cloud_sync_url": self.api_cloud_sync_url,
            "access_mode": self.access_mode,
            "auth_required": self.auth_required,
            "api_key_configured": bool(self.api_key.strip()),
            "owner_full_data_access": self.owner_full_data_access,
            "owner_reveal_pii": self.owner_reveal_pii,
            "api_default_limit": self.api_default_limit,
            "api_max_limit": self.api_max_limit,
            "cors_origins": list(self.cors_origins),
        }


def _normalize_prefix(prefix: str) -> str:
    cleaned = "/" + prefix.strip().strip("/")
    return cleaned if cleaned != "/" else "/api/v1"


def load_settings(
    vhp_source_dir: Path | None = None,
    data_dir: Path | None = None,
    *,
    db_path: Path | None = None,
    env_file: Path | None = None,
    **overrides: Any,
) -> Settings:
    """Memuat konfigurasi tervalidasi dari berkas .env root e1-vhp dan variabel lingkungan."""
    package_root = Path(__file__).resolve().parent.parent
    workspace_root = package_root.parent
    if env_file is not None:
        resolved_env_file = env_file.resolve()
    else:
        env_override = os.environ.get("VHP_ENV_FILE", "").strip()
        candidates = []
        if env_override:
            candidates.append(Path(env_override).expanduser())
        candidates.extend(
            [
                package_root / ".env",
                workspace_root / ".env",
                workspace_root / ".env.local",
                workspace_root / ".env.development.local",
            ]
        )
        resolved_env_file = next((c.resolve() for c in candidates if c.is_file()), (workspace_root / ".env").resolve())

    env_kwargs: dict[str, Any] = dict(overrides)
    if resolved_env_file.is_file():
        cfg_env = _EnvConfig(_env_file=str(resolved_env_file), **env_kwargs)
    else:
        cfg_env = _EnvConfig(_env_file=None, **env_kwargs)

    src = (vhp_source_dir or cfg_env.vhp_source_dir or workspace_root).resolve()
    dst = (data_dir or cfg_env.vhp_linux_data_dir or (package_root / "data")).resolve()

    if db_path is not None:
        resolved_db = db_path.resolve()
    elif data_dir is not None:
        resolved_db = (dst / "vhp_linux.db").resolve()
    else:
        resolved_db = (cfg_env.vhp_linux_db_path or (dst / "vhp_linux.db")).resolve()

    runtime_dir = (cfg_env.vhp_cloud_runtime_dir or (package_root / "runtime" / "openedge")).resolve()
    if cfg_env.vhp_cloud_o4glrt_jar is not None:
        o4glrt_jar = cfg_env.vhp_cloud_o4glrt_jar.resolve()
    else:
        o4glrt_jar = (runtime_dir / "o4glrt.jar").resolve()

    host = cfg_env.vhp_linux_host.strip()
    port = int(cfg_env.vhp_linux_port)
    prefix = _normalize_prefix(cfg_env.vhp_api_prefix)

    derived_base = f"http://{_format_host_for_url(host)}:{port}"
    raw_base = cfg_env.vhp_api_base_url.strip().rstrip("/")
    cli_host_port_override = "vhp_linux_host" in overrides or "vhp_linux_port" in overrides
    explicit_base = "vhp_api_base_url" in overrides or (
        bool(os.environ.get("VHP_API_BASE_URL", "").strip()) and not cli_host_port_override
    )
    if raw_base and explicit_base:
        base_url = raw_base
    elif raw_base:
        parsed_base = urlparse(raw_base)
        parsed_port = parsed_base.port or (443 if parsed_base.scheme == "https" else 80)
        if (parsed_base.hostname or "").lower() == host.lower() and parsed_port == port:
            base_url = raw_base
        else:
            base_url = derived_base
    else:
        base_url = derived_base

    cli_prefix_override = "vhp_api_prefix" in overrides

    def _resolve_derived_url(raw_val: str, expected_val: str, override_key: str, env_key: str) -> str:
        cleaned = raw_val.strip().rstrip("/")
        explicit = override_key in overrides or (
            bool(os.environ.get(env_key, "").strip()) and not cli_host_port_override and not cli_prefix_override
        )
        if cleaned and explicit:
            return cleaned
        if cleaned == expected_val:
            return cleaned
        return expected_val

    v1_url = _resolve_derived_url(cfg_env.vhp_api_v1_url, f"{base_url}{prefix}", "vhp_api_v1_url", "VHP_API_V1_URL")
    openapi_url = _resolve_derived_url(
        cfg_env.vhp_api_openapi_url, f"{base_url}/openapi.json", "vhp_api_openapi_url", "VHP_API_OPENAPI_URL"
    )
    docs_url = _resolve_derived_url(
        cfg_env.vhp_api_docs_url, f"{base_url}/docs", "vhp_api_docs_url", "VHP_API_DOCS_URL"
    )
    mcp_path = "/" + cfg_env.vhp_mcp_path.strip().strip("/")
    if mcp_path == "/":
        mcp_path = "/mcp"
    mcp_url = _resolve_derived_url(
        cfg_env.vhp_api_mcp_url, f"{base_url}{mcp_path}", "vhp_api_mcp_url", "VHP_API_MCP_URL"
    )
    catalog_url = _resolve_derived_url(
        cfg_env.vhp_api_owner_catalog_url,
        f"{v1_url}/owner/datasets",
        "vhp_api_owner_catalog_url",
        "VHP_API_OWNER_CATALOG_URL",
    )
    cloud_status_url = _resolve_derived_url(
        cfg_env.vhp_api_cloud_status_url,
        f"{v1_url}/cloud/status",
        "vhp_api_cloud_status_url",
        "VHP_API_CLOUD_STATUS_URL",
    )
    cloud_procs_url = _resolve_derived_url(
        cfg_env.vhp_api_cloud_procedures_url,
        f"{v1_url}/cloud/procedures",
        "vhp_api_cloud_procedures_url",
        "VHP_API_CLOUD_PROCEDURES_URL",
    )
    cloud_test_url = _resolve_derived_url(
        cfg_env.vhp_api_cloud_test_url,
        f"{v1_url}/cloud/test",
        "vhp_api_cloud_test_url",
        "VHP_API_CLOUD_TEST_URL",
    )
    cloud_query_url = _resolve_derived_url(
        cfg_env.vhp_api_cloud_query_url,
        f"{v1_url}/cloud/query",
        "vhp_api_cloud_query_url",
        "VHP_API_CLOUD_QUERY_URL",
    )
    cloud_sync_url = _resolve_derived_url(
        cfg_env.vhp_api_cloud_sync_url,
        f"{v1_url}/cloud/sync",
        "vhp_api_cloud_sync_url",
        "VHP_API_CLOUD_SYNC_URL",
    )

    cors_origins = tuple(
        origin.strip().rstrip("/")
        for origin in cfg_env.vhp_api_cors_origins.split(",")
        if origin.strip()
    )

    return Settings(
        vhp_source_dir=src,
        data_dir=dst,
        db_path=resolved_db,
        assets_dir=(dst / "assets").resolve(),
        web_dir=(package_root / "web").resolve(),
        host=host,
        port=port,
        app_name=cfg_env.vhp_app_name.strip() or "e1-VHP Ubuntu Modern API",
        app_env=cfg_env.vhp_app_env.strip() or "local",
        data_mode=cfg_env.vhp_data_mode,
        headless_mode=cfg_env.vhp_headless_mode,
        mcp_enabled=cfg_env.vhp_mcp_enabled,
        mcp_path=mcp_path,
        readonly_windows_source=cfg_env.vhp_readonly_windows_source,
        cloud_sync_enabled=cfg_env.vhp_cloud_sync_enabled,
        cloud_readonly=cfg_env.vhp_cloud_readonly,
        cloud_recipe_write_enabled=cfg_env.vhp_cloud_recipe_write_enabled,
        cloud_host=cfg_env.vhp_cloud_host.strip(),
        cloud_port=int(cfg_env.vhp_cloud_port),
        cloud_protocol=cfg_env.vhp_cloud_protocol,
        cloud_session_model=cfg_env.vhp_cloud_session_model,
        cloud_ssl=cfg_env.vhp_cloud_ssl,
        cloud_connect_timeout_ms=int(cfg_env.vhp_cloud_connect_timeout_ms),
        cloud_pos_history_days=int(cfg_env.vhp_cloud_pos_history_days),
        cloud_runtime_dir=runtime_dir,
        cloud_o4glrt_jar=o4glrt_jar,
        cloud_userinit=cfg_env.vhp_cloud_userinit.strip(),
        cloud_username=cfg_env.vhp_cloud_username.strip(),
        cloud_password=cfg_env.vhp_cloud_password,
        api_prefix=prefix,
        api_base_url=base_url,
        api_v1_url=v1_url,
        api_openapi_url=openapi_url,
        api_docs_url=docs_url,
        api_mcp_url=mcp_url,
        api_owner_catalog_url=catalog_url,
        api_cloud_status_url=cloud_status_url,
        api_cloud_procedures_url=cloud_procs_url,
        api_cloud_test_url=cloud_test_url,
        api_cloud_query_url=cloud_query_url,
        api_cloud_sync_url=cloud_sync_url,
        access_mode=cfg_env.vhp_access_mode,
        auth_required=cfg_env.vhp_auth_required,
        owner_full_data_access=cfg_env.vhp_owner_full_data_access,
        owner_reveal_pii=cfg_env.vhp_owner_reveal_pii,
        api_key=cfg_env.vhp_api_key.strip(),
        api_default_limit=cfg_env.vhp_api_default_limit,
        api_max_limit=cfg_env.vhp_api_max_limit,
        cors_origins=cors_origins,
        env_file=resolved_env_file if resolved_env_file.is_file() else None,
    )

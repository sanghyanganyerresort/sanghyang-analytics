from datetime import UTC, datetime
from pathlib import Path

import pytest

from app.config import Settings
from app.models import ResearchRequest, calendar_window
from app.storage import Store


def test_calendar_window():
    end = datetime(2026, 11, 13, 10, 0, 0, tzinfo=UTC)
    start, window_end = calendar_window(12, end=end)
    assert window_end == end
    assert start.year == 2025
    assert start.month == 11
    assert start.day == 13

    # Naive datetime should raise ValueError
    with pytest.raises(ValueError, match="must include a timezone"):
        calendar_window(12, end=datetime(2026, 11, 13, 10, 0, 0))


def test_research_request_validation():
    req = ResearchRequest(
        url="https://sanghyang.com",
        competitor_urls=["https://mambruk.co.id", "https://mambruk.co.id", "https://astonhotels.com"],
    )
    assert req.url == "https://sanghyang.com"
    # Deduplication
    assert req.competitor_urls == ["https://mambruk.co.id", "https://astonhotels.com"]

    # Reject URLs with credentials
    with pytest.raises(ValueError):
        ResearchRequest(url="https://admin:password@malicious.com")

    # Reject non-http/https
    with pytest.raises(ValueError):
        ResearchRequest(url="ftp://ftp.example.com")


def test_settings_validation(tmp_path: Path):
    s = Settings(data_dir=tmp_path, host="127.0.0.1")
    assert s.host == "127.0.0.1"
    assert s.data_dir.is_absolute()

    # Disallow public bind
    with pytest.raises(ValueError, match="loopback"):
        Settings(host="0.0.0.0")


def test_store_initialization_and_run(tmp_path: Path):
    settings = Settings(data_dir=tmp_path, host="127.0.0.1")
    store = Store(settings)
    assert (tmp_path / "research.sqlite").exists()

    req = ResearchRequest(url="https://sanghyang.com")
    run = store.create_run(req)
    assert run is not None
    assert run["id"] is not None
    assert run["url"] == "https://sanghyang.com"
    assert run["status"] == "queued"

    retrieved = store.get_run(run["id"])
    assert retrieved["id"] == run["id"]


def test_public_target_blocks_nat64_multicast_and_zone_id_ssrf():
    from app.collector import public_target

    blocked_urls = [
        "http://[64:ff9b::169.254.169.254]/latest/meta-data",
        "http://[64:ff9b::127.0.0.1]/admin",
        "http://224.0.0.1/test",
        "http://[ff02::1]/test",
        "http://[::ffff:127.0.0.1]/admin",
        "http://[fe80::1%25eth0]/",
        "http://[2002:7f00:1::]/admin",
        "http://[2002:a9fe:a9fe::]/meta",
        "http://[2002:0808:0808::1]/sixtofour-public",
        "http://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/teredo",
        "http://[2001:0000:0808:0808:0000:0000:f7f7:f7f7]/teredo-public",
        "http://[64:ff9b::8.8.8.8]/nat64-public",
    ]
    for url in blocked_urls:
        with pytest.raises(ValueError):
            public_target(url)
    import ipaddress

    from app.collector import _is_public_ip

    assert not _is_public_ip(ipaddress.ip_address("2606:4700::1%eth0"))


def test_host_matches_blocks_substring_domain_spoofing():
    from app.collector import _host_matches

    assert _host_matches("instagram.com", ("instagram.com", "tiktok.com"))
    assert _host_matches("www.instagram.com", ("instagram.com", "tiktok.com"))
    assert _host_matches("m.tiktok.com", ("instagram.com", "tiktok.com"))
    assert not _host_matches("evil-instagram.com", ("instagram.com", "tiktok.com"))
    assert not _host_matches("instagram.com.evil.org", ("instagram.com", "tiktok.com"))
    assert not _host_matches("notgoogle.com", ("google.com",))
    assert _host_matches("www.google.com", ("google.com",))


def test_local_boundary_blocks_cross_site_sec_fetch_site(tmp_path: Path, monkeypatch):
    from fastapi.testclient import TestClient

    from app.main import create_app

    monkeypatch.setenv("RESEARCH_DATA_DIR", str(tmp_path))
    app = create_app()
    client = TestClient(app, base_url="http://127.0.0.1:8001")
    res = client.post(
        "/api/runs",
        json={"url": "https://sanghyang.com"},
        headers={"Sec-Fetch-Site": "cross-site"},
    )
    assert res.status_code == 403
    assert "lintas situs" in res.json()["detail"]


def test_safe_filename_segment_strips_header_injection_chars():
    from app.main import _safe_filename_segment

    cleaned = _safe_filename_segment('evil"; filename="x.exe\r\nX-Injected: 1')
    assert '"' not in cleaned
    assert ";" not in cleaned
    assert "\r" not in cleaned
    assert "\n" not in cleaned
    assert "/" not in cleaned

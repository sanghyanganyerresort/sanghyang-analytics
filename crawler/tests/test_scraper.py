import json
import os
import sys

# Ensure src is on python path
sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from src.scraper import (
    CrawlArticleResult,
    clean_html,
    detect_pagination,
    extract_meta_image,
    generate_slug,
    is_safe_url,
)


def test_is_safe_url_ssrf_protection():
    # Dangerous URLs must be rejected (including IPv6, IPv4-mapped IPv6, and embedded credentials)
    assert not is_safe_url("http://localhost:3000/secret")
    assert not is_safe_url("http://127.0.0.1:8080")
    assert not is_safe_url("http://0.0.0.0:8000")
    assert not is_safe_url("http://[::1]:8000")
    assert not is_safe_url("http://[::ffff:127.0.0.1]/admin")
    assert not is_safe_url("http://[::ffff:169.254.169.254]/latest/meta-data")
    assert not is_safe_url("http://[::ffff:10.0.0.1]/internal")
    assert not is_safe_url("http://[64:ff9b::127.0.0.1]/admin")
    assert not is_safe_url("http://[64:ff9b::169.254.169.254]/latest/meta-data")
    assert not is_safe_url("http://[fe80::1%25eth0]/")
    assert not is_safe_url("http://[2002:7f00:1::]/admin")
    assert not is_safe_url("http://[2002:a9fe:a9fe::]/latest/meta-data")
    assert not is_safe_url("http://[2002:0808:0808::1]/sixtofour-public")
    assert not is_safe_url("http://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/teredo")
    assert not is_safe_url("http://[2001:0000:0808:0808:0000:0000:f7f7:f7f7]/teredo-public")
    assert not is_safe_url("http://[64:ff9b::8.8.8.8]/nat64-public")
    import ipaddress

    from src.scraper import _is_public_ip

    assert not _is_public_ip(ipaddress.ip_address("2606:4700::1%eth0"))
    assert not is_safe_url("http://[fc00::1]/private")
    assert not is_safe_url("http://[fe80::1]/link-local")
    assert not is_safe_url("http://224.0.0.1/multicast")
    assert not is_safe_url("http://169.254.169.254/latest/meta-data")
    assert not is_safe_url("http://10.0.0.1/internal")
    assert not is_safe_url("http://192.168.1.1/router")
    assert not is_safe_url("https://user:pass@banten.antaranews.com/berita/1")
    assert not is_safe_url("file:///etc/passwd")
    assert not is_safe_url("ftp://example.com/file")
    assert not is_safe_url("")

    # Public valid URLs must be allowed
    assert is_safe_url("https://banten.antaranews.com/berita/12345")
    assert is_safe_url("https://radarbanten.co.id/wisata-anyer")


def test_is_safe_url_rejects_mixed_public_and_private_dns(monkeypatch):
    import socket

    # If a domain resolves to both a public IP and an IPv4-mapped loopback, it must be rejected.
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda *_args, **_kwargs: [
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 0)),
            (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("::ffff:127.0.0.1", 0, 0, 0)),
        ],
    )
    assert not is_safe_url("https://rebind.example.com/article")


def test_fallback_http_blocks_ssrf_redirect(monkeypatch):
    import asyncio

    import httpx
    import pytest

    from src.scraper import SsrfBlockedError, _crawl_fallback_http

    class FakeResponse:
        status_code = 302
        headers = {"location": "http://169.254.169.254/latest/meta-data/"}
        encoding = "utf-8"

        def raise_for_status(self):
            return None

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return False

        async def aiter_bytes(self):
            if False:
                yield b""

    captured_kwargs = {}

    class FakeClient:
        def __init__(self, **kwargs):
            captured_kwargs.update(kwargs)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return False

        def stream(self, _method, _url):
            return FakeResponse()

    monkeypatch.setattr(httpx, "AsyncClient", FakeClient)
    with pytest.raises(SsrfBlockedError, match="SSRF blocked"):
        asyncio.run(_crawl_fallback_http("https://banten.antaranews.com/redirect"))
    assert captured_kwargs.get("trust_env") is False
    assert captured_kwargs.get("follow_redirects") is False


def test_fallback_http_enforces_streaming_size_limit(monkeypatch):
    import asyncio

    import httpx
    import pytest

    from src.scraper import MAX_FALLBACK_HTTP_BYTES, _crawl_fallback_http

    class OversizedResponse:
        status_code = 200
        headers = {}
        encoding = "utf-8"

        def raise_for_status(self):
            return None

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return False

        async def aiter_bytes(self):
            chunk = b"a" * (1024 * 1024)
            for _ in range((MAX_FALLBACK_HTTP_BYTES // len(chunk)) + 2):
                yield chunk

    class FakeClient:
        def __init__(self, **_kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args):
            return False

        def stream(self, _method, _url):
            return OversizedResponse()

    monkeypatch.setattr(httpx, "AsyncClient", FakeClient)
    with pytest.raises(ValueError, match="melebihi batas aman"):
        asyncio.run(_crawl_fallback_http("https://banten.antaranews.com/huge"))


def test_crawl_url_does_not_fallback_on_ssrf_block(monkeypatch):
    import asyncio

    import src.scraper as scraper_mod

    fallback_called = False

    async def fake_crawl4ai(_url):
        raise scraper_mod.SsrfBlockedError("Redirect browser mengarah ke host terlarang (SSRF blocked)")

    async def fake_fallback(_url):
        nonlocal fallback_called
        fallback_called = True
        raise AssertionError("fallback must not run on SSRF block")

    monkeypatch.setattr(scraper_mod, "_crawl_with_crawl4ai", fake_crawl4ai)
    monkeypatch.setattr(scraper_mod, "_crawl_fallback_http", fake_fallback)
    res = asyncio.run(scraper_mod.crawl_url("https://banten.antaranews.com/redir"))
    assert res.attempt == "gagal"
    assert "SSRF blocked" in (res.error or "")
    assert not fallback_called


def test_clean_html():
    raw_html = """
    <html>
        <head><title>Berita Wisata</title><style>.banner{color:red;}</style></head>
        <body>
            <header><nav><a href="/">Beranda</a></nav></header>
            <main>
                <h1>Pantai Anyer Ramai</h1>
                <p>Wisatawan memadati kawasan Anyer sepanjang akhir pekan.</p>
                <script>console.log("tracker");</script>
            </main>
            <footer>&copy; 2026 Portal Berita</footer>
        </body>
    </html>
    """
    cleaned = clean_html(raw_html)
    assert "Beranda" not in cleaned
    assert "console.log" not in cleaned
    assert "banner" not in cleaned
    assert "2026 Portal Berita" not in cleaned
    assert "Pantai Anyer Ramai" in cleaned
    assert "Wisatawan memadati kawasan Anyer" in cleaned


def test_generate_slug():
    assert generate_slug("Wisata Pantai Anyer 2026") == "wisata-pantai-anyer-2026"
    assert generate_slug("Hotel & Resort di Banten: Murah?!") == "hotel-resort-di-banten-murah"
    # Fallback to URL
    assert generate_slug("", "https://portal.id/artikel/anyer-indah") == "https-portal-id-artikel-anyer-indah"


def test_detect_pagination():
    base_url = "https://jatim.suaramerdeka.com/hiburan/0512/hotel-anyer"

    # Positive cases (same article, next page)
    html_page2 = '<a class="paging__link" href="https://jatim.suaramerdeka.com/hiburan/0512/hotel-anyer?page=2">2</a>'
    assert detect_pagination(html_page2, base_url)

    html_page_slash = '<a href="/hiburan/0512/hotel-anyer/2">Halaman 2</a>'
    assert detect_pagination(html_page_slash, base_url)

    # Negative cases (unrelated links, another article, or rel="next" to different post)
    html_other_article = '<a rel="next" href="https://jatim.suaramerdeka.com/hiburan/0513/berita-lain">Next</a>'
    assert not detect_pagination(html_other_article, base_url)

    html_home = '<a href="https://jatim.suaramerdeka.com/">Home</a>'
    assert not detect_pagination(html_home, base_url)


def test_extract_meta_image():
    html_og = """
    <html>
        <head>
            <meta property="og:image" content="https://images.site.com/hero.jpg" />
            <meta property="og:image:width" content="1200" />
        </head>
        <body><p>Content</p></body>
    </html>
    """
    url, width = extract_meta_image(html_og, "https://site.com/art")
    assert url == "https://images.site.com/hero.jpg"
    assert width == 1200

    html_tw = """
    <html>
        <head>
            <meta name="twitter:image" content="/assets/tw.png" />
        </head>
        <body><p>Content</p></body>
    </html>
    """
    url2, width2 = extract_meta_image(html_tw, "https://site.com/art")
    assert url2 == "https://site.com/assets/tw.png"
    assert width2 is None


def test_sample_articles_fixture():
    fixture_path = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "data", "sample_articles.json"))
    assert os.path.exists(fixture_path), f"Fixture not found: {fixture_path}"

    with open(fixture_path, encoding="utf-8") as f:
        data = json.load(f)

    assert isinstance(data, list)
    assert len(data) >= 2

    # Validate against Pydantic schema
    for item in data:
        article = CrawlArticleResult.model_validate(item)
        assert article.url.startswith("http")
        assert len(article.full_text or "") > 50
        assert article.slug != ""

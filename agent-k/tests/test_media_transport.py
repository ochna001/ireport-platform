"""SSRF and bounded-download checks for resident-provided media references."""

import socket

import pytest

from agent_k_workers._transport import _NoRedirect, default_http_get, validate_media_url
from agent_k_workers.errors import ProviderTransportError


def test_media_url_rejects_private_and_non_storage_targets():
    with pytest.raises(ProviderTransportError):
        validate_media_url("http://127.0.0.1/admin")
    with pytest.raises(ProviderTransportError):
        validate_media_url("https://evil.example/image.jpg")
    with pytest.raises(ProviderTransportError):
        validate_media_url("https://project.supabase.co/rest/v1/profiles")


def test_media_url_accepts_resident_public_incident_media():
    parsed = validate_media_url(
        "https://project.supabase.co/storage/v1/object/public/incident-media/"
        "incidents/example.jpg"
    )
    assert parsed.path.endswith("/incident-media/incidents/example.jpg")


def test_media_url_rejects_other_public_buckets():
    with pytest.raises(ProviderTransportError):
        validate_media_url(
            "https://project.supabase.co/storage/v1/object/public/private-files/example.jpg"
        )


class _Response:
    def __init__(self, body, content_type="image/jpeg", content_length=None):
        self.body, self.headers = body, {"Content-Type": content_type}
        if content_length is not None:
            self.headers["Content-Length"] = str(content_length)
    def read(self, _size): return self.body
    def __enter__(self): return self
    def __exit__(self, *args): return False


class _Opener:
    def __init__(self, response): self.response = response
    def open(self, request, timeout): return self.response


URL = "https://project.supabase.co/storage/v1/object/sign/reports/photo.jpg?token=signed"


def test_media_download_rejects_private_dns_and_oversize():
    private = lambda *args, **kwargs: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))]
    with pytest.raises(ProviderTransportError, match="non-public"):
        default_http_get(URL, None, 1, resolver=private, opener=_Opener(_Response(b"x")))
    public = lambda *args, **kwargs: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 443))]
    with pytest.raises(ProviderTransportError, match="exceeds"):
        default_http_get(URL, None, 1, max_bytes=3, resolver=public, opener=_Opener(_Response(b"1234", content_length=4)))


def test_media_download_requires_image_content_type():
    public = lambda *args, **kwargs: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("8.8.8.8", 443))]
    with pytest.raises(ProviderTransportError, match="unsupported content type"):
        default_http_get(URL, None, 1, resolver=public, opener=_Opener(_Response(b"{}", content_type="application/json")))


def test_media_download_rejects_redirects():
    with pytest.raises(ProviderTransportError, match="redirects"):
        _NoRedirect().redirect_request(None, None, 302, "Found", {}, "https://project.supabase.co/storage/v1/object/sign/reports/other.jpg?token=signed")

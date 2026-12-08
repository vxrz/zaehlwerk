"""The Django adapter, through Django's own test client."""

from __future__ import annotations

import sys
from typing import Any

import django
import pytest
from adapter_support import (
    Client,
    Host,
    Reply,
    check_collector,
    check_dashboard,
    check_encoded_path,
    check_forwarded,
    check_repeated_forwarded,
    check_stats,
    check_views,
    host,
    join_lines,
)
from django.conf import settings
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.test import Client as DjangoClient
from django.urls import path, re_path

from zaehlwerk.django import ZaehlwerkMiddleware, route_template

CURRENT: list[Host] = []


def order(request: HttpRequest, id: int) -> HttpResponse:
    return HttpResponse(f"<p>order {id}</p>")


def files(request: HttpRequest, rest: str) -> HttpResponse:
    return HttpResponse("<p>file</p>")


def items(request: HttpRequest) -> JsonResponse:
    return JsonResponse([], safe=False)


def export(request: HttpRequest) -> HttpResponse:
    CURRENT[-1].zw.track("report.exported", {"format": "pdf", "ignored": "dropped"})
    return HttpResponse("<p>exported</p>")


def legacy(request: HttpRequest, slug: str) -> HttpResponse:
    return HttpResponse("<p>legacy</p>")


urlpatterns = [
    path("orders/<int:id>", order),
    path("files/<path:rest>", files),
    path("api/items", items),
    path("export", export),
    re_path(r"^legacy/(?P<slug>[a-z]+)/$", legacy),
]

if not settings.configured:
    settings.configure(
        DEBUG=False,
        ALLOWED_HOSTS=["*"],
        ROOT_URLCONF=__name__,
        SECRET_KEY="test-only",  # noqa: S106 (invented, for the test project)
        MIDDLEWARE=["zaehlwerk.django.ZaehlwerkMiddleware"],
        ZAEHLWERK=None,
        DEFAULT_CHARSET="utf-8",
    )
    django.setup()


class Adapter:
    def __init__(self, h: Host, address: str = "127.0.0.1") -> None:
        CURRENT.append(h)
        settings.ZAEHLWERK = h.zw
        self.tc = DjangoClient(REMOTE_ADDR=address)

    @staticmethod
    def _reply(r: Any) -> Reply:
        return Reply(
            r.status_code,
            {k.lower(): v for k, v in r.headers.items()},
            b"".join(r.streaming_content) if r.streaming else r.content,
        )

    def get(self, path: str, headers: dict[str, str] | None = None) -> Reply:
        # A server such as gunicorn passes the path as sent as `RAW_URI`.
        return self._reply(self.tc.get(path, headers=headers, RAW_URI=path))

    def post(self, path: str, body: bytes, headers: dict[str, str]) -> Reply:
        extra = {k.lower(): v for k, v in headers.items()}
        content_type = extra.pop("content-type", "text/plain")
        return self._reply(
            self.tc.post(path, data=body, content_type=content_type, headers=extra)
        )

    def post_lines(self, path: str, body: bytes, lines: list[tuple[str, str]]) -> Reply:
        return self.post(path, body, join_lines(lines))


def make(h: Host) -> Client:
    return Adapter(h, "10.0.0.1")


def test_the_dashboard() -> None:
    with host() as h:
        check_dashboard(make(h))


def test_a_stats_query_goes_through_authorize() -> None:
    with host() as h:
        check_stats(make(h), h)
        assert isinstance(h.authorized[0], HttpRequest)


def test_the_collector() -> None:
    with host() as h:
        check_collector(make(h), h)


def test_forwarded_headers() -> None:
    check_forwarded(make)


def test_repeated_forwarded_for_lines() -> None:
    check_repeated_forwarded(make)


def test_an_encoded_slash_is_not_a_slash() -> None:
    with host() as h:
        check_encoded_path(make(h))


def test_views_use_route_templates_and_track_finds_its_request() -> None:
    with host() as h:
        check_views(make(h), h)
        assert isinstance(h.identified[-1], HttpRequest)


def test_a_regular_expression_route_is_a_template_where_it_is_only_names() -> None:
    with host() as h:
        Adapter(h).get("/legacy/abc/")
        assert ("view", "/legacy/:slug/") in h.events()


def test_routes_become_templates() -> None:
    assert route_template("orders/<int:pk>") == "/orders/:pk"
    assert route_template("a/<str:x>/b/<y>/") == "/a/:x/b/:y/"
    assert route_template("files/<path:rest>") == "/files/*"
    assert route_template(r"^legacy/(?P<slug>[a-z]+)/$") == "/legacy/:slug/"
    assert route_template(r"^doc/(?P<rest>.*)$") == "/doc/*"
    assert route_template(r"^robots\.txt$") == "/robots.txt"
    assert route_template(r"^(a|b)/$") is None  # not a template: no route
    assert route_template("") is None
    assert route_template(None) is None


def test_a_missing_setting_is_a_configuration_error() -> None:
    from django.core.exceptions import ImproperlyConfigured

    settings.ZAEHLWERK = None
    with pytest.raises(ImproperlyConfigured, match="ZAEHLWERK"):
        ZaehlwerkMiddleware(lambda _r: HttpResponse())


def test_the_setting_may_be_a_dotted_path() -> None:
    with host() as h:
        CURRENT.append(h)
        sys.modules[__name__].current_core = h.zw  # type: ignore[attr-defined]
        settings.ZAEHLWERK = f"{__name__}.current_core"
        assert ZaehlwerkMiddleware(lambda _r: HttpResponse()).zw is h.zw


def test_a_missing_framework_says_how_to_install_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setitem(sys.modules, "django.http", None)
    with pytest.raises(ImportError, match=r"zaehlwerk\[django\]"):
        ZaehlwerkMiddleware(lambda _r: None)

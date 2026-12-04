"""Administrator-editable runtime settings, grouped into the pages of the Settings menu."""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

from sqlalchemy import select

from .models import Setting


@dataclass(frozen=True)
class SettingDef:
    key: str
    default: str
    page: str
    section: str
    label: str
    kind: str = "text"  # text | textarea | bool | color | int | choice | secret | path | url | token | bbox
    help: str = ""
    choices: tuple[str, ...] = ()
    minimum: int | None = None
    maximum: int | None = None


#: Settings pages reachable from the Administration ▸ Settings menu, in menu order.
PAGES = {
    "appearance": "Appearance",
    "authentication": "Authentication & SSO",
    "email": "E-mail",
    "api": "API policy",
    "paths": "Paths",
    "logs": "Logging",
}

# Defaults follow the meteo@uniparthenope palette: a white Bootstrap layout with
# #2a91eb accent, #292929 text, #e8e8e8 borders, and a #111111 footer.
SETTINGS: list[SettingDef] = [
    SettingDef("site.name", "DataTiles", "appearance", "Identity", "Service name"),
    SettingDef("site.tagline", "Meteo@UniParthenope numeric weather and ocean products, rendered in your browser",
               "appearance", "Identity", "Tagline"),
    SettingDef("site.footer", "Not for navigation. Products are uncertified research outputs.",
               "appearance", "Identity", "Footer notice"),
    SettingDef("theme.mode", "light", "appearance", "Theme", "Colour mode", "choice", choices=("light", "dark")),
    SettingDef("theme.primary", "#2a91eb", "appearance", "Theme", "Primary (accent)", "color"),
    SettingDef("theme.secondary", "#67737e", "appearance", "Theme", "Secondary", "color"),
    SettingDef("theme.success", "#2e8b57", "appearance", "Theme", "Success", "color"),
    SettingDef("theme.danger", "#cd201f", "appearance", "Theme", "Danger", "color"),
    SettingDef("theme.warning", "#ff8800", "appearance", "Theme", "Warning", "color"),
    SettingDef("theme.info", "#1863dc", "appearance", "Theme", "Information", "color"),
    SettingDef("theme.body_bg", "#ffffff", "appearance", "Theme", "Page background", "color"),
    SettingDef("theme.body_text", "#292929", "appearance", "Theme", "Page text", "color"),
    SettingDef("theme.card_bg", "#f9f9f9", "appearance", "Theme", "Card background", "color"),
    SettingDef("theme.border", "#e8e8e8", "appearance", "Theme", "Borders", "color"),
    SettingDef("theme.navbar_bg", "#ffffff", "appearance", "Theme", "Navigation background", "color"),
    SettingDef("theme.navbar_text", "#292929", "appearance", "Theme", "Navigation text", "color"),
    SettingDef("theme.topbar_bg", "#2a91eb", "appearance", "Theme", "Top strip", "color"),
    SettingDef("theme.footer_bg", "#111111", "appearance", "Theme", "Footer background", "color"),
    SettingDef("theme.footer_text", "#bcbcbc", "appearance", "Theme", "Footer text", "color"),
    SettingDef("theme.font", "roboto", "appearance", "Theme", "Font family", "choice",
               choices=("roboto", "system", "serif", "monospace")),
    SettingDef("theme.radius", "0.375rem", "appearance", "Theme", "Corner radius", "choice",
               choices=("0", "0.25rem", "0.375rem", "0.5rem", "0.75rem", "1rem")),
    SettingDef("browser.default.product", "wrf5", "appearance", "Map browser", "Default product", "token",
               "Shown when a visitor opens the map without a shared link; ignored if the server does not offer it."),
    SettingDef("browser.default.domain", "d01", "appearance", "Map browser", "Default domain", "token"),
    SettingDef("browser.default.variable", "T2C", "appearance", "Map browser", "Default variable", "token"),
    SettingDef("browser.default.extent", "", "appearance", "Map browser", "Initial extent", "bbox",
               "West,South,East,North in decimal degrees (WGS 84), for example the bounds of the default domain. "
               "Blank opens at 40.85 N, 14.25 E, zoom 6."),

    SettingDef("auth.local.enabled", "1", "authentication", "Local accounts", "Allow e-mail/password sign-in", "bool"),
    SettingDef("auth.registration.enabled", "1", "authentication", "Local accounts",
               "Allow self-registration", "bool", "New users enter only an e-mail address, verify it, then choose a password."),
    SettingDef("auth.registration.allowed_domains", "", "authentication", "Local accounts",
               "Allowed e-mail domains", help="Comma-separated; blank accepts any domain."),
    SettingDef("auth.verification.hours", "24", "authentication", "Local accounts", "Link validity (hours)", "int",
               minimum=1, maximum=168),
    SettingDef("auth.sso.auto_provision", "1", "authentication", "Single sign-on",
               "Create accounts on first SSO sign-in", "bool",
               "SSO and local registration are independent; both may be enabled."),
    SettingDef("auth.google.enabled", "0", "authentication", "Google", "Enable Google", "bool"),
    SettingDef("auth.google.client_id", "", "authentication", "Google", "Client ID"),
    SettingDef("auth.google.client_secret", "", "authentication", "Google", "Client secret", "secret"),
    SettingDef("auth.google.allowed_domains", "", "authentication", "Google", "Allowed domains",
               help="Comma-separated Google Workspace domains; blank accepts any verified address."),
    SettingDef("auth.microsoft.enabled", "0", "authentication", "Microsoft Entra ID", "Enable Microsoft", "bool"),
    SettingDef("auth.microsoft.tenant", "common", "authentication", "Microsoft Entra ID", "Tenant"),
    SettingDef("auth.microsoft.client_id", "", "authentication", "Microsoft Entra ID", "Client ID"),
    SettingDef("auth.microsoft.client_secret", "", "authentication", "Microsoft Entra ID", "Client secret", "secret"),
    SettingDef("auth.oidc.enabled", "0", "authentication", "Generic OpenID Connect", "Enable OIDC", "bool"),
    SettingDef("auth.oidc.name", "Institutional SSO", "authentication", "Generic OpenID Connect", "Button label"),
    SettingDef("auth.oidc.metadata_url", "", "authentication", "Generic OpenID Connect", "Discovery URL", "url",
               "The provider's /.well-known/openid-configuration URL."),
    SettingDef("auth.oidc.client_id", "", "authentication", "Generic OpenID Connect", "Client ID"),
    SettingDef("auth.oidc.client_secret", "", "authentication", "Generic OpenID Connect", "Client secret", "secret"),
    SettingDef("auth.oidc.scopes", "openid email profile", "authentication", "Generic OpenID Connect", "Scopes"),

    SettingDef("site.public_base_url", "", "email", "Links", "Base URL of links in e-mails", "url",
               "Scheme and host (optionally a path prefix) placed in verification, invitation, and password-reset "
               "links and in SSO callback URLs, for example https://tiles.example.org. Blank derives it from the "
               "address of the request that triggered the message."),
    SettingDef("smtp.enabled", "0", "email", "SMTP", "Send e-mail through SMTP", "bool",
               "When disabled, messages are kept in the administrator outbox for manual delivery."),
    SettingDef("smtp.host", "localhost", "email", "SMTP", "Host"),
    SettingDef("smtp.port", "587", "email", "SMTP", "Port", "int", minimum=1, maximum=65535),
    SettingDef("smtp.security", "starttls", "email", "SMTP", "Transport security", "choice",
               choices=("starttls", "ssl", "none")),
    SettingDef("smtp.username", "", "email", "SMTP", "User name"),
    SettingDef("smtp.password", "", "email", "SMTP", "Password", "secret"),
    SettingDef("smtp.from_address", "datatiles@localhost", "email", "SMTP", "From address"),
    SettingDef("smtp.from_name", "DataTiles", "email", "SMTP", "From name"),

    SettingDef("api.anonymous.enabled", "1", "api", "Access", "Allow anonymous API requests", "bool",
               "When disabled, external clients must present an active API key."),
    SettingDef("api.anonymous.rate", "120", "api", "Access", "Anonymous requests per minute per IP", "int",
               minimum=0, maximum=100000),
    SettingDef("api.ui.rate", "1200", "api", "Access", "Portal browser requests per minute per IP", "int",
               "Applies to the public map browser of this portal.", minimum=0, maximum=100000),
    SettingDef("api.key.rate", "6000", "api", "Access", "Default requests per minute per API key", "int",
               "0 means unlimited; individual keys may override it.", minimum=0, maximum=1000000),
    SettingDef("api.keys.auto_approve", "0", "api", "API keys", "Approve key requests automatically", "bool"),
    SettingDef("api.keys.max_per_user", "5", "api", "API keys", "Maximum keys per user", "int", minimum=1, maximum=100),
    SettingDef("api.keys.min_reason", "20", "api", "API keys", "Minimum motivation length", "int", minimum=0, maximum=2000),
    SettingDef("api.keys.default_days", "365", "api", "API keys", "Default validity (days)", "int",
               "0 means no expiry.", minimum=0, maximum=3650),

    SettingDef("paths.netcdf_root", "/netcdf", "paths", "NetCDF archive", "Archive root", "path",
               "Absolute path, as mounted in the server and portal containers, of the "
               "<product>/<domain>/archive/<YYYY>/<MM>/<DD> tree."),

    SettingDef("logs.retention_days", "30", "logs", "Request log", "Retention (days)", "int", minimum=1, maximum=3650),
    SettingDef("logs.store_user_agent", "1", "logs", "Request log", "Record client user agent", "bool"),
    SettingDef("logs.trust_proxy", "0", "logs", "Request log", "Trust X-Forwarded-For", "bool",
               "Enable only when a reverse proxy in front of the portal sets the header."),
]

BY_KEY = {item.key: item for item in SETTINGS}
HEX = re.compile(r"^#[0-9a-fA-F]{6}$")
TOKEN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$")


def page_sections(page: str) -> dict[str, list[SettingDef]]:
    sections: dict[str, list[SettingDef]] = {}
    for item in SETTINGS:
        if item.page == page:
            sections.setdefault(item.section, []).append(item)
    return sections


def get(db, key: str) -> str:
    row = db.get(Setting, key)
    return row.value if row is not None else BY_KEY[key].default


def get_bool(db, key: str) -> bool:
    return get(db, key).strip().lower() in {"1", "true", "yes", "on"}


def get_int(db, key: str) -> int:
    try:
        return int(get(db, key))
    except ValueError:
        return int(BY_KEY[key].default)


def all_values(db) -> dict[str, str]:
    stored = {row.key: row.value for row in db.scalars(select(Setting))}
    return {item.key: stored.get(item.key, item.default) for item in SETTINGS}


def validate(key: str, value: str) -> str:
    item = BY_KEY.get(key)
    if item is None:
        raise KeyError(key)
    value = str(value).strip() if item.kind != "textarea" else str(value).strip()
    if any(ord(char) < 32 and char not in "\n\r\t" for char in value):
        raise ValueError(f"{item.label}: control characters are not allowed")
    if item.kind == "bool":
        return "1" if value.lower() in {"1", "true", "yes", "on"} else "0"
    if item.kind == "color" and not HEX.fullmatch(value):
        raise ValueError(f"{item.label} must be a #RRGGBB colour")
    if item.kind == "choice" and value not in item.choices:
        raise ValueError(f"{item.label} must be one of {', '.join(item.choices)}")
    if item.kind == "int":
        try:
            number = int(value)
        except ValueError as exc:
            raise ValueError(f"{item.label} must be an integer") from exc
        if item.minimum is not None and number < item.minimum or item.maximum is not None and number > item.maximum:
            raise ValueError(f"{item.label} must be between {item.minimum} and {item.maximum}")
        return str(number)
    if item.kind == "url" and value and not re.match(r"^https?://[^\s]+$", value):
        raise ValueError(f"{item.label} must be an http(s) URL")
    if item.kind == "url" and value:
        value = value.rstrip("/")
    if item.kind == "token" and value and not TOKEN.fullmatch(value):
        raise ValueError(f"{item.label} must be a product, domain, or variable identifier")
    if item.kind == "bbox" and value:
        value = parse_bbox(value, item.label)
    if item.kind == "path" and not Path(value).is_absolute():
        raise ValueError(f"{item.label} must be an absolute path")
    if key == "site.name" and not 1 <= len(value) <= 80:
        raise ValueError("Service name must contain 1 to 80 characters")
    if key in {"site.tagline", "site.footer"} and len(value) > 240:
        raise ValueError(f"{item.label} must contain at most 240 characters")
    return value


def parse_bbox(value: str, label: str = "Extent") -> str:
    """Normalise ``west,south,east,north`` in degrees; the extent may not cross the antimeridian."""
    try:
        west, south, east, north = (float(part) for part in value.split(","))
    except ValueError as exc:
        raise ValueError(f"{label} must be four comma-separated numbers: west,south,east,north") from exc
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        raise ValueError(f"{label} must satisfy -180 <= west < east <= 180 and -90 <= south < north <= 90")
    return ",".join(f"{number:.6g}" for number in (west, south, east, north))


def put(db, key: str, value: str) -> str:
    value = validate(key, value)
    row = db.get(Setting, key)
    if row is None:
        db.add(Setting(key=key, value=value))
    else:
        row.value = value
    return value

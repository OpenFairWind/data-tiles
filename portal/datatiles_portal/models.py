"""Relational model of the DataTiles Portal: users, roles, API keys, settings, and logs."""
from __future__ import annotations

from datetime import datetime, timezone

from flask_login import UserMixin
from sqlalchemy import Boolean, Column, DateTime, Float, ForeignKey, Integer, String, Table, Text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def aware(value: datetime | None) -> datetime | None:
    """SQLite drops tzinfo; values are always stored as UTC."""
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


class Base(DeclarativeBase):
    pass


user_roles = Table(
    "user_roles", Base.metadata,
    Column("user_id", ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
    Column("role_id", ForeignKey("roles.id", ondelete="CASCADE"), primary_key=True),
)

#: Permissions understood by the portal. ``*`` grants every permission.
PERMISSIONS = {
    "*": "every permission",
    "keys.own": "request, edit, revoke, and test own API keys",
    "users.manage": "create, read, update, and delete users",
    "users.impersonate": "act as another user whose permissions the actor also holds (audited)",
    "roles.manage": "create, edit, and delete roles, granting only permissions the actor holds",
    "keys.manage": "create, edit, approve, reject, revoke, and delete any API key",
    "keys.reveal": "read and copy the complete secret of any recoverable API key (audited)",
    "settings.manage": "change appearance, authentication, e-mail, API policy, and paths",
    "logs.view": "view the dashboard, request logs, audit trail, and mail outbox",
}


#: Roles created on first start; they cannot be renamed or deleted, and
#: ``administrator`` always keeps ``*``.
BUILTIN_ROLES = ("administrator", "user")


class Role(Base):
    __tablename__ = "roles"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    description: Mapped[str] = mapped_column(String(256), default="")
    permissions: Mapped[str] = mapped_column(Text, default="")

    def permission_set(self) -> set[str]:
        return {item for item in self.permissions.split() if item}

    @property
    def builtin(self) -> bool:
        return self.name in BUILTIN_ROLES


class User(UserMixin, Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    #: The verified e-mail address is the user name, except for the bootstrap ``admin``.
    username: Mapped[str] = mapped_column(String(320), unique=True, index=True)
    email: Mapped[str | None] = mapped_column(String(320), nullable=True, unique=True, index=True)
    email_verified: Mapped[bool] = mapped_column(Boolean, default=False)
    password_hash: Mapped[str | None] = mapped_column(String(512), nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    display_name: Mapped[str] = mapped_column(String(128), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    roles: Mapped[list[Role]] = relationship(secondary=user_roles, lazy="selectin")
    api_keys: Mapped[list["ApiKey"]] = relationship(back_populates="user", cascade="all, delete-orphan",
                                                    lazy="selectin", order_by="ApiKey.id",
                                                    foreign_keys="ApiKey.user_id")

    @property
    def is_active(self) -> bool:  # Flask-Login
        return bool(self.active)

    def permissions(self) -> set[str]:
        granted: set[str] = set()
        for role in self.roles:
            granted |= role.permission_set()
        return granted

    def can(self, permission: str) -> bool:
        granted = self.permissions()
        return "*" in granted or permission in granted

    @property
    def is_admin(self) -> bool:
        return self.can("*")


#: API-key lifecycle. Only ``active`` keys authenticate gateway requests.
KEY_STATUSES = ("pending", "active", "rejected", "revoked")


class ApiKey(Base):
    __tablename__ = "api_keys"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(128))
    reason: Mapped[str] = mapped_column(Text)
    prefix: Mapped[str] = mapped_column(String(16), index=True)
    key_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    status: Mapped[str] = mapped_column(String(16), default="pending", index=True)
    review_note: Mapped[str] = mapped_column(Text, default="")
    reviewed_by: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    #: Requests per minute; ``None`` inherits the API policy default, ``0`` means unlimited.
    rate_limit: Mapped[int | None] = mapped_column(Integer, nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    request_count: Mapped[int] = mapped_column(Integer, default=0)
    #: Exactly one binding per key requested through the portal: the web origin
    #: (``https://host[:port]``) whose pages may use the key, or the identifier of
    #: the mobile application that sends it in ``X-App-Id``. Both ``None`` means
    #: unbound (keys created before bindings existed, or by an administrator).
    allowed_origin: Mapped[str | None] = mapped_column(String(255), nullable=True)
    app_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    #: The secret encrypted with the portal's key-encryption key (Fernet), so that
    #: holders of ``keys.reveal`` can read it again; ``None`` for keys issued before
    #: portal 0.2.0, which only the owner ever saw.
    secret_encrypted: Mapped[str | None] = mapped_column(Text, nullable=True)
    user: Mapped[User] = relationship(back_populates="api_keys", foreign_keys=[user_id], lazy="joined")

    @property
    def binding(self) -> str:
        if self.allowed_origin:
            return f"origin {self.allowed_origin}"
        if self.app_id:
            return f"app {self.app_id}"
        return "unbound"

    @property
    def recoverable(self) -> bool:
        return bool(self.secret_encrypted)

    def usable(self, now: datetime | None = None) -> bool:
        now = now or utcnow()
        expiry = aware(self.expires_at)
        return self.status == "active" and (expiry is None or expiry > now) and self.user.active


class Setting(Base):
    __tablename__ = "settings"
    key: Mapped[str] = mapped_column(String(128), primary_key=True)
    value: Mapped[str] = mapped_column(Text, default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class RequestLog(Base):
    """One gateway request. Written in batches by :mod:`datatiles_portal.telemetry`."""
    __tablename__ = "request_log"
    id: Mapped[int] = mapped_column(primary_key=True)
    ts: Mapped[float] = mapped_column(Float, index=True)
    method: Mapped[str] = mapped_column(String(8))
    path: Mapped[str] = mapped_column(String(512), index=True)
    query: Mapped[str] = mapped_column(String(1024), default="")
    kind: Mapped[str] = mapped_column(String(16), index=True)
    product: Mapped[str] = mapped_column(String(64), default="", index=True)
    variable: Mapped[str] = mapped_column(String(64), default="")
    status: Mapped[int] = mapped_column(Integer, index=True)
    duration_ms: Mapped[float] = mapped_column(Float)
    upstream_ms: Mapped[float] = mapped_column(Float, default=0.0)
    bytes_out: Mapped[int] = mapped_column(Integer, default=0)
    client_ip: Mapped[str] = mapped_column(String(64), default="", index=True)
    user_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    key_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    access: Mapped[str] = mapped_column(String(16), default="anonymous")
    user_agent: Mapped[str] = mapped_column(String(256), default="")


class AuditEvent(Base):
    __tablename__ = "audit_events"
    id: Mapped[int] = mapped_column(primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    actor_id: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    actor: Mapped[str] = mapped_column(String(320), default="")
    action: Mapped[str] = mapped_column(String(64), index=True)
    target: Mapped[str] = mapped_column(String(320), default="")
    detail: Mapped[str] = mapped_column(Text, default="")
    client_ip: Mapped[str] = mapped_column(String(64), default="")


class OutboxMessage(Base):
    """Every e-mail the portal composes, including those SMTP could not deliver."""
    __tablename__ = "outbox"
    id: Mapped[int] = mapped_column(primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    recipient: Mapped[str] = mapped_column(String(320), index=True)
    subject: Mapped[str] = mapped_column(String(256))
    body: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String(16), default="queued", index=True)
    error: Mapped[str] = mapped_column(Text, default="")

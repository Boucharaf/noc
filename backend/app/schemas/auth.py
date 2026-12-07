"""Schémas d'authentification."""
from __future__ import annotations

from pydantic import BaseModel, Field

from app.schemas.users import _USERNAME_PATTERN, NewPassword, NewPin, UserOut


class LoginPayload(BaseModel):
    # Bornes larges mais bornes : sans elles, un corps de plusieurs mégaoctets
    # serait haché par bcrypt à chaque tentative.
    username: str = Field(min_length=1, max_length=150)
    password: str = Field(min_length=1, max_length=256)


class PinLoginPayload(BaseModel):
    # 4 à 8 chiffres ACCEPTÉS à la connexion, pour les codes définis avant le
    # passage à 6 chiffres. Tout nouveau code en compte exactement 6
    # (schemas/users.py::NewPin).
    username: str = Field(min_length=1, max_length=150)
    pin: str = Field(min_length=4, max_length=8, pattern=r"^\d+$")


class LockStatusPayload(BaseModel):
    username: str = Field(min_length=1, max_length=150)
    mode: str = Field(default="password", pattern=r"^(password|pin)$")


class PasswordChangePayload(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: NewPassword


class FirstLoginPayload(BaseModel):
    """Première connexion d'un Chef NOC : nouvel identifiant ET nouveau mot de passe."""

    current_password: str = Field(min_length=1, max_length=256)
    new_username: str = Field(min_length=3, max_length=50, pattern=_USERNAME_PATTERN)
    new_password: NewPassword


class PasswordResetRequestPayload(BaseModel):
    # Identifiant OU adresse électronique du compte.
    identifier: str = Field(min_length=1, max_length=254)


class PinResetRequestPayload(BaseModel):
    # Identifiant OU adresse électronique du compte.
    identifier: str = Field(min_length=1, max_length=254)


class PasswordResetConfirmPayload(BaseModel):
    token: str = Field(min_length=20, max_length=200)
    new_password: NewPassword


class PinResetConfirmPayload(BaseModel):
    token: str = Field(min_length=20, max_length=200)
    new_pin: NewPin


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_in: int
    user: UserOut

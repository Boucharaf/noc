"""Chef NOC accounts must also change their username at first login.

Revision ID: 0015_must_change_username
Revises: 0014_ticket_links
Create Date: 2026-11-26
"""

from alembic import op

revision = "0015_must_change_username"
down_revision = "0014_ticket_links"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Défaut FALSE : les comptes existants, déjà en service, ne sont pas
    # concernés. Seuls les comptes Chef NOC créés à partir de maintenant le sont.
    op.execute(
        "ALTER TABLE noc_user ADD COLUMN IF NOT EXISTS "
        "must_change_username BOOLEAN NOT NULL DEFAULT FALSE"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE noc_user DROP COLUMN IF EXISTS must_change_username")

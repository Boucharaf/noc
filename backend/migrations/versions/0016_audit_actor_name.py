"""Audit log keeps the author's name, so accounts can be deleted.

Revision ID: 0016_audit_actor_name
Revises: 0015_must_change_username
Create Date: 2026-12-11
"""

from alembic import op

revision = "0016_audit_actor_name"
down_revision = "0015_must_change_username"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # La suppression d'un compte met user_id à NULL (ON DELETE SET NULL) :
    # sans ce nom figé au moment de l'écriture, le journal perdrait l'auteur.
    op.execute("ALTER TABLE ops_audit_log ADD COLUMN IF NOT EXISTS actor_name TEXT")
    op.execute(
        "UPDATE ops_audit_log a SET actor_name = COALESCE(u.full_name, u.username) "
        "FROM noc_user u WHERE a.user_id = u.id AND a.actor_name IS NULL"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE ops_audit_log DROP COLUMN IF EXISTS actor_name")

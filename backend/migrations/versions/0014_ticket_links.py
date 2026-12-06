"""Manual ticket to equipment links (AM-19).

Revision ID: 0014_ticket_links
Revises: 0013_availability_weights
Create Date: 2026-11-25
"""

from alembic import op

revision = "0014_ticket_links"
down_revision = "0013_availability_weights"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS ops_ticket_link (
            id          SERIAL PRIMARY KEY,
            ticket_key  TEXT NOT NULL UNIQUE,
            node_id     TEXT NOT NULL,
            node_name   TEXT,
            note        TEXT,
            created_by  INTEGER REFERENCES noc_user(id) ON DELETE SET NULL,
            created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS ops_ticket_link")

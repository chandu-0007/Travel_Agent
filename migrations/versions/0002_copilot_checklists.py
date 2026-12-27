"""copilot shared checklists

Revision ID: 0002
Revises: 0001
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0002"
down_revision: Union[str, None] = "0001"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "copilot_checklists",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column(
            "trip_id",
            sa.String(36),
            sa.ForeignKey("trips.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("token", sa.String(64), nullable=False),
        sa.Column("items", sa.JSON(), nullable=True),
        sa.Column("members", sa.JSON(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(), nullable=False, server_default=sa.text("NOW()")
        ),
        sa.Column(
            "updated_at", sa.DateTime(), nullable=False, server_default=sa.text("NOW()")
        ),
    )
    op.create_index(
        "ix_copilot_checklists_trip_id",
        "copilot_checklists",
        ["trip_id"],
        unique=True,
    )
    op.create_index(
        "ix_copilot_checklists_token",
        "copilot_checklists",
        ["token"],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("ix_copilot_checklists_token", table_name="copilot_checklists")
    op.drop_index("ix_copilot_checklists_trip_id", table_name="copilot_checklists")
    op.drop_table("copilot_checklists")

import os
from dataclasses import dataclass
from pathlib import Path

@dataclass(frozen=True)
class Settings:
    meko_url: str
    meko_api_key: str | None
    datapack_id: str | None
    amp_host: str | None
    amp_port: int
    amp_user: str
    amp_password: str | None
    amp_db: str
    yb_dsn: str
    search_budget: str
    search_cap: int
    backup_dir: Path
    snapshot_path: Path
    claude_config_dir: str | None = None

    def require_datapack(self) -> str:
        if not self.datapack_id:
            raise RuntimeError("MEKO_DATAPACK_ID is not set: live commands need the datapack to read and write")
        return self.datapack_id

    def amp_conninfo(self) -> dict:
        if not self.amp_password:
            raise RuntimeError("AMP_PASSWORD is not set")
        return dict(host=self.amp_host, port=self.amp_port, user=self.amp_user, password=self.amp_password,
                    dbname=self.amp_db, sslmode="require", connect_timeout=20)


def load() -> Settings:
    root = Path(os.environ.get("RECALL_HOME", Path.cwd()))
    return Settings(
        meko_url=os.environ.get("MEKO_URL", "https://mcp.mekodata.ai/mcp"),
        meko_api_key=os.environ.get("MEKO_API_KEY"),
        datapack_id=os.environ.get("MEKO_DATAPACK_ID") or None,
        amp_host=os.environ.get("AMP_HOST"),
        amp_port=int(os.environ.get("AMP_PORT", "20014")),
        amp_user=os.environ.get("AMP_USER", "admin"),
        amp_password=os.environ.get("AMP_PASSWORD"),
        amp_db=os.environ.get("AMP_DB", "postgres"),
        yb_dsn=os.environ.get("YB_DSN", "host=127.0.0.1 port=15433 user=yugabyte dbname=recall_lab"),
        search_budget=os.environ.get("RECALL_SEARCH_BUDGET", "day4"),
        search_cap=int(os.environ.get("RECALL_SEARCH_CAP", "50")),
        backup_dir=Path(os.environ.get("RECALL_BACKUP_DIR", root / "backups")),
        snapshot_path=Path(os.environ.get("RECALL_SNAPSHOT", root / "web-data" / "snapshot.json")),
        claude_config_dir=os.environ.get("RECALL_CLAUDE_CONFIG_DIR"),
    )

import os
import re
import shutil
import uuid
from pathlib import Path


def _root() -> Path:
    configured = os.getenv("DOCUMENT_STORAGE_DIR", "").strip()
    if not configured:
        raise RuntimeError("Configura DOCUMENT_STORAGE_DIR y un volumen persistente de Railway en /data.")
    root = Path(configured)
    if not root.is_absolute() or not str(root).startswith("/data/"):
        raise RuntimeError("DOCUMENT_STORAGE_DIR debe estar dentro del volumen /data de Railway.")
    if not os.path.ismount("/data"):
        raise RuntimeError("No se detecta el volumen persistente montado en /data.")
    root.mkdir(parents=True, exist_ok=True)
    resolved = root.resolve()
    if not str(resolved).startswith("/data/"):
        raise RuntimeError("El directorio de documentos debe permanecer dentro de /data.")
    return resolved


def save_document(application_id: int, extension: str, content: bytes) -> str:
    root = _root()
    folder = root / str(application_id)
    folder.mkdir(parents=True, exist_ok=True)
    key = f"{application_id}/{uuid.uuid4().hex}.{extension}"
    destination = (root / key).resolve()
    if root not in destination.parents:
        raise RuntimeError("Ruta de almacenamiento no válida.")
    destination.write_bytes(content)
    try:
        destination.chmod(0o600)
    except OSError:
        pass
    return key


def document_path(storage_key: str) -> Path:
    if not re.fullmatch(r"[0-9]+/[a-f0-9]{32}\.(pdf|jpg|png|webp)", storage_key or ""):
        raise RuntimeError("Referencia de archivo no válida.")
    root = _root()
    path = (root / storage_key).resolve()
    if root not in path.parents or not path.is_file():
        raise FileNotFoundError("El archivo no está disponible en el almacenamiento privado.")
    return path


def quarantine_application_files(application_id: int) -> Path | None:
    root = _root()
    folder = root / str(application_id)
    if not folder.exists():
        return None
    quarantine = root / f".trash-{application_id}-{uuid.uuid4().hex}"
    folder.rename(quarantine)
    return quarantine


def restore_quarantined_files(application_id: int, quarantine: Path | None) -> None:
    if quarantine is None or not quarantine.exists():
        return
    root = _root()
    destination = root / str(application_id)
    if destination.exists():
        raise RuntimeError("No se puede restaurar el expediente: la carpeta de destino ya existe.")
    quarantine.rename(destination)


def purge_quarantined_files(quarantine: Path | None) -> None:
    if quarantine is not None and quarantine.exists():
        shutil.rmtree(quarantine)

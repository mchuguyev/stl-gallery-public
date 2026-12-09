#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import posixpath
import secrets
import shutil
import signal
import socket
import subprocess
import threading
import time
import urllib.parse
import uuid
from dataclasses import dataclass, field
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Iterable


APP_DIR = Path(__file__).resolve().parent
STATIC_DIR = APP_DIR / "static"
REQUEST_TOKEN = secrets.token_urlsafe(32)
MAX_REQUEST_BYTES = 2 * 1024 * 1024

SOURCE_LABELS = {
    "github": "GitHub 3D Projects",
    "downloads": "Downloads",
    "documents": "Documents",
}

MODEL_EXTENSIONS = {
    ".stl": "stl",
    ".scad": "scad",
}

KIND_ORDER = {
    "scad": 0,
    "stl": 1,
}

MAX_SCAD_SOURCE_BYTES = 300_000
GENERATION_TERMINAL_STATUSES = {"complete", "failed", "cancelled"}


@dataclass(frozen=True)
class GalleryConfig:
    downloads_dir: Path
    documents_dir: Path
    github_projects_dir: Path
    home_dir: Path | None = None
    misc_dir: Path | None = None
    trash_dir: Path | None = None
    openscad_path: Path | str | None = None

    @classmethod
    def default(cls) -> "GalleryConfig":
        home = Path.home()
        return cls(
            downloads_dir=home / "Downloads",
            documents_dir=home / "Documents",
            github_projects_dir=home / "Documents" / "3D Projects",
            home_dir=home,
        )

    def misc_target_dir(self) -> Path:
        return self.misc_dir or self.github_projects_dir / "Misc"

    def trash_target_dir(self) -> Path:
        return self.trash_dir or (self.home_dir or Path.home()) / ".Trash"

    def openscad_executable(self) -> str:
        if self.openscad_path:
            return str(self.openscad_path)

        executable = shutil.which("openscad")
        if executable:
            return executable

        for candidate in (
            Path("/opt/homebrew/bin/openscad"),
            Path("/usr/local/bin/openscad"),
            Path("/Applications/OpenSCAD.app/Contents/MacOS/OpenSCAD"),
        ):
            if candidate.exists():
                return str(candidate)

        return "openscad"


def _resolve_existing(path: Path) -> Path | None:
    try:
        return path.expanduser().resolve()
    except OSError:
        return None


def _is_relative_to(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def _relative_display_path(path: Path, root: Path | None) -> str:
    if root and _is_relative_to(path, root):
        return path.relative_to(root).as_posix()
    return path.as_posix()


def _is_ignored_scan_path(path: Path) -> bool:
    return ".worktrees" in path.parts


def _iter_stl_files(root: Path) -> Iterable[Path]:
    if not root.exists():
        return

    for path in root.rglob("*"):
        if _is_ignored_scan_path(path):
            continue
        if path.is_file() and path.suffix.lower() == ".stl":
            yield path


def _iter_model_files(root: Path) -> Iterable[Path]:
    if not root.exists():
        return

    for path in root.rglob("*"):
        if _is_ignored_scan_path(path):
            continue
        if path.is_file() and path.suffix.lower() in MODEL_EXTENSIONS:
            yield path


def _source_for_path(path: Path, config: GalleryConfig) -> tuple[str, Path]:
    roots = [
        ("github", config.github_projects_dir),
        ("downloads", config.downloads_dir),
        ("documents", config.documents_dir),
    ]

    for source, root in roots:
        resolved_root = _resolve_existing(root)
        if resolved_root and _is_relative_to(path, resolved_root):
            return source, resolved_root

    return "documents", config.documents_dir.resolve()


def _file_item(path: Path, source: str, source_root: Path, home_root: Path | None) -> dict:
    relative_path = path.relative_to(source_root)
    directory_path = relative_path.parent
    stat = path.stat()
    kind = MODEL_EXTENSIONS.get(path.suffix.lower(), path.suffix.lower().lstrip("."))
    relative_posix = relative_path.as_posix()
    directory_posix = "" if directory_path == Path(".") else directory_path.as_posix()
    tree_path = _relative_display_path(path, home_root)
    tree_directory_posix = _relative_display_path(path.parent, home_root)

    return {
        "id": f"{source}:{relative_posix}",
        "name": path.name,
        "stem": path.stem,
        "kind": kind,
        "path": str(path),
        "relativePath": relative_posix,
        "directoryId": f"{source}:{directory_posix}",
        "directoryPath": directory_posix,
        "directoryName": source_root.name if directory_posix == "" else directory_path.name,
        "treePath": tree_path,
        "treeDirectoryId": f"tree:{tree_directory_posix}",
        "treeDirectoryPath": tree_directory_posix,
        "treeDirectoryName": home_root.name if tree_directory_posix == "" and home_root else path.parent.name,
        "folder": str(path.parent),
        "source": source,
        "sourceLabel": SOURCE_LABELS[source],
        "size": stat.st_size,
        "modified": stat.st_mtime,
    }


def _collect_files(config: GalleryConfig, model_files: bool) -> list[dict]:
    roots = [config.github_projects_dir, config.downloads_dir, config.documents_dir]
    home_root = _resolve_existing(config.home_dir or Path.home())
    seen_paths: set[Path] = set()
    items: list[dict] = []

    for root in roots:
        resolved_root = _resolve_existing(root)
        if not resolved_root:
            continue

        iterator = _iter_model_files(resolved_root) if model_files else _iter_stl_files(resolved_root)
        for raw_path in iterator:
            path = _resolve_existing(raw_path)
            if not path or path in seen_paths:
                continue

            source, source_root = _source_for_path(path, config)
            seen_paths.add(path)
            items.append(_file_item(path, source, source_root, home_root))

    return sorted(items, key=lambda item: (item["source"], item["relativePath"].lower()))


def collect_stl_files(config: GalleryConfig | None = None) -> list[dict]:
    config = config or GalleryConfig.default()
    return _collect_files(config, model_files=False)


def _group_id_for_file(item: dict) -> str:
    group_path = f"{item['directoryPath']}/{item['stem']}" if item["directoryPath"] else item["stem"]
    return f"{item['source']}:{group_path}"


def _group_model_files(items: list[dict]) -> list[dict]:
    groups: dict[tuple[str, str, str], dict] = {}

    for item in items:
        key = (item["source"], item["directoryPath"], item["stem"].casefold())
        if key not in groups:
            groups[key] = {
                "id": _group_id_for_file(item),
                "name": item["stem"],
                "path": item["path"],
                "relativePath": item["directoryPath"],
                "directoryId": item["directoryId"],
                "directoryPath": item["directoryPath"],
                "directoryName": item["directoryName"],
                "treePath": item["treeDirectoryPath"],
                "treeDirectoryId": item["treeDirectoryId"],
                "treeDirectoryPath": item["treeDirectoryPath"],
                "treeDirectoryName": item["treeDirectoryName"],
                "folder": item["folder"],
                "source": item["source"],
                "sourceLabel": item["sourceLabel"],
                "files": [],
                "kinds": [],
                "previewFileId": None,
                "size": 0,
                "modified": item["modified"],
            }

        group = groups[key]
        group["files"].append(item)
        group["size"] += item["size"]
        group["modified"] = max(group["modified"], item["modified"])

    result = []
    for group in groups.values():
        group["files"].sort(key=lambda item: (KIND_ORDER.get(item["kind"], 99), item["name"].lower()))
        group["kinds"] = sorted({item["kind"] for item in group["files"]}, key=lambda kind: KIND_ORDER.get(kind, 99))
        preview = next((item for item in group["files"] if item["kind"] == "stl"), None)
        group["previewFileId"] = preview["id"] if preview else None
        result.append(group)

    return sorted(result, key=lambda item: (item["source"], item["treePath"].lower(), item["name"].lower()))


def collect_model_groups(config: GalleryConfig | None = None) -> list[dict]:
    config = config or GalleryConfig.default()
    return _group_model_files(_collect_files(config, model_files=True))


def find_item_by_id(file_id: str, config: GalleryConfig | None = None) -> dict | None:
    for item in collect_stl_files(config):
        if item["id"] == file_id:
            return item
    return None


class GalleryFileIndex:
    def __init__(self, config: GalleryConfig):
        self.config = config
        self._lock = threading.RLock()
        self._groups: list[dict] = []
        self._by_group_id: dict[str, dict] = {}
        self._by_file_id: dict[str, dict] = {}

    def refresh(self) -> list[dict]:
        groups = collect_model_groups(self.config)
        by_group_id = {item["id"]: item for item in groups}
        by_file_id = {file["id"]: file for group in groups for file in group["files"]}
        with self._lock:
            self._groups = groups
            self._by_group_id = by_group_id
            self._by_file_id = by_file_id
        return groups

    def files(self) -> list[dict]:
        with self._lock:
            if self._groups:
                return list(self._groups)
        return self.refresh()

    def find(self, file_id: str) -> dict | None:
        item = self.find_file(file_id)
        if item:
            return item
        group = self.find_group(file_id)
        if group and group["previewFileId"]:
            return self.find_file(group["previewFileId"])
        return None

    def find_file(self, file_id: str) -> dict | None:
        with self._lock:
            item = self._by_file_id.get(file_id)
            has_index = bool(self._groups)
        if item or has_index:
            return item

        self.refresh()
        with self._lock:
            return self._by_file_id.get(file_id)

    def find_group(self, group_id: str) -> dict | None:
        with self._lock:
            item = self._by_group_id.get(group_id)
            has_index = bool(self._groups)
        if item or has_index:
            return item

        self.refresh()
        with self._lock:
            return self._by_group_id.get(group_id)


def _unique_destination_path(path: Path) -> Path:
    if not path.exists():
        return path

    counter = 2
    while True:
        candidate = path.with_name(f"{path.stem} {counter}{path.suffix}")
        if not candidate.exists():
            return candidate
        counter += 1


def _find_scad_file(file_index: GalleryFileIndex, model_id: str) -> dict:
    item = file_index.find_file(model_id)
    if item and item["kind"] == "scad":
        return item

    group = file_index.find_group(model_id)
    if not group:
        raise ValueError("Model group not found")

    scad_file = next((file for file in group["files"] if file["kind"] == "scad"), None)
    if not scad_file:
        raise ValueError("SCAD file not found")
    return scad_file


def _generation_paths(file_index: GalleryFileIndex, model_id: str) -> tuple[dict, Path, Path, Path]:
    scad_file = _find_scad_file(file_index, model_id)
    source = Path(scad_file["path"]).resolve()
    target_dir = source.parent
    destination = _unique_destination_path(target_dir / f"{source.stem}.stl")
    return scad_file, source, target_dir, destination


def _openscad_command(file_index: GalleryFileIndex, source: Path, destination: Path) -> list[str]:
    return [
        file_index.config.openscad_executable(),
        "-o",
        str(destination),
        str(source),
    ]


def _generated_result(file_index: GalleryFileIndex, source: Path, target_dir: Path, destination: Path) -> dict:
    groups = file_index.refresh()
    generated_file = None
    generated_group = None
    destination_resolved = destination.resolve()
    for refreshed_group in groups:
        for file in refreshed_group["files"]:
            if Path(file["path"]).resolve() == destination_resolved:
                generated_file = file
                generated_group = refreshed_group
                break
        if generated_file:
            break

    return {
        "targetDir": str(target_dir),
        "generated": {
            "sourcePath": str(source),
            "destinationPath": str(destination),
            "fileId": generated_file["id"] if generated_file else None,
            "groupId": generated_group["id"] if generated_group else None,
        },
    }


@dataclass
class GenerationJob:
    id: str
    model_id: str
    source_path: str
    destination_path: str
    started_at: float = field(default_factory=time.monotonic)
    finished_at: float | None = None
    status: str = "running"
    error: str | None = None
    generated: dict | None = None
    process: subprocess.Popen | None = field(default=None, repr=False)
    cancel_requested: bool = False
    lock: threading.RLock = field(default_factory=threading.RLock, repr=False)
    done: threading.Event = field(default_factory=threading.Event, repr=False)

    def as_dict(self) -> dict:
        with self.lock:
            end_time = self.finished_at or time.monotonic()
            return {
                "id": self.id,
                "modelId": self.model_id,
                "sourcePath": self.source_path,
                "destinationPath": self.destination_path,
                "status": self.status,
                "error": self.error,
                "generated": self.generated,
                "elapsedSeconds": round(max(0, end_time - self.started_at), 1),
            }


class GenerationJobManager:
    def __init__(self, file_index: GalleryFileIndex):
        self.file_index = file_index
        self._lock = threading.RLock()
        self._jobs: dict[str, GenerationJob] = {}

    def start(self, model_id: str) -> dict:
        _, source, _, destination = _generation_paths(self.file_index, model_id)
        job = GenerationJob(
            id=uuid.uuid4().hex,
            model_id=model_id,
            source_path=str(source),
            destination_path=str(destination),
        )
        with self._lock:
            self._jobs[job.id] = job

        thread = threading.Thread(target=self._run_job, args=(job,), daemon=True)
        thread.start()
        return job.as_dict()

    def status(self, job_id: str) -> dict:
        job = self._get_job(job_id)
        return job.as_dict()

    def cancel(self, job_id: str) -> dict:
        job = self._get_job(job_id)
        with job.lock:
            if job.status in GENERATION_TERMINAL_STATUSES:
                return job.as_dict()
            job.cancel_requested = True
            job.status = "cancelling"
            process = job.process

        if process and process.poll() is None:
            self._terminate_process(process)
            threading.Thread(target=self._kill_later, args=(process,), daemon=True).start()

        return job.as_dict()

    def wait(self, job_id: str, timeout: float | None = None) -> dict:
        job = self._get_job(job_id)
        if not job.done.wait(timeout):
            raise TimeoutError(f"Generation job did not finish within {timeout} seconds")
        return job.as_dict()

    def _get_job(self, job_id: str) -> GenerationJob:
        with self._lock:
            job = self._jobs.get(job_id)
        if not job:
            raise ValueError("Generation job not found")
        return job

    def _run_job(self, job: GenerationJob) -> None:
        source = Path(job.source_path)
        destination = Path(job.destination_path)
        target_dir = destination.parent
        command = _openscad_command(self.file_index, source, destination)

        try:
            with job.lock:
                if job.cancel_requested:
                    job.status = "cancelled"
                    job.finished_at = time.monotonic()
                    return

            process = subprocess.Popen(
                command,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                start_new_session=(os.name == "posix"),
            )
            with job.lock:
                job.process = process
                cancel_after_start = job.cancel_requested

            if cancel_after_start:
                self._terminate_process(process)
                threading.Thread(target=self._kill_later, args=(process,), daemon=True).start()

            stdout, stderr = process.communicate()
            with job.lock:
                cancelled = job.cancel_requested or job.status == "cancelling"
                if cancelled:
                    job.status = "cancelled"
                elif process.returncode != 0:
                    job.status = "failed"
                    job.error = stderr.strip() or stdout.strip() or "OpenSCAD failed to generate STL"
                elif not destination.exists() or destination.stat().st_size == 0:
                    job.status = "failed"
                    job.error = "OpenSCAD did not produce a non-empty STL"
                else:
                    result = _generated_result(self.file_index, source, target_dir, destination)
                    job.status = "complete"
                    job.generated = result["generated"]
                job.finished_at = time.monotonic()
        except Exception as error:
            with job.lock:
                job.status = "cancelled" if job.cancel_requested else "failed"
                job.error = None if job.cancel_requested else str(error)
                job.finished_at = time.monotonic()
        finally:
            job.done.set()

    def _terminate_process(self, process: subprocess.Popen) -> None:
        try:
            if os.name == "posix":
                os.killpg(process.pid, signal.SIGTERM)
            else:
                process.terminate()
        except ProcessLookupError:
            return
        except OSError:
            return

    def _kill_later(self, process: subprocess.Popen) -> None:
        time.sleep(1)
        if process.poll() is not None:
            return
        try:
            if os.name == "posix":
                os.killpg(process.pid, signal.SIGKILL)
            else:
                process.kill()
        except ProcessLookupError:
            return
        except OSError:
            return


def copy_group_to_misc(file_index: GalleryFileIndex, group_id: str) -> dict:
    group = file_index.find_group(group_id)
    if not group:
        raise ValueError("Model group not found")

    target_dir = file_index.config.misc_target_dir()
    target_dir.mkdir(parents=True, exist_ok=True)
    copied = []

    for file in group["files"]:
        source = Path(file["path"])
        destination = _unique_destination_path(target_dir / source.name)
        shutil.copy2(source, destination)
        copied.append({
            "id": file["id"],
            "sourcePath": str(source),
            "destinationPath": str(destination),
        })

    file_index.refresh()
    return {
        "targetDir": str(target_dir),
        "copied": copied,
    }


def read_scad_source(file_index: GalleryFileIndex, model_id: str, max_bytes: int = MAX_SCAD_SOURCE_BYTES) -> dict:
    scad_file = _find_scad_file(file_index, model_id)
    path = Path(scad_file["path"]).resolve()

    with path.open("rb") as source_file:
        body = source_file.read(max_bytes + 1)

    truncated = len(body) > max_bytes
    text = body[:max_bytes].decode("utf-8", errors="replace")
    return {
        "source": {
            "id": scad_file["id"],
            "path": str(path),
            "text": text,
            "truncated": truncated,
        },
    }


def save_scad_source(file_index: GalleryFileIndex, model_id: str, text: str) -> dict:
    if not isinstance(text, str):
        raise ValueError("SCAD source text is required")

    scad_file = _find_scad_file(file_index, model_id)
    path = Path(scad_file["path"]).resolve()
    path.write_text(text, encoding="utf-8")
    stat = path.stat()
    file_index.refresh()
    return {
        "source": {
            "id": scad_file["id"],
            "path": str(path),
            "text": text,
            "truncated": False,
            "size": stat.st_size,
            "modified": stat.st_mtime,
        },
    }


def generate_stl_from_scad(file_index: GalleryFileIndex, model_id: str) -> dict:
    _, source, target_dir, destination = _generation_paths(file_index, model_id)
    command = _openscad_command(file_index, source, destination)
    completed = subprocess.run(command, capture_output=True, text=True)
    if completed.returncode != 0:
        message = completed.stderr.strip() or completed.stdout.strip() or "OpenSCAD failed to generate STL"
        raise RuntimeError(message)
    if not destination.exists() or destination.stat().st_size == 0:
        raise RuntimeError("OpenSCAD did not produce a non-empty STL")

    return _generated_result(file_index, source, target_dir, destination)


def move_group_to_trash(file_index: GalleryFileIndex, group_id: str) -> dict:
    group = file_index.find_group(group_id)
    if not group:
        raise ValueError("Model group not found")

    trash_dir = file_index.config.trash_target_dir()
    trash_dir.mkdir(parents=True, exist_ok=True)
    moved = []

    for file in group["files"]:
        source = Path(file["path"])
        if not source.exists():
            continue
        destination = _unique_destination_path(trash_dir / source.name)
        shutil.move(str(source), str(destination))
        moved.append({
            "id": file["id"],
            "sourcePath": str(source),
            "trashPath": str(destination),
        })

    file_index.refresh()
    return {
        "trashDir": str(trash_dir),
        "moved": moved,
    }


class GalleryRequestHandler(SimpleHTTPRequestHandler):
    config = GalleryConfig.default()
    file_index = GalleryFileIndex(config)
    generation_jobs = GenerationJobManager(file_index)

    def _allow_request(self, write: bool = False) -> bool:
        # Loopback binding alone does not prevent requests from hostile web pages.
        port = self.server.server_address[1]
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if port == 80:
            hosts.update({"127.0.0.1", "localhost"})
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        if (len(self.headers.get_all("Host", [])) != 1 or host not in hosts
                or len(self.headers.get_all("Origin", [])) > 1
                or (origin is not None and origin != f"http://{host}")
                or self.headers.get("Sec-Fetch-Site") == "cross-site"):
            self._send_json({"error": "Local same-origin request required"}, HTTPStatus.FORBIDDEN)
            return False
        if write and not secrets.compare_digest(
                self.headers.get("X-Gallery-Token", "").encode(), REQUEST_TOKEN.encode()):
            self._send_json({"error": "Reload the gallery before changing files"}, HTTPStatus.FORBIDDEN)
            return False
        return True

    def do_HEAD(self) -> None:
        # Do not fall back to SimpleHTTPRequestHandler's working-directory server.
        if self._allow_request():
            self.send_error(HTTPStatus.METHOD_NOT_ALLOWED)

    def do_GET(self) -> None:
        if not self._allow_request():
            return
        parsed = urllib.parse.urlparse(self.path)

        if parsed.path == "/api/files":
            self._send_json({"files": self.file_index.refresh()})
            return

        if parsed.path == "/api/scad-source":
            params = urllib.parse.parse_qs(parsed.query)
            model_id = params.get("id", [""])[0]
            self._send_scad_source(model_id)
            return

        if parsed.path == "/api/generation-status":
            params = urllib.parse.parse_qs(parsed.query)
            job_id = params.get("id", [""])[0]
            self._send_generation_status(job_id)
            return

        if parsed.path == "/api/stl":
            params = urllib.parse.parse_qs(parsed.query)
            file_id = params.get("id", [""])[0]
            self._send_stl(file_id)
            return

        self._send_static(parsed.path)

    def do_POST(self) -> None:
        if not self._allow_request(write=True):
            return
        if self.headers.get_content_type() != "application/json":
            self._send_json({"error": "JSON Content-Type required"}, HTTPStatus.UNSUPPORTED_MEDIA_TYPE)
            return
        try:
            payload = self._read_json()
        except (ValueError, UnicodeDecodeError):
            self._send_json({"error": "Invalid JSON request body"}, HTTPStatus.BAD_REQUEST)
            return
        parsed = urllib.parse.urlparse(self.path)

        try:
            group_id = payload.get("id", "")
            if parsed.path == "/api/copy-to-github":
                self._send_json(copy_group_to_misc(self.file_index, group_id))
                return
            if parsed.path == "/api/save-scad-source":
                self._send_json(save_scad_source(self.file_index, group_id, payload.get("text")))
                return
            if parsed.path == "/api/generate-stl/start":
                self._send_json({"job": self.generation_jobs.start(group_id)}, status=HTTPStatus.ACCEPTED)
                return
            if parsed.path == "/api/generate-stl":
                self._send_json(generate_stl_from_scad(self.file_index, group_id))
                return
            if parsed.path == "/api/cancel-generation":
                self._send_json({"job": self.generation_jobs.cancel(group_id)})
                return
            if parsed.path == "/api/move-to-trash":
                self._send_json(move_group_to_trash(self.file_index, group_id))
                return
        except ValueError as error:
            self._send_json({"error": str(error)}, status=HTTPStatus.NOT_FOUND)
            return
        except OSError as error:
            self._send_json({"error": str(error)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return
        except RuntimeError as error:
            self._send_json({"error": str(error)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        self.send_error(HTTPStatus.NOT_FOUND)

    def _read_json(self) -> dict:
        if self.headers.get("Transfer-Encoding") or len(self.headers.get_all("Content-Length", [])) != 1:
            raise ValueError("A single Content-Length is required")
        length = int(self.headers.get("Content-Length", "0"))
        if not 0 < length <= MAX_REQUEST_BYTES:
            raise ValueError("Invalid request size")
        body = self.rfile.read(length)
        value = json.loads(body.decode("utf-8"))
        if not isinstance(value, dict):
            raise ValueError("Expected an object")
        return value

    def _send_json(self, value: dict, status: HTTPStatus = HTTPStatus.OK) -> None:
        body = json.dumps(value, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_stl(self, file_id: str) -> None:
        item = self.file_index.find_file(file_id)
        if not item:
            group = self.file_index.find_group(file_id)
            if group and group["previewFileId"]:
                item = self.file_index.find_file(group["previewFileId"])
        if not item:
            self.send_error(HTTPStatus.NOT_FOUND, "STL file not found")
            return

        path = Path(item["path"])
        try:
            body = path.read_bytes()
        except OSError:
            self.send_error(HTTPStatus.NOT_FOUND, "STL file cannot be read")
            return

        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "model/stl")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, socket.error):
            return

    def _send_scad_source(self, model_id: str) -> None:
        try:
            self._send_json(read_scad_source(self.file_index, model_id))
        except ValueError as error:
            self._send_json({"error": str(error)}, status=HTTPStatus.NOT_FOUND)
        except OSError as error:
            self._send_json({"error": str(error)}, status=HTTPStatus.INTERNAL_SERVER_ERROR)

    def _send_generation_status(self, job_id: str) -> None:
        try:
            self._send_json({"job": self.generation_jobs.status(job_id)})
        except ValueError as error:
            self._send_json({"error": str(error)}, status=HTTPStatus.NOT_FOUND)

    def _send_static(self, request_path: str) -> None:
        clean_path = posixpath.normpath(urllib.parse.unquote(request_path))
        if clean_path == "/" or clean_path == ".":
            clean_path = "/index.html"

        target = (STATIC_DIR / clean_path.lstrip("/")).resolve()
        if not _is_relative_to(target, STATIC_DIR.resolve()) or not target.is_file():
            self.send_error(HTTPStatus.NOT_FOUND)
            return

        body = target.read_bytes()
        if target.name == "index.html":
            body = body.replace(b"__GALLERY_REQUEST_TOKEN__", REQUEST_TOKEN.encode())
        content_type = mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, format: str, *args) -> None:
        print("%s - %s" % (self.address_string(), format % args))


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Local STL gallery viewer")
    parser.add_argument("--host", choices=["127.0.0.1", "localhost"], default="127.0.0.1")
    parser.add_argument("--port", type=int, default=4173)
    parser.add_argument("--downloads", type=Path, default=GalleryConfig.default().downloads_dir)
    parser.add_argument("--documents", type=Path, default=GalleryConfig.default().documents_dir)
    parser.add_argument("--github-projects", type=Path, default=GalleryConfig.default().github_projects_dir)
    parser.add_argument("--openscad", type=Path, default=None)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    GalleryRequestHandler.config = GalleryConfig(
        downloads_dir=args.downloads,
        documents_dir=args.documents,
        github_projects_dir=args.github_projects,
        home_dir=Path.home(),
        openscad_path=args.openscad,
    )
    GalleryRequestHandler.file_index = GalleryFileIndex(GalleryRequestHandler.config)
    GalleryRequestHandler.generation_jobs = GenerationJobManager(GalleryRequestHandler.file_index)

    server = ThreadingHTTPServer((args.host, args.port), GalleryRequestHandler)
    print(f"STL Gallery running at http://{args.host}:{args.port}")
    print("Scanning:")
    print(f"  Downloads: {GalleryRequestHandler.config.downloads_dir}")
    print(f"  Documents: {GalleryRequestHandler.config.documents_dir}")
    print(f"  GitHub 3D Projects: {GalleryRequestHandler.config.github_projects_dir}")
    server.serve_forever()


if __name__ == "__main__":
    main()

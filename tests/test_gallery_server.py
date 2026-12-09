import io
import tempfile
import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import (
    GalleryConfig,
    GalleryFileIndex,
    GalleryRequestHandler,
    GenerationJobManager,
    collect_model_groups,
    collect_stl_files,
    copy_group_to_misc,
    generate_stl_from_scad,
    move_group_to_trash,
    read_scad_source,
    save_scad_source,
)


class GalleryScannerTests(unittest.TestCase):
    def test_collects_stl_and_scad_as_model_groups(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = root / "GitHub"

            downloads.mkdir()
            documents.mkdir()
            github.mkdir()

            (downloads / "audio spacer.stl").write_text("solid spacer\nendsolid spacer\n")
            (downloads / "audio spacer.scad").write_text("cube([1, 2, 3]);\n")
            (downloads / "source only.scad").write_text("sphere(d = 4);\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
            )

            groups = collect_model_groups(config)
            groups_by_name = {group["name"]: group for group in groups}

            spacer = groups_by_name["audio spacer"]
            self.assertEqual(spacer["kinds"], ["scad", "stl"])
            self.assertEqual(len(spacer["files"]), 2)
            self.assertEqual(spacer["previewFileId"], "downloads:audio spacer.stl")

            source_only = groups_by_name["source only"]
            self.assertEqual(source_only["kinds"], ["scad"])
            self.assertIsNone(source_only["previewFileId"])

    def test_copy_group_to_misc_copies_all_files_with_conflict_suffixes(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = root / "GitHub"
            misc = github / "Misc"

            downloads.mkdir()
            documents.mkdir()
            misc.mkdir(parents=True)

            (downloads / "stand.stl").write_text("solid stand\nendsolid stand\n")
            (downloads / "stand.scad").write_text("cube(5);\n")
            (misc / "stand.stl").write_text("existing\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
                misc_dir=misc,
            )
            index = GalleryFileIndex(config)
            group = index.refresh()[0]

            result = copy_group_to_misc(index, group["id"])

            destination_names = {Path(item["destinationPath"]).name for item in result["copied"]}
            self.assertEqual(destination_names, {"stand 2.stl", "stand.scad"})
            self.assertEqual((misc / "stand 2.stl").read_text(), "solid stand\nendsolid stand\n")
            self.assertEqual((misc / "stand.scad").read_text(), "cube(5);\n")

    def test_generate_stl_from_scad_writes_stl_next_to_scad_source(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = root / "GitHub"
            fake_openscad = root / "openscad"

            downloads.mkdir()
            documents.mkdir()
            github.mkdir()
            fake_openscad.write_text(
                "#!/bin/sh\n"
                "out=\"\"\n"
                "while [ \"$#\" -gt 0 ]; do\n"
                "  if [ \"$1\" = \"-o\" ]; then\n"
                "    shift\n"
                "    out=\"$1\"\n"
                "  fi\n"
                "  shift\n"
                "done\n"
                "printf 'solid generated\\nendsolid generated\\n' > \"$out\"\n"
            )
            fake_openscad.chmod(0o755)

            (downloads / "stand.scad").write_text("cube(5);\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
                openscad_path=fake_openscad,
            )
            index = GalleryFileIndex(config)
            group = index.refresh()[0]

            result = generate_stl_from_scad(index, group["id"])

            self.assertEqual((downloads / "stand.stl").read_text(), "solid generated\nendsolid generated\n")
            self.assertEqual(result["generated"]["sourcePath"], str((downloads / "stand.scad").resolve()))
            self.assertEqual(result["generated"]["destinationPath"], str((downloads / "stand.stl").resolve()))
            self.assertEqual(result["generated"]["fileId"], "downloads:stand.stl")
            self.assertEqual(result["generated"]["groupId"], "downloads:stand")

    def test_generate_stl_from_scad_accepts_scad_file_id(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = root / "GitHub"
            fake_openscad = root / "openscad"

            downloads.mkdir()
            documents.mkdir()
            github.mkdir()
            fake_openscad.write_text(
                "#!/bin/sh\n"
                "out=\"\"\n"
                "while [ \"$#\" -gt 0 ]; do\n"
                "  if [ \"$1\" = \"-o\" ]; then\n"
                "    shift\n"
                "    out=\"$1\"\n"
                "  fi\n"
                "  shift\n"
                "done\n"
                "printf 'solid generated\\nendsolid generated\\n' > \"$out\"\n"
            )
            fake_openscad.chmod(0o755)
            (downloads / "stand.scad").write_text("cube(5);\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
                openscad_path=fake_openscad,
            )
            index = GalleryFileIndex(config)
            scad_file = index.refresh()[0]["files"][0]

            result = generate_stl_from_scad(index, scad_file["id"])

            self.assertEqual(result["generated"]["sourcePath"], str((downloads / "stand.scad").resolve()))
            self.assertEqual(result["generated"]["fileId"], "downloads:stand.stl")

    def test_generation_job_manager_reports_completion(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = root / "GitHub"
            fake_openscad = root / "openscad"

            downloads.mkdir()
            documents.mkdir()
            github.mkdir()
            fake_openscad.write_text(
                "#!/bin/sh\n"
                "out=\"\"\n"
                "while [ \"$#\" -gt 0 ]; do\n"
                "  if [ \"$1\" = \"-o\" ]; then\n"
                "    shift\n"
                "    out=\"$1\"\n"
                "  fi\n"
                "  shift\n"
                "done\n"
                "printf 'solid generated\\nendsolid generated\\n' > \"$out\"\n"
            )
            fake_openscad.chmod(0o755)
            (downloads / "stand.scad").write_text("cube(5);\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
                openscad_path=fake_openscad,
            )
            manager = GenerationJobManager(GalleryFileIndex(config))
            scad_file = manager.file_index.refresh()[0]["files"][0]

            job = manager.start(scad_file["id"])
            result = manager.wait(job["id"], timeout=3)

            self.assertEqual(result["status"], "complete")
            self.assertEqual(result["generated"]["fileId"], "downloads:stand.stl")
            self.assertGreaterEqual(result["elapsedSeconds"], 0)

    def test_generation_job_manager_can_cancel_running_openscad(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = root / "GitHub"
            fake_openscad = root / "openscad"

            downloads.mkdir()
            documents.mkdir()
            github.mkdir()
            fake_openscad.write_text(
                "#!/bin/sh\n"
                "trap 'exit 130' TERM\n"
                "sleep 5\n"
            )
            fake_openscad.chmod(0o755)
            (downloads / "stand.scad").write_text("cube(5);\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
                openscad_path=fake_openscad,
            )
            manager = GenerationJobManager(GalleryFileIndex(config))
            scad_file = manager.file_index.refresh()[0]["files"][0]

            job = manager.start(scad_file["id"])
            cancelled = manager.cancel(job["id"])
            result = manager.wait(job["id"], timeout=3)

            self.assertTrue(cancelled)
            self.assertEqual(result["status"], "cancelled")
            self.assertFalse((downloads / "stand.stl").exists())

    def test_generate_stl_from_scad_requires_scad_source(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = root / "GitHub"

            downloads.mkdir()
            documents.mkdir()
            github.mkdir()
            (downloads / "stand.stl").write_text("solid stand\nendsolid stand\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
            )
            index = GalleryFileIndex(config)
            group = index.refresh()[0]

            with self.assertRaisesRegex(ValueError, "SCAD file not found"):
                generate_stl_from_scad(index, group["id"])

    def test_read_scad_source_returns_plain_text_for_model_group(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = root / "GitHub"

            downloads.mkdir()
            documents.mkdir()
            github.mkdir()
            source = "cube([1, 2, 3]);\n// note\n"
            (downloads / "stand.scad").write_text(source)

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
            )
            index = GalleryFileIndex(config)
            group = index.refresh()[0]

            result = read_scad_source(index, group["id"])

            self.assertEqual(result["source"]["path"], str((downloads / "stand.scad").resolve()))
            self.assertEqual(result["source"]["text"], source)
            self.assertFalse(result["source"]["truncated"])

    def test_save_scad_source_writes_plain_text_for_scad_file(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = root / "GitHub"

            downloads.mkdir()
            documents.mkdir()
            github.mkdir()
            scad_path = downloads / "stand.scad"
            scad_path.write_text("cube(5);\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
            )
            index = GalleryFileIndex(config)
            scad_file = index.refresh()[0]["files"][0]

            result = save_scad_source(index, scad_file["id"], "sphere(d = 8);\n")

            self.assertEqual(scad_path.read_text(), "sphere(d = 8);\n")
            self.assertEqual(result["source"]["path"], str(scad_path.resolve()))
            self.assertEqual(result["source"]["text"], "sphere(d = 8);\n")
            self.assertGreater(result["source"]["size"], 0)

    def test_move_group_to_trash_moves_all_original_files(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = root / "GitHub"
            trash = root / "Trash"

            downloads.mkdir()
            documents.mkdir()
            github.mkdir()
            trash.mkdir()

            stl = downloads / "bracket.stl"
            scad = downloads / "bracket.scad"
            stl.write_text("solid bracket\nendsolid bracket\n")
            scad.write_text("cube(10);\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
                trash_dir=trash,
            )
            index = GalleryFileIndex(config)
            group = index.refresh()[0]

            result = move_group_to_trash(index, group["id"])

            destination_names = {Path(item["trashPath"]).name for item in result["moved"]}
            self.assertEqual(destination_names, {"bracket.stl", "bracket.scad"})
            self.assertFalse(stl.exists())
            self.assertFalse(scad.exists())
            self.assertTrue((trash / "bracket.stl").exists())
            self.assertTrue((trash / "bracket.scad").exists())

    def test_collects_stl_files_with_source_labels_and_dedupes_roots(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = documents / "Codex" / "3d projects"

            downloads.mkdir()
            documents.mkdir()
            github.mkdir(parents=True)

            (downloads / "downloaded.stl").write_text("solid downloaded\nendsolid downloaded\n")
            (documents / "legacy.STL").write_text("solid legacy\nendsolid legacy\n")
            (github / "project.stl").write_text("solid project\nendsolid project\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
            )

            files = collect_stl_files(config)
            names_to_sources = {item["name"]: item["source"] for item in files}

            self.assertEqual(names_to_sources["downloaded.stl"], "downloads")
            self.assertEqual(names_to_sources["legacy.STL"], "documents")
            self.assertEqual(names_to_sources["project.stl"], "github")
            self.assertEqual(len(files), 3)

    def test_scanner_ignores_git_worktree_copies(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = documents / "Codex" / "3d projects"
            imported = github / "Imported SCAD" / "Documents"
            worktree_imported = github / ".worktrees" / "oakley-glasses-stand" / "Imported SCAD" / "Documents"

            downloads.mkdir()
            documents.mkdir()
            imported.mkdir(parents=True)
            worktree_imported.mkdir(parents=True)

            (imported / "hexagonal spacer 100mm.stl").write_text("solid main\nendsolid main\n")
            (worktree_imported / "hexagonal spacer 100mm.stl").write_text("solid duplicate\nendsolid duplicate\n")
            (worktree_imported / "hexagonal spacer 100mm.scad").write_text("cube(1);\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
                home_dir=root,
            )

            groups = collect_model_groups(config)
            paths = [file["path"] for group in groups for file in group["files"]]

            self.assertEqual(len(groups), 1)
            self.assertTrue(any("Imported SCAD/Documents/hexagonal spacer 100mm.stl" in path for path in paths))
            self.assertFalse(any(".worktrees" in path for path in paths))

    def test_stable_ids_are_relative_to_their_source_root(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = root / "GitHub"

            downloads.mkdir()
            documents.mkdir()
            github.mkdir()

            (downloads / "part.stl").write_text("solid part\nendsolid part\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
            )

            files = collect_stl_files(config)

            self.assertEqual(files[0]["id"], "downloads:part.stl")

    def test_directory_metadata_is_relative_to_the_source_root(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = root / "GitHub"

            nested = github / "Cable Riser" / "build"
            downloads.mkdir()
            documents.mkdir()
            nested.mkdir(parents=True)

            (nested / "riser.stl").write_text("solid riser\nendsolid riser\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
            )

            files = collect_stl_files(config)

            self.assertEqual(files[0]["directoryId"], "github:Cable Riser/build")
            self.assertEqual(files[0]["directoryPath"], "Cable Riser/build")
            self.assertEqual(files[0]["directoryName"], "build")

    def test_tree_metadata_follows_real_home_relative_folder_structure(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = documents / "Codex" / "3d projects"
            project_build = github / "Power Cable Riser" / "build"

            downloads.mkdir()
            documents.mkdir()
            project_build.mkdir(parents=True)

            (project_build / "power_cable_riser.stl").write_text("solid riser\nendsolid riser\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
                home_dir=root,
            )

            files = collect_stl_files(config)

            self.assertEqual(files[0]["source"], "github")
            self.assertEqual(files[0]["treeDirectoryId"], "tree:Documents/Codex/3d projects/Power Cable Riser/build")
            self.assertEqual(files[0]["treeDirectoryPath"], "Documents/Codex/3d projects/Power Cable Riser/build")
            self.assertEqual(files[0]["treeDirectoryName"], "build")
            self.assertEqual(
                files[0]["treePath"],
                "Documents/Codex/3d projects/Power Cable Riser/build/power_cable_riser.stl",
            )

    def test_file_index_reuses_existing_scan_for_stl_lookup(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            downloads = root / "Downloads"
            documents = root / "Documents"
            github = root / "GitHub"

            downloads.mkdir()
            documents.mkdir()
            github.mkdir()

            stl_path = downloads / "part.stl"
            stl_path.write_text("solid part\nendsolid part\n")

            config = GalleryConfig(
                downloads_dir=downloads,
                documents_dir=documents,
                github_projects_dir=github,
            )
            index = GalleryFileIndex(config)

            files = index.refresh()
            stl_path.unlink()
            cached_item = index.find(files[0]["id"])

            self.assertEqual(cached_item["path"], str(stl_path.resolve()))

    def test_static_assets_are_not_cached_so_ui_updates_after_changes(self):
        class StaticResponseRecorder:
            def __init__(self):
                self.headers = {}
                self.wfile = io.BytesIO()

            def send_response(self, status):
                self.status = status

            def send_header(self, name, value):
                self.headers[name] = value

            def end_headers(self):
                pass

            def send_error(self, status):
                raise AssertionError(f"Unexpected static send_error: {status}")

        for path in ("/", "/app.js"):
            handler = StaticResponseRecorder()
            GalleryRequestHandler._send_static(handler, path)
            self.assertEqual(handler.headers.get("Cache-Control"), "no-store")


if __name__ == "__main__":
    unittest.main()

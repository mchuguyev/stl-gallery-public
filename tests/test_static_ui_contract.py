import unittest
from pathlib import Path


APP_DIR = Path(__file__).resolve().parents[1]


class StaticUiContractTests(unittest.TestCase):
    def test_detail_viewer_lives_in_modal_instead_of_bottom_pane(self):
        html = (APP_DIR / "static" / "index.html").read_text()

        self.assertIn('id="modelDialog"', html)
        self.assertIn('aria-modal="true"', html)
        self.assertIn('id="closeModelButton"', html)
        self.assertNotIn('class="viewer-pane"', html)

    def test_gallery_has_fast_then_detailed_thumbnail_pipeline(self):
        script = (APP_DIR / "static" / "app.js").read_text()

        self.assertIn("renderFastThumbnail", script)
        self.assertIn("renderQueuedThumbnail", script)
        self.assertIn("loadFastMesh", script)
        self.assertIn("maxTriangles", script)
        self.assertIn("queueDetailedThumbnail", script)
        self.assertIn("renderDetailedThumbnail", script)
        self.assertIn("detailedThumbnailQueue", script)

    def test_detailed_thumbnails_wait_for_visible_fast_pass_to_drain(self):
        script = (APP_DIR / "static" / "app.js").read_text()

        self.assertIn("hasPendingVisibleFastThumbnails", script)
        self.assertIn("scheduleDetailedThumbnailProcessing", script)
        self.assertIn("pendingFastThumbnailIds", script)
        self.assertIn("queueVisibleFastThumbnails", script)

    def test_preview_material_uses_shared_futuristic_palette(self):
        script = (APP_DIR / "static" / "app.js").read_text()

        self.assertIn("PREVIEW_MATERIAL", script)
        self.assertIn("0.16, 0.72, 0.95", script)
        self.assertIn("0.92, 0.38, 1.0", script)

    def test_refining_status_is_only_for_active_detailed_thumbnail(self):
        script = (APP_DIR / "static" / "app.js").read_text()
        queued_body = script[
            script.index("function queueDetailedThumbnailsForFile"):
            script.index("function renderFastThumbnailForFile")
        ]
        active_body = script[
            script.index("async function loadDetailedThumbnail"):
            script.index("function setThumbnailStatus")
        ]

        self.assertNotIn('"Refining"', queued_body)
        self.assertIn('setThumbnailStatus(canvas, "")', queued_body)
        self.assertIn('setThumbnailStatus(canvas, "Refining")', active_body)
        self.assertIn("await waitForNextFrame()", active_body)

    def test_model_preview_pitch_rotation_wraps_without_clamping(self):
        script = (APP_DIR / "static" / "app.js").read_text()

        self.assertIn("const VIEW_ROTATION_SPEED", script)
        self.assertIn("function normalizeRotation(angle)", script)
        self.assertIn("state.pitch = normalizeRotation(state.pitch + dy * VIEW_ROTATION_SPEED)", script)
        self.assertNotIn("Math.max(-1.35, Math.min(1.35", script)

    def test_thumbnail_cards_show_stl_and_scad_kind_badges(self):
        script = (APP_DIR / "static" / "app.js").read_text()
        css = (APP_DIR / "static" / "style.css").read_text()

        self.assertIn("function renderKindBadges(file)", script)
        self.assertIn('class="kind-badges"', script)
        self.assertIn("file.kinds", script)
        self.assertIn(".kind-badges", css)
        self.assertIn(".kind-badge.scad", css)
        self.assertIn(".kind-badge.stl", css)

    def test_thumbnail_cards_keep_kind_badges_left_and_source_badges_right(self):
        css = (APP_DIR / "static" / "style.css").read_text()
        kind_badges = css[css.index(".kind-badges {"):css.index(".kind-badge {")]
        source_badge = css[css.index(".source-badge {"):css.index(".source-badge.github")]

        self.assertIn("left: 17px;", kind_badges)
        self.assertIn("flex-direction: column;", kind_badges)
        self.assertIn("align-items: flex-start;", kind_badges)
        self.assertNotIn("right: 17px;", kind_badges)
        self.assertIn("right: 17px;", source_badge)
        self.assertNotIn("left: 17px;", source_badge)

    def test_model_dialog_has_generate_copy_to_github_and_trash_actions(self):
        html = (APP_DIR / "static" / "index.html").read_text()
        script = (APP_DIR / "static" / "app.js").read_text()

        self.assertIn('id="generateStlButton"', html)
        self.assertIn('id="copyToGithubButton"', html)
        self.assertIn('id="moveToTrashButton"', html)
        self.assertIn('id="modelFileList"', html)
        self.assertIn("/api/generate-stl", script)
        self.assertIn("/api/copy-to-github", script)
        self.assertIn("/api/move-to-trash", script)
        self.assertIn("Generate STL", html)
        self.assertIn("Move these original files to macOS Trash?", script)

    def test_model_dialog_shows_scad_source_editor(self):
        html = (APP_DIR / "static" / "index.html").read_text()
        script = (APP_DIR / "static" / "app.js").read_text()
        css = (APP_DIR / "static" / "style.css").read_text()
        model_surface = html[
            html.index('class="canvas-wrap model-canvas-wrap"'):
            html.index('<div class="details-bar">')
        ]

        self.assertIn('id="sourceEditor"', html)
        self.assertIn('id="sourceEditor"', model_surface)
        self.assertIn('class="source-editor"', html)
        self.assertIn('id="saveScadButton"', html)
        self.assertIn('id="discardScadButton"', html)
        self.assertIn("/api/scad-source", script)
        self.assertIn("/api/save-scad-source", script)
        self.assertIn("fetchScadSource", script)
        self.assertIn("showScadSource", script)
        self.assertIn("saveScadSource", script)
        self.assertIn("discardScadChanges", script)
        self.assertIn("updateScadEditorDirtyState", script)
        self.assertIn("elements.viewerCanvas.hidden = true", script)
        self.assertIn(".source-editor", css)

    def test_scad_editor_protects_unsaved_changes_before_generation_or_navigation(self):
        script = (APP_DIR / "static" / "app.js").read_text()
        generation = script[
            script.index("async function generateSelectedStl"):
            script.index("async function switchToGeneratedStlPreview")
        ]

        self.assertIn("hasUnsavedScadChanges", script)
        self.assertIn("confirmDiscardScadChanges", script)
        self.assertIn("hasUnsavedScadChanges()", generation)
        self.assertIn("Save or discard SCAD changes before generating STL.", generation)

    def test_model_dialog_file_rows_switch_between_scad_and_stl_modes(self):
        script = (APP_DIR / "static" / "app.js").read_text()
        css = (APP_DIR / "static" / "style.css").read_text()

        self.assertIn("function switchSelectedModelFile", script)
        self.assertIn("data-model-file-id", script)
        self.assertIn("elements.modelFileList.addEventListener", script)
        self.assertIn(".model-file-row.active", css)

    def test_model_dialog_omits_redundant_path_line(self):
        html = (APP_DIR / "static" / "index.html").read_text()
        script = (APP_DIR / "static" / "app.js").read_text()

        self.assertNotIn('id="pathText"', html)
        self.assertNotIn("elements.pathText", script)

    def test_generate_stl_button_is_hidden_outside_scad_mode(self):
        script = (APP_DIR / "static" / "app.js").read_text()

        self.assertIn('elements.generateStlButton.hidden = activeFile.kind !== "scad";', script)

    def test_generate_stl_action_reenables_button_after_errors(self):
        script = (APP_DIR / "static" / "app.js").read_text()
        action = script[
            script.index("async function generateSelectedStl"):
            script.index("async function copySelectedToGithub")
        ]

        self.assertIn("catch (error)", action)
        self.assertIn("throw error;", action)
        self.assertIn("elements.generateStlButton.textContent = \"Generate STL\";", action)
        self.assertIn(
            "elements.generateStlButton.disabled = !activeModelFile() || activeModelFile().kind !== \"scad\";",
            action,
        )

    def test_generate_stl_action_switches_to_generated_stl_preview_on_success(self):
        script = (APP_DIR / "static" / "app.js").read_text()
        action = script[
            script.index("async function generateSelectedStl"):
            script.index("async function copySelectedToGithub")
        ]

        self.assertIn("result.generated.groupId", action)
        self.assertIn("hideGenerationDialog();", action)
        self.assertIn("playGenerationSuccessSound();", action)
        self.assertIn("await switchToGeneratedStlPreview(result);", action)
        self.assertNotIn("await selectFile(result.generated.groupId)", action)

    def test_generated_stl_preview_uses_generated_file_id_and_web_audio_ding(self):
        script = (APP_DIR / "static" / "app.js").read_text()

        self.assertIn("async function switchToGeneratedStlPreview", script)
        self.assertIn("result.generated.fileId", script)
        self.assertIn("await showSelectedModelFile(updatedModel, activeFile)", script)
        self.assertIn("function playGenerationSuccessSound", script)
        self.assertIn("AudioContext", script)
        self.assertIn("createOscillator", script)
        self.assertIn("function playAlarmTone", script)
        self.assertIn('oscillator.type = "square";', script)
        self.assertIn("0.34", script)
        self.assertIn("1568", script)

    def test_generation_status_dialog_shows_elapsed_time_and_terminal_actions(self):
        html = (APP_DIR / "static" / "index.html").read_text()
        script = (APP_DIR / "static" / "app.js").read_text()
        css = (APP_DIR / "static" / "style.css").read_text()

        self.assertIn('id="generationDialog"', html)
        self.assertIn('id="generationElapsed"', html)
        self.assertIn('id="generationMessage"', html)
        self.assertIn('id="cancelGenerationButton"', html)
        self.assertIn('id="dismissGenerationButton"', html)
        self.assertIn("/api/generate-stl/start", script)
        self.assertIn("/api/generation-status", script)
        self.assertIn("/api/cancel-generation", script)
        self.assertIn("startGenerationTimer", script)
        self.assertIn("hideGenerationDialog", script)
        self.assertIn("showGenerationFailed", script)
        self.assertIn(".generation-dialog", css)
        self.assertIn(".generation-progress", css)


if __name__ == "__main__":
    unittest.main()

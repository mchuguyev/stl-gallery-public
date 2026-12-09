const SOURCE_LABELS = {
  github: "GitHub",
  downloads: "Downloads",
  documents: "Documents",
};

const SOURCE_ORDER = ["github", "downloads", "documents"];
const SOURCE_TREE_IDS = {
  github: "tree:Documents/Codex/3d projects",
  downloads: "tree:Downloads",
  documents: "tree:Documents",
};
const FAST_THUMBNAIL_CONCURRENCY = 8;
const DETAILED_THUMBNAIL_CONCURRENCY = 1;
const FAST_PREFETCH_SCREENS = 1.5;
const FAST_PREFETCH_MIN_PX = 700;
const DETAILED_THUMBNAIL_DELAY_MS = 80;
const GENERATION_POLL_INTERVAL_MS = 1000;
const GENERATION_ELAPSED_INTERVAL_MS = 250;
const VIEW_ROTATION_SPEED = 0.01;
const FULL_ROTATION = Math.PI * 2;
const GENERATION_TERMINAL_STATUSES = new Set(["complete", "failed", "cancelled"]);
const PREVIEW_MATERIAL = {
  base: [0.16, 0.72, 0.95],
  rim: [0.92, 0.38, 1.0],
  shadow: [0.05, 0.08, 0.2],
};

const state = {
  files: [],
  filteredFiles: [],
  tree: null,
  selected: null,
  selectedFolderId: "all:",
  source: "all",
  query: "",
  mesh: null,
  activeFileId: null,
  generationJobId: null,
  generationStartedAt: null,
  generationElapsedTimer: null,
  scadEditor: {
    fileId: null,
    originalText: "",
    dirty: false,
    truncated: false,
  },
  yaw: -0.55,
  pitch: 0.55,
  distance: 3.2,
};

const elements = {
  summary: document.getElementById("summary"),
  refreshButton: document.getElementById("refreshButton"),
  searchInput: document.getElementById("searchInput"),
  sourceStats: document.getElementById("sourceStats"),
  folderTree: document.getElementById("folderTree"),
  folderTitle: document.getElementById("folderTitle"),
  folderMeta: document.getElementById("folderMeta"),
  thumbnailGrid: document.getElementById("thumbnailGrid"),
  modelDialog: document.getElementById("modelDialog"),
  viewerTitle: document.getElementById("viewerTitle"),
  viewerMeta: document.getElementById("viewerMeta"),
  modelSurface: document.getElementById("modelSurface"),
  viewerCanvas: document.getElementById("viewerCanvas"),
  generateStlButton: document.getElementById("generateStlButton"),
  saveScadButton: document.getElementById("saveScadButton"),
  discardScadButton: document.getElementById("discardScadButton"),
  copyToGithubButton: document.getElementById("copyToGithubButton"),
  moveToTrashButton: document.getElementById("moveToTrashButton"),
  resetViewButton: document.getElementById("resetViewButton"),
  closeModelButton: document.getElementById("closeModelButton"),
  modelFileList: document.getElementById("modelFileList"),
  sourceEditor: document.getElementById("sourceEditor"),
  copyPathButton: document.getElementById("copyPathButton"),
  generationDialog: document.getElementById("generationDialog"),
  generationTitle: document.getElementById("generationTitle"),
  generationMessage: document.getElementById("generationMessage"),
  generationElapsed: document.getElementById("generationElapsed"),
  generationPath: document.getElementById("generationPath"),
  cancelGenerationButton: document.getElementById("cancelGenerationButton"),
  dismissGenerationButton: document.getElementById("dismissGenerationButton"),
};

let renderer;
let thumbnailRenderer;
let thumbnailRendererUnavailable = false;
let thumbnailObserver;
const stlBufferCache = new Map();
const stlBufferPromises = new Map();
const fastMeshCache = new Map();
const fastMeshPromises = new Map();
const meshCache = new Map();
const meshPromises = new Map();
const thumbnailStatus = new Map();
const thumbnailQueue = [];
const pendingFastThumbnailIds = new Set();
const detailedThumbnailQueue = [];
const detailedThumbnailQueuedIds = new Set();
let thumbnailActiveLoads = 0;
let detailedThumbnailActiveLoads = 0;
let detailedThumbnailTimer = null;

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function formatElapsed(seconds) {
  const total = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(total / 60);
  const remainingSeconds = total % 60;
  if (minutes === 0) return `${remainingSeconds}s`;
  return `${minutes}m ${String(remainingSeconds).padStart(2, "0")}s`;
}

function formatDate(timestamp) {
  return new Intl.DateTimeFormat(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
  }).format(new Date(timestamp * 1000));
}

function fileDirectoryPath(file) {
  if (file.directoryPath !== undefined) return file.directoryPath;
  const parts = file.relativePath.split("/");
  parts.pop();
  return parts.join("/");
}

function fileDirectoryId(file) {
  if (file.directoryId !== undefined) return file.directoryId;
  return `${file.source}:${fileDirectoryPath(file)}`;
}

function fileTreeDirectoryPath(file) {
  if (file.treeDirectoryPath !== undefined) return file.treeDirectoryPath;
  return fileDirectoryPath(file);
}

function fileDisplayPath(file) {
  return file.treePath || file.relativePath || file.path;
}

function modelFilePaths(file) {
  return modelFiles(file).map((item) => item.path);
}

function modelHasScadSource(file) {
  return modelFiles(file).some((item) => item.kind === "scad");
}

function modelFiles(file) {
  return file?.files || (file ? [file] : []);
}

function findModelById(fileId) {
  return state.files.find((item) => item.id === fileId || modelFiles(item).some((file) => file.id === fileId));
}

function findModelFile(file, fileId) {
  return modelFiles(file).find((item) => item.id === fileId);
}

function defaultModelFile(file) {
  return findModelFile(file, file.previewFileId)
    || modelFiles(file).find((item) => item.kind === "scad")
    || modelFiles(file)[0]
    || null;
}

function activeModelFile() {
  if (!state.selected) return null;
  return findModelFile(state.selected, state.activeFileId) || defaultModelFile(state.selected);
}

function hasUnsavedScadChanges() {
  return state.scadEditor.dirty;
}

function confirmDiscardScadChanges() {
  if (!hasUnsavedScadChanges()) return true;
  return window.confirm("Discard unsaved SCAD changes?");
}

function resetScadEditor(fileId = null, text = "", truncated = false) {
  state.scadEditor.fileId = fileId;
  state.scadEditor.originalText = text;
  state.scadEditor.truncated = truncated;
  elements.sourceEditor.value = text;
  elements.sourceEditor.readOnly = truncated;
  updateScadEditorDirtyState();
}

function updateScadEditorDirtyState() {
  const activeFile = activeModelFile();
  const isScad = activeFile?.kind === "scad";
  const isActiveEditor = isScad && state.scadEditor.fileId === activeFile.id;
  state.scadEditor.dirty = Boolean(isActiveEditor && elements.sourceEditor.value !== state.scadEditor.originalText);

  elements.saveScadButton.hidden = !isScad;
  elements.discardScadButton.hidden = !isScad;
  elements.saveScadButton.disabled = !isScad || !state.scadEditor.dirty || state.scadEditor.truncated;
  elements.discardScadButton.disabled = !isScad || !state.scadEditor.dirty;

  if (isScad) {
    elements.generateStlButton.disabled = state.scadEditor.dirty || state.scadEditor.truncated;
  }
}

async function loadFiles() {
  elements.summary.textContent = "Scanning local folders...";
  stlBufferCache.clear();
  stlBufferPromises.clear();
  fastMeshCache.clear();
  fastMeshPromises.clear();
  meshCache.clear();
  meshPromises.clear();
  thumbnailStatus.clear();
  thumbnailQueue.length = 0;
  pendingFastThumbnailIds.clear();
  detailedThumbnailQueue.length = 0;
  detailedThumbnailQueuedIds.clear();
  if (detailedThumbnailTimer !== null) window.clearTimeout(detailedThumbnailTimer);
  detailedThumbnailTimer = null;

  const response = await fetch("/api/files", { cache: "no-store" });
  if (!response.ok) throw new Error(`Failed to load files: ${response.status}`);

  const payload = await response.json();
  state.files = payload.files;
  state.tree = buildFolderTree(state.files);
  state.selectedFolderId = folderExists(state.selectedFolderId) ? state.selectedFolderId : "all:";
  applyFilters();
}

function folderExists(folderId) {
  return folderId === "all:" || Boolean(state.tree?.nodes.get(folderId));
}

function buildFolderTree(files) {
  const nodes = new Map();

  function ensureNode(id, label, path, parentId) {
    if (!nodes.has(id)) {
      nodes.set(id, {
        id,
        label,
        source: "mixed",
        sources: new Set(),
        path,
        parentId,
        children: new Set(),
        count: 0,
      });
    }

    const node = nodes.get(id);
    if (parentId && nodes.has(parentId)) {
      nodes.get(parentId).children.add(id);
    }
    return node;
  }

  const allNode = ensureNode("all:", "All STL files", "", null);
  allNode.source = "all";

  for (const file of files) {
    const directoryPath = fileTreeDirectoryPath(file);
    const parts = directoryPath.split("/").filter(Boolean);
    let parentId = "all:";
    let currentPath = "";

    for (const part of parts) {
      currentPath = currentPath ? `${currentPath}/${part}` : part;
      const id = `tree:${currentPath}`;
      ensureNode(id, part, currentPath, parentId);
      parentId = id;
    }

    const ancestors = ["all:"];
    for (let index = 0; index < parts.length; index += 1) {
      ancestors.push(`tree:${parts.slice(0, index + 1).join("/")}`);
    }

    for (const id of ancestors) {
      const node = nodes.get(id);
      if (!node) continue;
      node.count += 1;
      node.sources.add(file.source);
      if (node.id !== "all:") {
        node.source = node.sources.size === 1 ? [...node.sources][0] : "mixed";
      }
    }
  }

  return { nodes, rootId: "all:" };
}

function applyFilters() {
  const query = state.query.trim().toLowerCase();
  const folder = getSelectedFolder();

  state.filteredFiles = state.files.filter((file) => {
    const sourceMatches = state.source === "all" || file.source === state.source;
    const folderMatches = fileMatchesFolder(file, folder);
    const groupedPaths = (file.files || [])
      .map((item) => `${item.name} ${item.relativePath} ${item.treePath} ${item.path}`)
      .join(" ");
    const haystack = `${file.name} ${file.relativePath} ${fileDisplayPath(file)} ${file.folder} ${groupedPaths}`.toLowerCase();
    const queryMatches = !query || haystack.includes(query);
    return sourceMatches && folderMatches && queryMatches;
  });

  renderStats();
  renderTree();
  renderGalleryHeader(folder);
  renderThumbnails();
  elements.summary.textContent = `${state.filteredFiles.length} of ${state.files.length} STL files`;
}

function getSelectedFolder() {
  if (state.selectedFolderId === "all:") {
    return { id: "all:", label: "All STL files", source: "all", path: "", count: state.files.length };
  }
  return state.tree.nodes.get(state.selectedFolderId) || state.tree.nodes.get("all:");
}

function fileMatchesFolder(file, folder) {
  if (!folder || folder.id === "all:") return true;
  if (!folder.path) return true;

  const directoryPath = fileTreeDirectoryPath(file);
  return directoryPath === folder.path || directoryPath.startsWith(`${folder.path}/`);
}

function renderStats() {
  const counts = { github: 0, downloads: 0, documents: 0 };
  for (const file of state.files) counts[file.source] += 1;

  elements.sourceStats.innerHTML = SOURCE_ORDER.map(
    (source) => `
      <button class="stat-pill" type="button" data-source="${source}">
        <strong>${counts[source]}</strong>
        <span>${SOURCE_LABELS[source]}</span>
      </button>
    `
  ).join("");
}

function renderTree() {
  if (!state.tree) {
    elements.folderTree.innerHTML = '<div class="empty-list">No folders found.</div>';
    return;
  }

  const rootChildIds = [...state.tree.nodes.get("all:").children]
    .filter((id) => state.tree.nodes.get(id)?.count > 0)
    .sort((a, b) => {
      const left = state.tree.nodes.get(a).label.toLowerCase();
      const right = state.tree.nodes.get(b).label.toLowerCase();
      return left.localeCompare(right);
    });

  const html = [
    renderTreeNode(state.tree.nodes.get("all:"), 0),
    ...rootChildIds.map((id) => renderTreeBranch(id, 0)),
  ].join("");

  elements.folderTree.innerHTML = html;
}

function renderTreeBranch(nodeId, depth) {
  const node = state.tree.nodes.get(nodeId);
  if (!node) return "";

  const childIds = [...node.children]
    .filter((id) => state.tree.nodes.get(id)?.count > 0)
    .sort((a, b) => {
      const left = state.tree.nodes.get(a).label.toLowerCase();
      const right = state.tree.nodes.get(b).label.toLowerCase();
      return left.localeCompare(right);
    });

  return `${renderTreeNode(node, depth)}${childIds.map((id) => renderTreeBranch(id, depth + 1)).join("")}`;
}

function renderTreeNode(node, depth) {
  const active = state.selectedFolderId === node.id ? " active" : "";
  const sourceClass = node.source === "all" ? "all" : node.source || "mixed";
  const indent = Math.min(depth * 14, 126);
  const label = node.label;
  const title = node.path || node.label;

  return `
    <button class="tree-row${active}" type="button" data-folder-id="${escapeHtml(node.id)}" title="${escapeHtml(title)}" style="--indent: ${indent}px">
      <span class="tree-label">
        <span class="tree-source-dot ${sourceClass}"></span>
        <span class="tree-name">${escapeHtml(label)}</span>
      </span>
      <span class="tree-count">${node.count}</span>
    </button>
  `;
}

function renderGalleryHeader(folder) {
  const folderLabel = folder?.id === "all:" ? "All STL files" : folder?.path || folder?.label || "All STL files";
  const scope = folder?.path || "Home";
  const sourceSuffix = state.source === "all" ? "all sources" : SOURCE_LABELS[state.source];
  const fileWord = state.filteredFiles.length === 1 ? "model" : "models";

  elements.folderTitle.textContent = folderLabel;
  elements.folderMeta.textContent = `${state.filteredFiles.length} ${fileWord} in ${scope}, including subfolders · ${sourceSuffix}`;
}

function renderThumbnails() {
  if (!state.filteredFiles.length) {
    elements.thumbnailGrid.innerHTML = '<div class="empty-gallery">No STL files match the selected folder and filters.</div>';
    return;
  }

  elements.thumbnailGrid.innerHTML = state.filteredFiles
    .map((file) => {
      const active = state.selected?.id === file.id ? " active" : "";
      return `
        <button class="thumbnail-card${active}" type="button" data-id="${escapeHtml(file.id)}">
          <span class="thumb-frame">
            <canvas class="thumb-canvas" width="240" height="180" data-id="${escapeHtml(file.id)}"></canvas>
            <span class="thumb-status">Waiting</span>
          </span>
          <span class="thumb-title">${escapeHtml(file.name)}</span>
          <span class="thumb-meta">${escapeHtml(fileDisplayPath(file))} · ${formatBytes(file.size)}</span>
          ${renderKindBadges(file)}
          <span class="source-badge ${file.source}">${SOURCE_LABELS[file.source]}</span>
        </button>
      `;
    })
    .join("");

  observeThumbnails();
}

function renderKindBadges(file) {
  const kinds = file.kinds || [file.kind || "stl"];
  return `
    <span class="kind-badges">
      ${kinds.map((kind) => `<span class="kind-badge ${escapeHtml(kind)}">${escapeHtml(kind.toUpperCase())}</span>`).join("")}
    </span>
  `;
}

function observeThumbnails() {
  if (thumbnailObserver) thumbnailObserver.disconnect();

  const canvases = [...elements.thumbnailGrid.querySelectorAll(".thumb-canvas")];
  if (!("IntersectionObserver" in window)) {
    canvases.slice(0, 60).forEach((canvas) => queueThumbnail(canvas));
    window.requestAnimationFrame(queueVisibleFastThumbnails);
    return;
  }

  thumbnailObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          thumbnailObserver.unobserve(entry.target);
          queueThumbnail(entry.target);
        }
      }
    },
    { root: elements.thumbnailGrid, rootMargin: "900px" }
  );

  canvases.forEach((canvas) => thumbnailObserver.observe(canvas));
  window.requestAnimationFrame(queueVisibleFastThumbnails);
}

function queueVisibleFastThumbnails() {
  const grid = elements.thumbnailGrid;
  const gridRect = grid.getBoundingClientRect();
  const preloadTop = gridRect.top - gridRect.height * 0.25;
  const preloadBottom = gridRect.bottom + Math.max(gridRect.height * FAST_PREFETCH_SCREENS, FAST_PREFETCH_MIN_PX);
  const canvases = [...grid.querySelectorAll(".thumb-canvas")];

  for (const canvas of canvases) {
    const card = canvas.closest(".thumbnail-card");
    if (!card) continue;

    const rect = card.getBoundingClientRect();
    const insidePrefetchWindow =
      rect.bottom > preloadTop &&
      rect.top < preloadBottom &&
      rect.right > gridRect.left &&
      rect.left < gridRect.right;

    if (insidePrefetchWindow) queueThumbnail(canvas);
  }

  scheduleDetailedThumbnailProcessing();
}

function queueThumbnail(canvas) {
  const fileId = canvas.dataset.id;
  if (!fileId) return;
  const file = state.files.find((item) => item.id === fileId);
  if (!file?.previewFileId) {
    if (file) renderSourceOnlyThumbnail(canvas, file);
    setThumbnailStatus(canvas, "");
    setThumbnailStage(canvas, "source-only");
    return;
  }

  const status = thumbnailStatus.get(fileId);
  const detailedMesh = meshCache.get(fileId);
  const fastMesh = fastMeshCache.get(fileId);
  if (detailedMesh && status === "detailed-ready") {
    renderDetailedThumbnail(canvas, detailedMesh);
    setThumbnailStatus(canvas, "");
    setThumbnailStage(canvas, "detailed");
    return;
  }

  if (fastMesh && status === "fast-ready") {
    renderFastThumbnail(canvas, fastMesh);
    setThumbnailStatus(canvas, "");
    setThumbnailStage(canvas, "fast");
    queueDetailedThumbnail(canvas);
    return;
  }

  if (pendingFastThumbnailIds.has(fileId) || status === "loading") return;

  renderQueuedThumbnail(canvas);
  setThumbnailStatus(canvas, "Loading");
  setThumbnailStage(canvas, "fast");
  pendingFastThumbnailIds.add(fileId);
  thumbnailQueue.push(canvas);
  processThumbnailQueue();
}

function processThumbnailQueue() {
  while (thumbnailActiveLoads < FAST_THUMBNAIL_CONCURRENCY && thumbnailQueue.length > 0) {
    const canvas = thumbnailQueue.shift();
    const fileId = canvas?.dataset.id;
    if (!canvas?.isConnected || !fileId) {
      if (fileId) pendingFastThumbnailIds.delete(fileId);
      continue;
    }

    thumbnailActiveLoads += 1;
    loadThumbnail(canvas)
      .catch(() => {})
      .finally(() => {
        thumbnailActiveLoads -= 1;
        processThumbnailQueue();
        scheduleDetailedThumbnailProcessing();
      });
  }
}

async function loadThumbnail(canvas) {
  const file = state.files.find((item) => item.id === canvas.dataset.id);
  if (!file) {
    if (canvas.dataset.id) pendingFastThumbnailIds.delete(canvas.dataset.id);
    return;
  }
  if (!file.previewFileId) {
    renderSourceOnlyThumbnail(canvas, file);
    setThumbnailStatus(canvas, "");
    setThumbnailStage(canvas, "source-only");
    pendingFastThumbnailIds.delete(file.id);
    return;
  }

  if (thumbnailStatus.get(file.id) === "detailed-ready" && meshCache.has(file.id)) {
    renderDetailedThumbnail(canvas, meshCache.get(file.id));
    setThumbnailStatus(canvas, "");
    setThumbnailStage(canvas, "detailed");
    pendingFastThumbnailIds.delete(file.id);
    return;
  }

  thumbnailStatus.set(file.id, "loading");
  setThumbnailStatus(canvas, "Loading");

  try {
    const mesh = await loadFastMesh(file);
    if (!canvas.isConnected || canvas.dataset.id !== file.id) {
      pendingFastThumbnailIds.delete(file.id);
      return;
    }
    renderFastThumbnailForFile(file.id, mesh);
    thumbnailStatus.set(file.id, "fast-ready");
    pendingFastThumbnailIds.delete(file.id);
    queueDetailedThumbnailsForFile(file.id);
  } catch (error) {
    thumbnailStatus.set(file.id, "error");
    pendingFastThumbnailIds.delete(file.id);
    setThumbnailStatus(canvas, "Preview failed");
  }
}

function queueDetailedThumbnail(canvas) {
  const fileId = canvas.dataset.id;
  if (!fileId || thumbnailStatus.get(fileId) === "detailed-ready") return;
  if (detailedThumbnailQueuedIds.has(fileId)) return;

  detailedThumbnailQueuedIds.add(fileId);
  detailedThumbnailQueue.push(canvas);
  scheduleDetailedThumbnailProcessing();
}

function queueDetailedThumbnailsForFile(fileId) {
  const canvases = [...elements.thumbnailGrid.querySelectorAll(`.thumb-canvas[data-id="${CSS.escape(fileId)}"]`)];
  for (const canvas of canvases) {
    setThumbnailStatus(canvas, "");
    setThumbnailStage(canvas, "fast");
    queueDetailedThumbnail(canvas);
  }
}

function renderFastThumbnailForFile(fileId, mesh) {
  const canvases = [...elements.thumbnailGrid.querySelectorAll(`.thumb-canvas[data-id="${CSS.escape(fileId)}"]`)];
  for (const canvas of canvases) {
    renderFastThumbnail(canvas, mesh);
    setThumbnailStage(canvas, "fast");
  }
}

function hasPendingVisibleFastThumbnails() {
  for (const fileId of [...pendingFastThumbnailIds]) {
    const canvas = elements.thumbnailGrid.querySelector(`.thumb-canvas[data-id="${CSS.escape(fileId)}"]`);
    if (canvas?.isConnected) return true;
    pendingFastThumbnailIds.delete(fileId);
  }

  return thumbnailActiveLoads > 0 || thumbnailQueue.some((canvas) => canvas?.isConnected);
}

function scheduleDetailedThumbnailProcessing() {
  if (detailedThumbnailTimer !== null) return;

  detailedThumbnailTimer = window.setTimeout(() => {
    detailedThumbnailTimer = null;
    window.requestAnimationFrame(processDetailedThumbnailQueue);
  }, hasPendingVisibleFastThumbnails() ? 180 : DETAILED_THUMBNAIL_DELAY_MS);
}

function processDetailedThumbnailQueue() {
  if (hasPendingVisibleFastThumbnails()) {
    scheduleDetailedThumbnailProcessing();
    return;
  }

  while (detailedThumbnailActiveLoads < DETAILED_THUMBNAIL_CONCURRENCY && detailedThumbnailQueue.length > 0) {
    const canvas = detailedThumbnailQueue.shift();
    const fileId = canvas?.dataset.id;
    if (!canvas?.isConnected || !fileId) {
      if (fileId) detailedThumbnailQueuedIds.delete(fileId);
      continue;
    }

    detailedThumbnailActiveLoads += 1;
    loadDetailedThumbnail(canvas)
      .catch(() => {})
      .finally(() => {
        detailedThumbnailActiveLoads -= 1;
        if (fileId) detailedThumbnailQueuedIds.delete(fileId);
        scheduleDetailedThumbnailProcessing();
      });
  }
}

async function loadDetailedThumbnail(canvas) {
  const file = state.files.find((item) => item.id === canvas.dataset.id);
  if (!file) return;
  if (!file.previewFileId) return;

  setThumbnailStatus(canvas, "Refining");
  setThumbnailStage(canvas, "fast");
  await waitForNextFrame();

  const mesh = await loadMesh(file);
  if (!canvas.isConnected || canvas.dataset.id !== file.id) return;

  renderDetailedThumbnail(canvas, mesh);
  thumbnailStatus.set(file.id, "detailed-ready");
  setThumbnailStatus(canvas, "");
  setThumbnailStage(canvas, "detailed");
}

function setThumbnailStatus(canvas, text) {
  const status = canvas.closest(".thumbnail-card")?.querySelector(".thumb-status");
  if (status) status.textContent = text;
}

function setThumbnailStage(canvas, stage) {
  const card = canvas.closest(".thumbnail-card");
  if (card) card.dataset.preview = stage;
}

function waitForNextFrame() {
  return new Promise((resolve) => window.requestAnimationFrame(resolve));
}

async function loadMesh(file) {
  if (meshCache.has(file.id)) return meshCache.get(file.id);
  if (meshPromises.has(file.id)) return meshPromises.get(file.id);

  const promise = (async () => {
    const buffer = await loadStlBuffer(file);
    const mesh = parseStl(buffer);
    meshCache.set(file.id, mesh);
    return mesh;
  })().finally(() => {
    meshPromises.delete(file.id);
  });

  meshPromises.set(file.id, promise);
  return promise;
}

async function loadFastMesh(file) {
  if (fastMeshCache.has(file.id)) return fastMeshCache.get(file.id);
  if (fastMeshPromises.has(file.id)) return fastMeshPromises.get(file.id);

  const promise = (async () => {
    const buffer = await loadStlBuffer(file);
    const mesh = parseStl(buffer, { maxTriangles: 360 });
    fastMeshCache.set(file.id, mesh);
    return mesh;
  })().finally(() => {
    fastMeshPromises.delete(file.id);
  });

  fastMeshPromises.set(file.id, promise);
  return promise;
}

async function loadStlBuffer(file) {
  if (stlBufferCache.has(file.id)) return stlBufferCache.get(file.id);
  if (stlBufferPromises.has(file.id)) return stlBufferPromises.get(file.id);

  const promise = (async () => {
    const stlId = file.previewFileId || file.id;
    const response = await fetch(`/api/stl?id=${encodeURIComponent(stlId)}`, { cache: "no-store" });
    if (!response.ok) throw new Error(`Failed to load STL: ${response.status}`);

    const buffer = await response.arrayBuffer();
    stlBufferCache.set(file.id, buffer);
    return buffer;
  })().finally(() => {
    stlBufferPromises.delete(file.id);
  });

  stlBufferPromises.set(file.id, promise);
  return promise;
}

async function selectFile(fileId, preferredFileId = null) {
  if (hasUnsavedScadChanges() && !confirmDiscardScadChanges()) return;

  const file = findModelById(fileId);
  if (!file) return;

  const activeFile = findModelFile(file, preferredFileId) || findModelFile(file, fileId) || defaultModelFile(file);
  if (!activeFile) return;

  state.selected = file;
  state.activeFileId = activeFile.id;
  state.mesh = null;
  renderThumbnails();
  openModelDialog();
  await showSelectedModelFile(file, activeFile);
}

async function switchSelectedModelFile(fileId) {
  if (!state.selected) return;
  if (hasUnsavedScadChanges() && !confirmDiscardScadChanges()) return;

  const activeFile = findModelFile(state.selected, fileId);
  if (!activeFile) return;
  state.activeFileId = activeFile.id;
  state.mesh = null;
  await showSelectedModelFile(state.selected, activeFile);
}

async function showSelectedModelFile(file, activeFile) {
  state.activeFileId = activeFile.id;
  state.mesh = null;

  if (activeFile.kind === "scad") {
    updateDetails(file, "SCAD source", activeFile);
    await showScadSource(file, activeFile);
    return;
  }

  updateDetails(file, "Loading STL...", activeFile);
  await showStlPreview(file, activeFile);
}

function updateDetails(file, meta, activeFile = activeModelFile()) {
  elements.viewerTitle.textContent = file.name;
  elements.viewerMeta.textContent = meta;
  elements.modelFileList.innerHTML = renderModelFileList(file, activeFile?.id);
  elements.copyPathButton.disabled = false;
  elements.generateStlButton.hidden = activeFile.kind !== "scad";
  elements.generateStlButton.disabled = activeFile.kind !== "scad";
  elements.saveScadButton.hidden = activeFile.kind !== "scad";
  elements.discardScadButton.hidden = activeFile.kind !== "scad";
  elements.resetViewButton.hidden = activeFile.kind !== "stl";
  elements.copyToGithubButton.disabled = false;
  elements.moveToTrashButton.disabled = false;
  updateScadEditorDirtyState();
}

function renderModelFileList(file, activeFileId = null) {
  return modelFiles(file)
    .map((item) => `
      <button class="model-file-row${item.id === activeFileId ? " active" : ""}" type="button" data-model-file-id="${escapeHtml(item.id)}" aria-pressed="${item.id === activeFileId ? "true" : "false"}">
        <span class="kind-badge ${escapeHtml(item.kind)}">${escapeHtml(item.kind.toUpperCase())}</span>
        <span class="model-file-path">${escapeHtml(item.path)}</span>
      </button>
    `)
    .join("");
}

async function fetchScadSource(file) {
  const response = await fetch(`/api/scad-source?id=${encodeURIComponent(file.id)}`, { cache: "no-store" });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `Failed to load SCAD source: ${response.status}`);
  return payload;
}

async function saveScadSource() {
  const activeFile = activeModelFile();
  if (!activeFile || activeFile.kind !== "scad" || state.scadEditor.truncated) return;

  const text = elements.sourceEditor.value;
  elements.saveScadButton.disabled = true;
  elements.viewerMeta.textContent = "Saving SCAD source...";

  const response = await fetch("/api/save-scad-source", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Gallery-Token": document.querySelector('meta[name="gallery-request-token"]').content },
    body: JSON.stringify({ id: activeFile.id, text }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `Failed to save SCAD source: ${response.status}`);

  resetScadEditor(activeFile.id, payload.source.text, payload.source.truncated);
  await refreshSelectedModelAfterScadSave(activeFile.id, "Saved SCAD source");
}

function discardScadChanges() {
  if (!activeModelFile() || !hasUnsavedScadChanges()) return;
  elements.sourceEditor.value = state.scadEditor.originalText;
  updateScadEditorDirtyState();
  elements.viewerMeta.textContent = "Discarded unsaved SCAD changes";
}

async function refreshSelectedModelAfterScadSave(activeFileId, meta) {
  const selectedId = state.selected?.id;
  await loadFiles();

  const updatedModel = findModelById(activeFileId) || findModelById(selectedId);
  if (!updatedModel) return;

  state.selected = updatedModel;
  const activeFile = findModelFile(updatedModel, activeFileId) || defaultModelFile(updatedModel);
  if (!activeFile) return;

  state.activeFileId = activeFile.id;
  renderThumbnails();
  updateDetails(updatedModel, meta, activeFile);
}

async function showScadSource(file, activeFile) {
  elements.modelSurface.dataset.mode = "source";
  elements.viewerCanvas.hidden = true;
  elements.sourceEditor.hidden = false;
  elements.sourceEditor.value = "";
  elements.sourceEditor.placeholder = "Loading SCAD source...";
  elements.sourceEditor.readOnly = true;
  renderer.setMesh(null);

  const result = await fetchScadSource(activeFile);
  if (state.selected?.id !== file.id || state.activeFileId !== activeFile.id) return;

  const text = result.source.text || "(empty SCAD file)";
  resetScadEditor(activeFile.id, text, result.source.truncated);
  elements.sourceEditor.placeholder = "";
  if (result.source.truncated) {
    elements.viewerMeta.textContent = "SCAD source is too large to edit safely";
  }
}

async function showStlPreview(file, activeFile) {
  elements.modelSurface.dataset.mode = "stl";
  elements.viewerCanvas.hidden = false;
  elements.sourceEditor.hidden = true;
  resetScadEditor();
  renderer.setMesh(null);
  resetView();
  drawViewer();

  const mesh = await loadMesh(activeFile);
  if (state.selected?.id !== file.id || state.activeFileId !== activeFile.id) return;

  state.mesh = mesh;
  resetView();
  updateDetails(file, `${mesh.triangleCount.toLocaleString()} triangles · ${formatBytes(activeFile.size)}`, activeFile);
  renderer.setMesh(mesh);
  drawViewer();
}

function resetView() {
  state.yaw = -0.55;
  state.pitch = 0.55;
  state.distance = 3.2;
}

function openModelDialog() {
  elements.modelDialog.hidden = false;
  document.body.classList.add("modal-open");
  elements.closeModelButton.focus({ preventScroll: true });
  window.requestAnimationFrame(drawViewer);
}

function closeModelDialog() {
  if (hasUnsavedScadChanges() && !confirmDiscardScadChanges()) return;
  elements.modelDialog.hidden = true;
  document.body.classList.remove("modal-open");
}

function drawViewer() {
  if (!elements.modelDialog.hidden && !elements.viewerCanvas.hidden) renderer.draw();
}

function parseStl(buffer, options = {}) {
  const view = new DataView(buffer);
  if (buffer.byteLength >= 84) {
    const triangleCount = view.getUint32(80, true);
    if (84 + triangleCount * 50 === buffer.byteLength) {
      return parseBinaryStl(view, triangleCount, options);
    }
  }

  const text = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  return parseAsciiStl(text, options);
}

function parseBinaryStl(view, triangleCount, options = {}) {
  const step = Math.max(1, Math.ceil(triangleCount / (options.maxTriangles || triangleCount)));
  const sampledTriangleCount = Math.ceil(triangleCount / step);
  const vertices = new Float32Array(sampledTriangleCount * 9);
  const normals = new Float32Array(sampledTriangleCount * 9);
  let cursor = 0;

  for (let i = 0; i < triangleCount; i += step) {
    let offset = 84 + i * 50;
    const nx = view.getFloat32(offset, true);
    const ny = view.getFloat32(offset + 4, true);
    const nz = view.getFloat32(offset + 8, true);
    offset += 12;

    for (let vertex = 0; vertex < 3; vertex += 1) {
      vertices[cursor] = view.getFloat32(offset, true);
      vertices[cursor + 1] = view.getFloat32(offset + 4, true);
      vertices[cursor + 2] = view.getFloat32(offset + 8, true);
      normals[cursor] = nx;
      normals[cursor + 1] = ny;
      normals[cursor + 2] = nz;
      offset += 12;
      cursor += 3;
    }

    offset += 2;
  }

  return normalizeMesh(vertices.subarray(0, cursor), normals.subarray(0, cursor));
}

function parseAsciiStl(text, options = {}) {
  const matches = [...text.matchAll(/vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g)];
  const triangleCount = Math.floor(matches.length / 3);
  const step = Math.max(1, Math.ceil(triangleCount / (options.maxTriangles || triangleCount)));
  const sampledTriangleCount = Math.ceil(triangleCount / step);
  const vertices = new Float32Array(sampledTriangleCount * 9);
  const normals = new Float32Array(sampledTriangleCount * 9);
  let cursor = 0;

  for (let tri = 0; tri < triangleCount; tri += step) {
    for (let vertex = 0; vertex < 3; vertex += 1) {
      const match = matches[tri * 3 + vertex];
      vertices[cursor] = Number(match[1]);
      vertices[cursor + 1] = Number(match[2]);
      vertices[cursor + 2] = Number(match[3]);
      cursor += 3;
    }
  }

  const normalizedVertices = vertices.subarray(0, cursor);
  const normalizedNormals = normals.subarray(0, cursor);

  for (let tri = 0; tri < cursor / 9; tri += 1) {
    const base = tri * 9;
    const normal = computeNormal(normalizedVertices, base);
    for (let vertex = 0; vertex < 3; vertex += 1) {
      normalizedNormals[base + vertex * 3] = normal[0];
      normalizedNormals[base + vertex * 3 + 1] = normal[1];
      normalizedNormals[base + vertex * 3 + 2] = normal[2];
    }
  }

  return normalizeMesh(normalizedVertices, normalizedNormals);
}

function computeNormal(vertices, base) {
  const ax = vertices[base];
  const ay = vertices[base + 1];
  const az = vertices[base + 2];
  const bx = vertices[base + 3];
  const by = vertices[base + 4];
  const bz = vertices[base + 5];
  const cx = vertices[base + 6];
  const cy = vertices[base + 7];
  const cz = vertices[base + 8];

  const ux = bx - ax;
  const uy = by - ay;
  const uz = bz - az;
  const vx = cx - ax;
  const vy = cy - ay;
  const vz = cz - az;

  return normalizeVector([
    uy * vz - uz * vy,
    uz * vx - ux * vz,
    ux * vy - uy * vx,
  ]);
}

function normalizeMesh(vertices, normals) {
  if (!vertices.length) throw new Error("STL has no triangles");

  const bounds = {
    min: [Infinity, Infinity, Infinity],
    max: [-Infinity, -Infinity, -Infinity],
  };

  for (let i = 0; i < vertices.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = vertices[i + axis];
      bounds.min[axis] = Math.min(bounds.min[axis], value);
      bounds.max[axis] = Math.max(bounds.max[axis], value);
    }
  }

  const center = [
    (bounds.min[0] + bounds.max[0]) / 2,
    (bounds.min[1] + bounds.max[1]) / 2,
    (bounds.min[2] + bounds.max[2]) / 2,
  ];
  const size = [
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2],
  ];
  const radius = Math.max(size[0], size[1], size[2]) || 1;

  const normalized = new Float32Array(vertices.length);
  for (let i = 0; i < vertices.length; i += 3) {
    normalized[i] = (vertices[i] - center[0]) / radius;
    normalized[i + 1] = (vertices[i + 1] - center[1]) / radius;
    normalized[i + 2] = (vertices[i + 2] - center[2]) / radius;
  }

  return {
    vertices: normalized,
    normals,
    triangleCount: vertices.length / 9,
    bounds,
    size,
  };
}

function renderFastThumbnail(canvas, mesh) {
  renderFlatThumbnail(canvas, mesh, { maxTriangles: 520 });
}

function renderQueuedThumbnail(canvas) {
  const ctx = canvas.getContext("2d");
  const width = canvas.width;
  const height = canvas.height;
  const base = PREVIEW_MATERIAL.base.map((channel) => Math.round(channel * 255));
  const rim = PREVIEW_MATERIAL.rim.map((channel) => Math.round(channel * 255));
  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) * 0.26;

  ctx.clearRect(0, 0, width, height);

  const gradient = ctx.createRadialGradient(cx, cy * 0.86, 8, cx, cy, width * 0.68);
  gradient.addColorStop(0, `rgba(${base[0]}, ${base[1]}, ${base[2]}, 0.20)`);
  gradient.addColorStop(1, "#e6edf1");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(-0.5);
  ctx.lineWidth = 2;
  ctx.strokeStyle = `rgba(${base[0]}, ${base[1]}, ${base[2]}, 0.72)`;
  ctx.fillStyle = `rgba(${base[0]}, ${base[1]}, ${base[2]}, 0.12)`;
  ctx.beginPath();
  for (let index = 0; index < 6; index += 1) {
    const angle = Math.PI / 6 + index * (Math.PI / 3);
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.strokeStyle = `rgba(${rim[0]}, ${rim[1]}, ${rim[2]}, 0.62)`;
  ctx.beginPath();
  ctx.moveTo(-radius * 0.72, -radius * 0.2);
  ctx.lineTo(radius * 0.72, radius * 0.2);
  ctx.moveTo(-radius * 0.15, -radius * 0.82);
  ctx.lineTo(radius * 0.15, radius * 0.82);
  ctx.stroke();
  ctx.restore();
}

function renderSourceOnlyThumbnail(canvas, file) {
  const ctx = canvas.getContext("2d");
  const width = canvas.width;
  const height = canvas.height;
  const base = PREVIEW_MATERIAL.base.map((channel) => Math.round(channel * 255));
  const rim = PREVIEW_MATERIAL.rim.map((channel) => Math.round(channel * 255));

  ctx.clearRect(0, 0, width, height);
  const gradient = ctx.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, "#fbfcfb");
  gradient.addColorStop(1, "#dce6e0");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  ctx.strokeStyle = `rgba(${base[0]}, ${base[1]}, ${base[2]}, 0.55)`;
  ctx.lineWidth = 3;
  ctx.strokeRect(width * 0.28, height * 0.2, width * 0.44, height * 0.54);
  ctx.fillStyle = `rgba(${rim[0]}, ${rim[1]}, ${rim[2]}, 0.16)`;
  ctx.fillRect(width * 0.33, height * 0.29, width * 0.34, height * 0.06);
  ctx.fillRect(width * 0.33, height * 0.41, width * 0.28, height * 0.06);
  ctx.fillRect(width * 0.33, height * 0.53, width * 0.31, height * 0.06);

  ctx.fillStyle = "#30423a";
  ctx.font = "700 18px Inter, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText((file.kinds || ["scad"]).map((kind) => kind.toUpperCase()).join(" + "), width / 2, height * 0.84);
}

function renderDetailedThumbnail(canvas, mesh) {
  if (!thumbnailRenderer && !thumbnailRendererUnavailable) {
    try {
      thumbnailRenderer = makeThumbnailRenderer();
    } catch (error) {
      thumbnailRendererUnavailable = true;
    }
  }

  if (thumbnailRenderer) {
    thumbnailRenderer.render(mesh, canvas);
    return;
  }

  renderFlatThumbnail(canvas, mesh, { maxTriangles: 2200 });
}

function makeThumbnailRenderer() {
  const canvas = document.createElement("canvas");
  const localRenderer = makeRenderer(canvas, { preserveDrawingBuffer: true });

  return {
    render(mesh, targetCanvas) {
      const rect = targetCanvas.getBoundingClientRect();
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      const width = Math.max(1, Math.floor((rect.width || targetCanvas.width) * scale));
      const height = Math.max(1, Math.floor((rect.height || targetCanvas.height) * scale));
      const ctx = targetCanvas.getContext("2d");

      targetCanvas.width = width;
      targetCanvas.height = height;
      localRenderer.setMesh(mesh);
      localRenderer.draw({
        width,
        height,
        view: {
          yaw: -0.72,
          pitch: 0.62,
          distance: 2.25,
        },
      });

      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(canvas, 0, 0, width, height);
    },
  };
}

function renderFlatThumbnail(canvas, mesh, options = {}) {
  const ctx = canvas.getContext("2d");
  const width = canvas.width;
  const height = canvas.height;
  ctx.clearRect(0, 0, width, height);

  const gradient = ctx.createRadialGradient(width * 0.5, height * 0.4, 8, width * 0.5, height * 0.5, width * 0.72);
  gradient.addColorStop(0, "#fbfcfb");
  gradient.addColorStop(1, "#d8e0dd");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);

  const triangles = [];
  const maxTriangles = options.maxTriangles || 2200;
  const step = Math.max(1, Math.ceil(mesh.triangleCount / maxTriangles));
  const yaw = -0.75;
  const pitch = 0.72;
  const light = normalizeVector([0.35, 0.45, 0.9]);
  const materialBase = PREVIEW_MATERIAL.base.map((channel) => Math.round(channel * 255));
  const materialRim = PREVIEW_MATERIAL.rim.map((channel) => Math.round(channel * 255));

  for (let tri = 0; tri < mesh.triangleCount; tri += step) {
    const base = tri * 9;
    const points = [
      projectPoint(mesh.vertices, base, yaw, pitch, width, height),
      projectPoint(mesh.vertices, base + 3, yaw, pitch, width, height),
      projectPoint(mesh.vertices, base + 6, yaw, pitch, width, height),
    ];
    const normal = rotatePoint(mesh.normals[base], mesh.normals[base + 1], mesh.normals[base + 2], yaw, pitch);
    const shade = Math.max(0.2, Math.min(1, 0.36 + dot(normal, light) * 0.64));
    const depth = (points[0][2] + points[1][2] + points[2][2]) / 3;
    triangles.push({ points, shade, depth });
  }

  triangles.sort((a, b) => a.depth - b.depth);

  for (const triangle of triangles) {
    const glow = Math.max(0, 1 - triangle.shade) * 0.24;
    const brightness = 0.34 + triangle.shade * 0.76;
    const color = materialBase.map((channel, index) => {
      const value = channel * brightness + materialRim[index] * glow;
      return Math.max(0, Math.min(255, Math.round(value)));
    });
    ctx.beginPath();
    ctx.moveTo(triangle.points[0][0], triangle.points[0][1]);
    ctx.lineTo(triangle.points[1][0], triangle.points[1][1]);
    ctx.lineTo(triangle.points[2][0], triangle.points[2][1]);
    ctx.closePath();
    ctx.fillStyle = `rgb(${color[0]}, ${color[1]}, ${color[2]})`;
    ctx.fill();
  }
}

function projectPoint(vertices, offset, yaw, pitch, width, height) {
  const rotated = rotatePoint(vertices[offset], vertices[offset + 1], vertices[offset + 2], yaw, pitch);
  const scale = Math.min(width, height) * 0.72;
  return [
    width / 2 + rotated[0] * scale,
    height / 2 - rotated[2] * scale,
    rotated[1],
  ];
}

function rotatePoint(x, y, z, yaw, pitch) {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const x1 = x * cy - y * sy;
  const y1 = x * sy + y * cy;
  const z1 = z;

  return [
    x1,
    y1 * cp - z1 * sp,
    y1 * sp + z1 * cp,
  ];
}

function dot(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function normalizeVector(value) {
  const length = Math.hypot(value[0], value[1], value[2]) || 1;
  return [value[0] / length, value[1] / length, value[2] / length];
}

function normalizeRotation(angle) {
  return ((angle + Math.PI) % FULL_ROTATION + FULL_ROTATION) % FULL_ROTATION - Math.PI;
}

function makeRenderer(canvas, options = {}) {
  const gl = canvas.getContext("webgl", {
    antialias: true,
    preserveDrawingBuffer: Boolean(options.preserveDrawingBuffer),
  });
  if (!gl) throw new Error("WebGL is not available");

  const program = createProgram(gl);
  const positionBuffer = gl.createBuffer();
  const normalBuffer = gl.createBuffer();
  let mesh = null;

  const locations = {
    position: gl.getAttribLocation(program, "aPosition"),
    normal: gl.getAttribLocation(program, "aNormal"),
    matrix: gl.getUniformLocation(program, "uMatrix"),
    normalMatrix: gl.getUniformLocation(program, "uNormalMatrix"),
    lightDirection: gl.getUniformLocation(program, "uLightDirection"),
    baseColor: gl.getUniformLocation(program, "uBaseColor"),
    rimColor: gl.getUniformLocation(program, "uRimColor"),
    shadowColor: gl.getUniformLocation(program, "uShadowColor"),
  };

  function setMesh(nextMesh) {
    mesh = nextMesh;
    if (!mesh) return;

    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ARRAY_BUFFER, normalBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.normals, gl.STATIC_DRAW);
  }

  function resize(width, height) {
    if (width && height) {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, canvas.width, canvas.height);
      return;
    }

    const scale = window.devicePixelRatio || 1;
    const clientWidth = Math.max(1, Math.floor(canvas.clientWidth * scale));
    const clientHeight = Math.max(1, Math.floor(canvas.clientHeight * scale));
    if (canvas.width !== clientWidth || canvas.height !== clientHeight) {
      canvas.width = clientWidth;
      canvas.height = clientHeight;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
  }

  function draw(drawOptions = {}) {
    const viewState = drawOptions.view || state;
    resize(drawOptions.width, drawOptions.height);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    if (!mesh) return;

    gl.useProgram(program);

    const aspect = canvas.width / canvas.height;
    const projection = perspective(Math.PI / 4, aspect, 0.01, 100);
    const view = multiplyMatrices(
      translation(0, 0, -viewState.distance),
      multiplyMatrices(rotationX(viewState.pitch), rotationZ(viewState.yaw))
    );
    const matrix = multiplyMatrices(projection, view);
    const normalMatrix = multiplyMatrices(rotationX(viewState.pitch), rotationZ(viewState.yaw));

    gl.uniformMatrix4fv(locations.matrix, false, matrix);
    gl.uniformMatrix4fv(locations.normalMatrix, false, normalMatrix);
    gl.uniform3fv(locations.lightDirection, normalizeVector([0.55, 0.45, 0.8]));
    gl.uniform3fv(locations.baseColor, PREVIEW_MATERIAL.base);
    gl.uniform3fv(locations.rimColor, PREVIEW_MATERIAL.rim);
    gl.uniform3fv(locations.shadowColor, PREVIEW_MATERIAL.shadow);

    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.enableVertexAttribArray(locations.position);
    gl.vertexAttribPointer(locations.position, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, normalBuffer);
    gl.enableVertexAttribArray(locations.normal);
    gl.vertexAttribPointer(locations.normal, 3, gl.FLOAT, false, 0, 0);

    gl.drawArrays(gl.TRIANGLES, 0, mesh.vertices.length / 3);
  }

  return { setMesh, draw };
}

function createProgram(gl) {
  const vertexShader = compileShader(
    gl,
    gl.VERTEX_SHADER,
    `
      attribute vec3 aPosition;
      attribute vec3 aNormal;
      uniform mat4 uMatrix;
      uniform mat4 uNormalMatrix;
      varying vec3 vNormal;

      void main() {
        vNormal = mat3(uNormalMatrix) * aNormal;
        gl_Position = uMatrix * vec4(aPosition, 1.0);
      }
    `
  );
  const fragmentShader = compileShader(
    gl,
    gl.FRAGMENT_SHADER,
    `
      precision mediump float;
      varying vec3 vNormal;
      uniform vec3 uLightDirection;
      uniform vec3 uBaseColor;
      uniform vec3 uRimColor;
      uniform vec3 uShadowColor;

      void main() {
        vec3 normal = normalize(vNormal);
        float diffuse = max(dot(normal, normalize(uLightDirection)), 0.0);
        float rim = pow(1.0 - max(dot(normal, normalize(vec3(0.0, 0.0, 1.0))), 0.0), 2.0);
        vec3 color = mix(uShadowColor, uBaseColor, 0.34 + diffuse * 0.66) + uRimColor * rim * 0.34;
        gl_FragColor = vec4(color, 1.0);
      }
    `
  );

  const program = gl.createProgram();
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program));
  }

  return program;
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader));
  }

  return shader;
}

function perspective(fov, aspect, near, far) {
  const f = 1 / Math.tan(fov / 2);
  const rangeInv = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (near + far) * rangeInv, -1,
    0, 0, near * far * rangeInv * 2, 0,
  ]);
}

function translation(x, y, z) {
  return new Float32Array([
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    x, y, z, 1,
  ]);
}

function rotationX(angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return new Float32Array([
    1, 0, 0, 0,
    0, c, s, 0,
    0, -s, c, 0,
    0, 0, 0, 1,
  ]);
}

function rotationZ(angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return new Float32Array([
    c, s, 0, 0,
    -s, c, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ]);
}

function multiplyMatrices(a, b) {
  const result = new Float32Array(16);
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      result[col * 4 + row] =
        a[0 * 4 + row] * b[col * 4 + 0] +
        a[1 * 4 + row] * b[col * 4 + 1] +
        a[2 * 4 + row] * b[col * 4 + 2] +
        a[3 * 4 + row] * b[col * 4 + 3];
    }
  }
  return result;
}

function bindEvents() {
  elements.searchInput.addEventListener("input", () => {
    state.query = elements.searchInput.value;
    applyFilters();
  });

  document.querySelectorAll(".filter-button").forEach((button) => {
    button.addEventListener("click", () => {
      state.source = button.dataset.source;
      const preferredFolderId = state.source === "all" ? "all:" : SOURCE_TREE_IDS[state.source];
      state.selectedFolderId = folderExists(preferredFolderId) ? preferredFolderId : "all:";
      document.querySelectorAll(".filter-button").forEach((item) => item.classList.remove("active"));
      button.classList.add("active");
      applyFilters();
    });
  });

  elements.sourceStats.addEventListener("click", (event) => {
    const button = event.target.closest(".stat-pill");
    if (!button) return;
    const filterButton = document.querySelector(`.filter-button[data-source="${button.dataset.source}"]`);
    if (filterButton) filterButton.click();
  });

  elements.folderTree.addEventListener("click", (event) => {
    const row = event.target.closest(".tree-row");
    if (!row) return;
    state.selectedFolderId = row.dataset.folderId;
    const folder = getSelectedFolder();
    state.source = SOURCE_ORDER.includes(folder.source) ? folder.source : "all";
    document.querySelectorAll(".filter-button").forEach((button) => {
      button.classList.toggle("active", button.dataset.source === state.source);
    });
    applyFilters();
  });

  elements.thumbnailGrid.addEventListener("click", (event) => {
    const card = event.target.closest(".thumbnail-card");
    if (card) selectFile(card.dataset.id).catch(showError);
  });

  elements.modelFileList.addEventListener("click", (event) => {
    const row = event.target.closest("[data-model-file-id]");
    if (row) switchSelectedModelFile(row.dataset.modelFileId).catch(showError);
  });

  let thumbnailScrollFrame = null;
  elements.thumbnailGrid.addEventListener("scroll", () => {
    if (thumbnailScrollFrame !== null) return;

    thumbnailScrollFrame = window.requestAnimationFrame(() => {
      thumbnailScrollFrame = null;
      queueVisibleFastThumbnails();
    });
  });

  elements.refreshButton.addEventListener("click", () => {
    loadFiles().catch(showError);
  });

  elements.resetViewButton.addEventListener("click", () => {
    resetView();
    drawViewer();
  });

  elements.generateStlButton.addEventListener("click", () => {
    generateSelectedStl().catch(showError);
  });

  elements.sourceEditor.addEventListener("input", () => {
    updateScadEditorDirtyState();
  });

  elements.saveScadButton.addEventListener("click", () => {
    saveScadSource().catch(showError);
  });

  elements.discardScadButton.addEventListener("click", () => {
    discardScadChanges();
  });

  elements.cancelGenerationButton.addEventListener("click", () => {
    cancelCurrentGeneration().catch(showError);
  });

  elements.dismissGenerationButton.addEventListener("click", () => {
    hideGenerationDialog();
  });

  elements.copyToGithubButton.addEventListener("click", () => {
    copySelectedToGithub().catch(showError);
  });

  elements.moveToTrashButton.addEventListener("click", () => {
    moveSelectedToTrash().catch(showError);
  });

  elements.closeModelButton.addEventListener("click", () => {
    closeModelDialog();
  });

  elements.modelDialog.addEventListener("click", (event) => {
    if (event.target.closest("[data-close-model]")) closeModelDialog();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !elements.modelDialog.hidden) closeModelDialog();
  });

  elements.copyPathButton.addEventListener("click", async () => {
    if (!state.selected) return;
    await navigator.clipboard.writeText(modelFilePaths(state.selected).join("\n"));
    elements.copyPathButton.textContent = "Copied";
    window.setTimeout(() => {
      elements.copyPathButton.textContent = "Copy Path";
    }, 1200);
  });

  bindCanvasControls();
}

async function postModelAction(path, file) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Gallery-Token": document.querySelector('meta[name="gallery-request-token"]').content },
    body: JSON.stringify({ id: file.id }),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `Request failed: ${response.status}`);
  return payload;
}

function openGenerationDialog(activeFile) {
  elements.generationDialog.hidden = false;
  elements.generationTitle.textContent = "Generating STL";
  elements.generationMessage.textContent = "OpenSCAD is generating the STL file.";
  elements.generationPath.textContent = activeFile.path;
  elements.cancelGenerationButton.hidden = false;
  elements.cancelGenerationButton.disabled = true;
  elements.dismissGenerationButton.hidden = true;
  elements.dismissGenerationButton.disabled = true;
  elements.generationElapsed.textContent = "0s";
  startGenerationTimer();
}

function startGenerationTimer(startedAt = Date.now()) {
  stopGenerationTimer();
  state.generationStartedAt = startedAt;
  state.generationElapsedTimer = window.setInterval(() => {
    const seconds = (Date.now() - state.generationStartedAt) / 1000;
    elements.generationElapsed.textContent = formatElapsed(seconds);
  }, GENERATION_ELAPSED_INTERVAL_MS);
}

function stopGenerationTimer() {
  if (state.generationElapsedTimer !== null) {
    window.clearInterval(state.generationElapsedTimer);
    state.generationElapsedTimer = null;
  }
}

function updateGenerationStatus(job) {
  if (!job) return;
  elements.generationElapsed.textContent = formatElapsed(job.elapsedSeconds || 0);
  elements.generationPath.textContent = job.destinationPath || job.sourcePath || elements.generationPath.textContent;

  if (job.status === "running") {
    elements.generationTitle.textContent = "Generating STL";
    elements.generationMessage.textContent = "OpenSCAD is still working.";
    elements.cancelGenerationButton.hidden = false;
    elements.cancelGenerationButton.disabled = false;
    elements.dismissGenerationButton.hidden = true;
    return;
  }

  if (job.status === "cancelling") {
    elements.generationTitle.textContent = "Cancelling";
    elements.generationMessage.textContent = "Stopping OpenSCAD...";
    elements.cancelGenerationButton.hidden = false;
    elements.cancelGenerationButton.disabled = true;
    elements.dismissGenerationButton.hidden = true;
  }
}

function showGenerationFailed(job) {
  stopGenerationTimer();
  updateGenerationStatus(job);
  elements.generationTitle.textContent = "Generation failed";
  elements.generationMessage.textContent = job?.error || "OpenSCAD could not generate this STL file.";
  elements.cancelGenerationButton.hidden = true;
  elements.dismissGenerationButton.hidden = false;
  elements.dismissGenerationButton.disabled = false;
}

function showGenerationCancelled(job) {
  stopGenerationTimer();
  updateGenerationStatus(job);
  elements.generationTitle.textContent = "Generation cancelled";
  elements.generationMessage.textContent = "OpenSCAD was stopped before the STL file was generated.";
  elements.cancelGenerationButton.hidden = true;
  elements.dismissGenerationButton.hidden = false;
  elements.dismissGenerationButton.disabled = false;
}

function hideGenerationDialog() {
  elements.generationDialog.hidden = true;
  state.generationJobId = null;
  stopGenerationTimer();
}

function playAlarmTone(audioContext, frequency, startTime, duration) {
  const oscillator = audioContext.createOscillator();
  const gain = audioContext.createGain();

  oscillator.type = "square";
  oscillator.frequency.setValueAtTime(frequency, startTime);
  gain.gain.setValueAtTime(0.001, startTime);
  gain.gain.exponentialRampToValueAtTime(0.34, startTime + 0.018);
  gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

  oscillator.connect(gain);
  gain.connect(audioContext.destination);
  oscillator.start(startTime);
  oscillator.stop(startTime + duration);
}

function playGenerationSuccessSound() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return;

  try {
    const audioContext = new AudioContextClass();
    const now = audioContext.currentTime;

    playAlarmTone(audioContext, 988, now, 0.16);
    playAlarmTone(audioContext, 1568, now + 0.2, 0.2);
    window.setTimeout(() => audioContext.close().catch(() => {}), 700);
  } catch (error) {
    console.warn("Generation success sound failed", error);
  }
}

function delay(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

async function fetchGenerationStatus(jobId) {
  const response = await fetch(`/api/generation-status?id=${encodeURIComponent(jobId)}`, { cache: "no-store" });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error || `Failed to load generation status: ${response.status}`);
  return payload.job;
}

async function pollGenerationJob(jobId) {
  let job = await fetchGenerationStatus(jobId);
  while (!GENERATION_TERMINAL_STATUSES.has(job.status)) {
    updateGenerationStatus(job);
    await delay(GENERATION_POLL_INTERVAL_MS);
    if (state.generationJobId !== jobId) return null;
    job = await fetchGenerationStatus(jobId);
  }
  return job;
}

async function cancelCurrentGeneration() {
  if (!state.generationJobId) return;
  elements.cancelGenerationButton.disabled = true;
  elements.generationMessage.textContent = "Stopping OpenSCAD...";
  const result = await postModelAction("/api/cancel-generation", { id: state.generationJobId });
  updateGenerationStatus(result.job);
}

async function generateSelectedStl() {
  const activeFile = activeModelFile();
  if (!state.selected || !activeFile || activeFile.kind !== "scad") return;
  if (hasUnsavedScadChanges()) {
    window.alert("Save or discard SCAD changes before generating STL.");
    elements.generateStlButton.disabled = true;
    return;
  }

  elements.generateStlButton.disabled = true;
  elements.viewerMeta.textContent = "Generating STL from SCAD...";

  try {
    openGenerationDialog(activeFile);
    const started = await postModelAction("/api/generate-stl/start", activeFile);
    state.generationJobId = started.job.id;
    elements.cancelGenerationButton.disabled = false;
    updateGenerationStatus(started.job);

    const completedJob = await pollGenerationJob(started.job.id);
    if (!completedJob) return;

    if (completedJob.status === "complete") {
      const result = { generated: completedJob.generated };
      hideGenerationDialog();
      playGenerationSuccessSound();
      await switchToGeneratedStlPreview(result);
      elements.generateStlButton.textContent = "Generated";
      window.setTimeout(() => {
        elements.generateStlButton.textContent = "Generate STL";
        elements.generateStlButton.disabled = !activeModelFile() || activeModelFile().kind !== "scad";
      }, 1200);
    } else if (completedJob.status === "cancelled") {
      showGenerationCancelled(completedJob);
      elements.viewerMeta.textContent = "STL generation cancelled";
      elements.generateStlButton.textContent = "Generate STL";
      elements.generateStlButton.disabled = !activeModelFile() || activeModelFile().kind !== "scad";
    } else {
      showGenerationFailed(completedJob);
      elements.viewerMeta.textContent = "STL generation failed";
      elements.generateStlButton.textContent = "Generate STL";
      elements.generateStlButton.disabled = !activeModelFile() || activeModelFile().kind !== "scad";
    }
  } catch (error) {
    showGenerationFailed({ error: error.message, elapsedSeconds: 0 });
    elements.generateStlButton.textContent = "Generate STL";
    elements.generateStlButton.disabled = !activeModelFile() || activeModelFile().kind !== "scad";
    updateScadEditorDirtyState();
    throw error;
  }
}

async function switchToGeneratedStlPreview(result) {
  const generatedFileId = result.generated.fileId;
  const selectedId = result.generated.groupId || generatedFileId || state.selected?.id;
  await loadFiles();

  const updatedModel = findModelById(generatedFileId) || findModelById(selectedId);
  if (!updatedModel) return;

  state.selected = updatedModel;
  const activeFile = findModelFile(updatedModel, generatedFileId)
    || findModelFile(updatedModel, updatedModel.previewFileId)
    || defaultModelFile(updatedModel);
  if (!activeFile) return;

  state.activeFileId = activeFile.id;
  renderThumbnails();
  openModelDialog();
  await showSelectedModelFile(updatedModel, activeFile);
}

async function copySelectedToGithub() {
  if (!state.selected) return;
  elements.copyToGithubButton.disabled = true;
  elements.viewerMeta.textContent = "Copying to GitHub Misc...";

  const result = await postModelAction("/api/copy-to-github", state.selected);
  elements.viewerMeta.textContent = `Copied ${result.copied.length} file${result.copied.length === 1 ? "" : "s"} to ${result.targetDir}`;
  elements.copyToGithubButton.textContent = "Copied";
  window.setTimeout(() => {
    elements.copyToGithubButton.textContent = "Copy to GitHub";
    elements.copyToGithubButton.disabled = false;
  }, 1200);
  await loadFiles();
}

async function moveSelectedToTrash() {
  if (!state.selected) return;
  const paths = modelFilePaths(state.selected);
  const confirmed = window.confirm(`Move these original files to macOS Trash?\n\n${paths.join("\n")}`);
  if (!confirmed) return;

  elements.moveToTrashButton.disabled = true;
  elements.viewerMeta.textContent = "Moving files to macOS Trash...";

  const result = await postModelAction("/api/move-to-trash", state.selected);
  closeModelDialog();
  elements.moveToTrashButton.disabled = false;
  elements.viewerMeta.textContent = `Moved ${result.moved.length} file${result.moved.length === 1 ? "" : "s"} to Trash`;
  await loadFiles();
}

function bindCanvasControls() {
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  elements.viewerCanvas.addEventListener("pointerdown", (event) => {
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
    elements.viewerCanvas.setPointerCapture(event.pointerId);
  });

  elements.viewerCanvas.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    lastX = event.clientX;
    lastY = event.clientY;
    state.yaw = normalizeRotation(state.yaw + dx * VIEW_ROTATION_SPEED);
    state.pitch = normalizeRotation(state.pitch + dy * VIEW_ROTATION_SPEED);
    drawViewer();
  });

  elements.viewerCanvas.addEventListener("pointerup", (event) => {
    dragging = false;
    elements.viewerCanvas.releasePointerCapture(event.pointerId);
  });

  elements.viewerCanvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    state.distance = Math.max(1.4, Math.min(9, state.distance * (1 + event.deltaY * 0.001)));
    drawViewer();
  }, { passive: false });

  window.addEventListener("resize", drawViewer);
}

function showError(error) {
  console.error(error);
  elements.summary.textContent = error.message;
}

function boot() {
  renderer = makeRenderer(elements.viewerCanvas);
  bindEvents();
  loadFiles().catch(showError);
}

boot();

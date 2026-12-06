<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'

import PdfViewer from './components/PdfViewer.vue'
import DocumentTabPicker from './components/DocumentTabPicker.vue'
import TreeNode from './components/TreeNode.vue'
import LockScreen from './components/LockScreen.vue'
import { createBlurLock } from './blur-lock.js'
import {
  closeDocumentTab,
  closeDocumentTabs,
  moveDocumentTab,
  openDocumentTab,
  refreshDocumentTabs,
} from './tabs.js'
import {
  FAVORITES_STORAGE_KEY,
  parsePersistedFavorites,
  resolveFavoriteFiles,
  serializeFavorites,
  toggleFavoritePath,
} from './favorites.js'
import {
  clampSidebarWidth,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from './sidebar.js'
import {
  parsePersistedTabs,
  serializeDocumentTabs,
  TABS_STORAGE_KEY,
} from './tab-persistence.js'
import {
  collectDirectoryPaths,
  parsePersistedCollapsedDirectoryPaths,
  reconcileCollapsedDirectoryPaths,
  serializeCollapsedDirectoryPaths,
  setDirectoryExpanded,
  TREE_EXPANSION_STORAGE_KEY,
} from './tree-expansion.js'
import {
  clampTabContextMenuPosition,
  getNextMenuItemIndex,
  getTabCloseAvailability,
} from './tab-context-menu.js'
import { isFocusModeShortcut, resolveDocumentTitle } from './focus-mode.js'
import { createWorkspaceStorageKey } from './workspace-storage.js'
import { I18N_KEY, useI18n } from './i18n.js'
import { DEFAULT_LANGUAGE, isSupportedLanguage } from '../shared/localization.js'

const i18n = useI18n()
provide(I18N_KEY, i18n)
const { t, language } = i18n

const tree = ref([])
const rootName = ref('')
const displayRootName = computed(() => rootName.value || t('Local PDFs'))
const totalCount = ref(0)
const workspaceId = ref('')
const openTabs = ref([])
// Keep the viewer DOM in a stable order so dragging a tab does not reset its scroll position.
const readerTabs = computed(() => [...openTabs.value].sort((first, second) => {
  if (first.path < second.path) return -1
  if (first.path > second.path) return 1
  return 0
}))
const activeTabPath = ref('')
const visitedTabPaths = ref(new Set())
const tabScrollPositions = ref(new Map())
const tabScrollAnchors = ref(new Map())
const favoritePaths = ref([])
const loading = ref(true)
const errorMessage = ref('')
const sidebarOpen = ref(false)
const sidebarCollapsed = ref(false)
const sidebarWidth = ref(SIDEBAR_DEFAULT_WIDTH)
const resizingSidebar = ref(false)
const viewportWidth = ref(0)
const treeInitialized = ref(false)
const emptyReaderElement = ref(null)
const mobileSidebarTrigger = ref(null)
const mobileSidebarCloseButton = ref(null)
const readerPanelsElement = ref(null)
const tabContextMenuElement = ref(null)
const tabContextMenu = ref(null)
const draggedTabPath = ref('')
const tabDropTarget = ref(null)
const tabButtonElements = new Map()
const viewerElements = new Map()
const collapsedDirectoryPaths = ref(new Set())
const readingMode = ref(false)
const focusMode = ref(false)
const configReady = ref(false)
const configLoading = ref(true)
const configError = ref('')
const screenLocked = ref(false)
const passwordRequired = ref(true)
const unlockPending = ref(false)
const unlockError = ref('')
const screenBlocked = computed(() => !configReady.value || screenLocked.value)
let blurLock = null

let treeRequestGeneration = 0
let resizePointerMoveHandler = null
let restoredTabs = null
let persistTimer = null
let workspaceStateRestored = false

const SIDEBAR_COLLAPSED_STORAGE_KEY = 'pdf-local-preview.sidebar-collapsed'
const SIDEBAR_WIDTH_STORAGE_KEY = 'pdf-local-preview.sidebar-width'
const READING_MODE_STORAGE_KEY = 'pdf-local-preview.reading-mode'
const FOCUS_MODE_STORAGE_KEY = 'pdf-local-preview.focus-mode'

async function loadLockConfig() {
  configLoading.value = true
  configError.value = ''
  try {
    const response = await fetch('/api/config', { cache: 'no-store' })
    const config = await response.json()
    if (!response.ok) throw new Error(t('Unable to load local settings. Make sure the server is running and try again.'))
    const configuredLanguage = Object.hasOwn(config, 'language') ? config.language : DEFAULT_LANGUAGE
    if (typeof config.blurLockScreen !== 'boolean' || typeof config.hasLockPassword !== 'boolean' || !config.workspaceId || !isSupportedLanguage(configuredLanguage)) {
      throw new Error(t('Local settings are invalid. Restart the server and try again.'))
    }
    if (!blurLock) return
    language.value = configuredLanguage
    passwordRequired.value = config.hasLockPassword
    blurLock.configure({ enabled: config.blurLockScreen, workspaceId: config.workspaceId })
    // Restore the sidebar before revealing the shell, even if the directory scan is slow.
    workspaceId.value = String(config.workspaceId)
    restoreSidebarState()
    configReady.value = true
    if (!treeInitialized.value) await loadTree()
  } catch (error) {
    configError.value = error.message || t('Unable to connect to the local server. Make sure it is running and try again.')
  } finally {
    configLoading.value = false
  }
}

async function unlockScreen(password) {
  if (unlockPending.value || !blurLock) return
  unlockPending.value = true
  unlockError.value = ''
  try {
    const unlocked = await blurLock.unlock(async () => {
      const response = await fetch('/api/unlock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
        cache: 'no-store',
      })
      const result = await response.json()
      if (!response.ok) throw new Error(response.status === 401 ? t('Unable to continue. Please try again.') : t('Unable to connect to the local server. Please try again later.'))
      return result.unlocked === true
    })
    if (!unlocked) unlockError.value = t('The operation was interrupted. Please try again.')
  } catch (error) {
    unlockError.value = error.message || t('Unable to connect to the local server. Please try again later.')
  } finally {
    unlockPending.value = false
  }
}

function getWorkspaceStorageKey(baseKey) {
  return createWorkspaceStorageKey(baseKey, workspaceId.value)
}

function readWorkspaceStorage(baseKey) {
  const storageKey = getWorkspaceStorageKey(baseKey)
  if (!storageKey) return null

  try {
    return localStorage.getItem(storageKey)
  } catch {
    // Storage may be disabled by the browser or privacy settings.
    return null
  }
}

function writeWorkspaceStorage(baseKey, value) {
  const storageKey = getWorkspaceStorageKey(baseKey)
  if (!storageKey) return

  try {
    localStorage.setItem(storageKey, value)
  } catch {
    // Storage may be disabled by the browser or privacy settings.
  }
}

const activeFile = computed(() => openTabs.value.find((tab) => tab.path === activeTabPath.value) || null)
const favoriteFiles = computed(() => resolveFavoriteFiles(favoritePaths.value, tree.value))
const sidebarToolbarLabel = computed(() => (
  t(totalCount.value === 1 ? '{count} PDF' : '{count} PDFs', { count: totalCount.value })
))
const sidebarMaxWidth = computed(() => (
  !viewportWidth.value
    ? SIDEBAR_DEFAULT_WIDTH
    : Math.max(SIDEBAR_MIN_WIDTH, Math.floor(viewportWidth.value * 0.5))
))
const canControlExpansion = computed(() => (
  !loading.value && tree.value.some((node) => node.type === 'directory')
))

function pdfUrl(file) {
  return `/api/pdf?path=${encodeURIComponent(file.path)}`
}

function clearDocumentModesWhenEmpty() {
  if (openTabs.value.length > 0) return

  const clearReadingMode = readingMode.value
  const clearFocusMode = focusMode.value
  readingMode.value = false
  focusMode.value = false

  // During initial restoration Vue may batch true -> false back to the initial
  // value and skip the watchers, so clear stale persisted flags explicitly.
  if (clearReadingMode) persistReadingMode()
  if (clearFocusMode) persistFocusMode()
}

async function loadTree() {
  const generation = ++treeRequestGeneration
  loading.value = true
  errorMessage.value = ''
  try {
    const response = await fetch('/api/tree', { cache: 'no-store' })
    const result = await response.json()
    if (generation !== treeRequestGeneration) return
    if (!response.ok) {
      throw new Error(result.error || t('Unable to load the PDF directory.'))
    }

    if (!workspaceStateRestored) {
      workspaceStateRestored = true
      restoreReadingMode()
      restoreFocusMode()
      restoreFavorites()
      restoreTreeExpansionState()
      restoreTabs()
    }

    tree.value = result.tree
    collapsedDirectoryPaths.value = reconcileCollapsedDirectoryPaths(
      collapsedDirectoryPaths.value,
      result.tree,
    )
    rootName.value = result.rootName
    totalCount.value = result.count

    const initialTabs = !treeInitialized.value && restoredTabs
      ? restoredTabs.tabs
      : openTabs.value
    const initialActivePath = !treeInitialized.value && restoredTabs
      ? restoredTabs.activePath
      : activeTabPath.value
    const initialScrollPositions = !treeInitialized.value && restoredTabs
      ? restoredTabs.scrollPositions
      : tabScrollPositions.value
    const initialScrollAnchors = !treeInitialized.value && restoredTabs
      ? restoredTabs.scrollAnchors
      : tabScrollAnchors.value
    const refreshed = refreshDocumentTabs(initialTabs, result.tree, initialActivePath)
    openTabs.value = refreshed.tabs
    activeTabPath.value = refreshed.activePath
    clearDocumentModesWhenEmpty()
    const refreshedPaths = new Set(refreshed.tabs.map((tab) => tab.path))
    tabScrollPositions.value = new Map(
      [...initialScrollPositions].filter(([path]) => refreshedPaths.has(path)),
    )
    tabScrollAnchors.value = new Map(
      [...initialScrollAnchors].filter(([path]) => refreshedPaths.has(path)),
    )

    if (!treeInitialized.value) {
      treeInitialized.value = true
      restoredTabs = null
    }
  } catch (error) {
    if (generation === treeRequestGeneration) {
      errorMessage.value = error.message
    }
  } finally {
    if (generation === treeRequestGeneration) {
      loading.value = false
    }
  }
}

function getDocumentId(path) {
  return encodeURIComponent(path)
}

function setTabButton(path, element) {
  if (element) tabButtonElements.set(path, element)
  else tabButtonElements.delete(path)
}

function startTabDrag(event, path) {
  if (!event.dataTransfer || openTabs.value.length < 2) {
    event.preventDefault()
    return
  }
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-pdf-local-preview-tab', '1')
  closeTabContextMenu()
  draggedTabPath.value = path
}

function getTabDropTarget(event) {
  const tab = event.target.closest('.document-tab')
  if (!tab) {
    const lastTab = event.currentTarget.lastElementChild
    return lastTab ? { path: lastTab.dataset.tabPath, side: 'after' } : null
  }

  const { left, width } = tab.getBoundingClientRect()
  return {
    path: tab.dataset.tabPath,
    side: event.clientX < left + width / 2 ? 'before' : 'after',
  }
}

function handleTabDragOver(event) {
  if (!draggedTabPath.value) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
  const target = getTabDropTarget(event)
  if (target?.path === draggedTabPath.value) {
    tabDropTarget.value = null
  } else if (target?.path !== tabDropTarget.value?.path || target?.side !== tabDropTarget.value?.side) {
    tabDropTarget.value = target
  }
}

function handleTabDragLeave(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) tabDropTarget.value = null
}

function finishTabDrag() {
  draggedTabPath.value = ''
  tabDropTarget.value = null
}

function handleTabDrop(event) {
  if (!draggedTabPath.value) return
  event.preventDefault()
  const target = getTabDropTarget(event)
  if (target) {
    openTabs.value = moveDocumentTab(openTabs.value, draggedTabPath.value, target.path, target.side)
  }
  finishTabDrag()
}

function setViewer(path, instance) {
  if (instance) viewerElements.set(path, instance)
  else viewerElements.delete(path)
}

async function activateTab(path, focus = false) {
  captureActiveScrollPosition()
  activeTabPath.value = path
  await nextTick()
  const button = tabButtonElements.get(path)
  button?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  if (focus) button?.focus()
}

async function switchReadingTab(path) {
  if (!path || path === activeTabPath.value) return

  const shouldRestoreLandscape = readingMode.value
  if (shouldRestoreLandscape) {
    const activeViewer = viewerElements.get(activeTabPath.value)
    await activeViewer?.prepareForTabSwitch?.()
  }
  await activateTab(path)

  if (shouldRestoreLandscape) {
    const nextViewer = viewerElements.get(path)
    await nextViewer?.restoreLandscapeReading?.()
  }
}

async function selectFile(file) {
  const fromMobileSidebar = sidebarOpen.value
  openTabs.value = openDocumentTab(openTabs.value, file)
  sidebarOpen.value = false
  await activateTab(file.path, fromMobileSidebar)
}

function isFavorite(path) {
  return favoritePaths.value.includes(path)
}

function toggleFavorite(file) {
  if (!file?.path) return
  favoritePaths.value = toggleFavoritePath(favoritePaths.value, file.path)
}

function toggleContextTabFavorite() {
  const path = tabContextMenu.value?.path
  const file = openTabs.value.find((tab) => tab.path === path)
  if (!file) return
  toggleFavorite(file)
  closeTabContextMenu(true)
}

function favoriteParentPath(file) {
  const separatorIndex = file.path.lastIndexOf('/')
  return separatorIndex > 0 ? file.path.slice(0, separatorIndex) : displayRootName.value
}

async function applyTabState(nextState, restoreFocus = false) {
  const remainingPaths = new Set(nextState.tabs.map((tab) => tab.path))
  const closedPaths = openTabs.value
    .map((tab) => tab.path)
    .filter((path) => !remainingPaths.has(path))

  openTabs.value = nextState.tabs
  activeTabPath.value = nextState.activePath
  clearDocumentModesWhenEmpty()
  const nextScrollPositions = new Map(tabScrollPositions.value)
  const nextScrollAnchors = new Map(tabScrollAnchors.value)
  for (const path of closedPaths) {
    nextScrollPositions.delete(path)
    nextScrollAnchors.delete(path)
    viewerElements.delete(path)
  }
  tabScrollPositions.value = nextScrollPositions
  tabScrollAnchors.value = nextScrollAnchors
  await nextTick()

  const activeButton = tabButtonElements.get(activeTabPath.value)
  activeButton?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  if (restoreFocus) {
    if (activeButton) activeButton.focus()
    else emptyReaderElement.value?.focus()
  }
}

async function closeTab(path, restoreFocus = false) {
  captureActiveScrollPosition()
  await applyTabState(
    closeDocumentTab(openTabs.value, path, activeTabPath.value),
    restoreFocus,
  )
}

function canCloseTabs(scope) {
  if (!tabContextMenu.value) return false
  return getTabCloseAvailability(openTabs.value, tabContextMenu.value.path)[scope] === true
}

function closeTabContextMenu(restoreFocus = false) {
  const path = tabContextMenu.value?.path
  tabContextMenu.value = null
  if (restoreFocus === true && path) {
    nextTick(() => tabButtonElements.get(path)?.focus())
  }
}

async function openTabContextMenu(event, path) {
  event.preventDefault()
  const button = tabButtonElements.get(path)
  const buttonRect = button?.getBoundingClientRect()
  const openedFromKeyboard = event.clientX === 0 && event.clientY === 0
  tabContextMenu.value = {
    path,
    x: openedFromKeyboard ? buttonRect?.left || 8 : event.clientX,
    y: openedFromKeyboard ? buttonRect?.bottom || 8 : event.clientY,
  }
  await nextTick()

  const menu = tabContextMenuElement.value
  if (!menu || tabContextMenu.value?.path !== path) return
  const position = clampTabContextMenuPosition(
    tabContextMenu.value,
    { width: menu.offsetWidth, height: menu.offsetHeight },
    { width: window.innerWidth, height: window.innerHeight },
  )
  tabContextMenu.value = {
    path,
    ...position,
  }
  menu.querySelector('button:not(:disabled)')?.focus()
}

async function closeTabsFromContext(scope) {
  if (!tabContextMenu.value || !canCloseTabs(scope)) return
  captureActiveScrollPosition()
  const nextState = closeDocumentTabs(
    openTabs.value,
    tabContextMenu.value.path,
    activeTabPath.value,
    scope,
  )
  closeTabContextMenu()
  await applyTabState(nextState, true)
}

function handleContextMenuKeydown(event) {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeTabContextMenu(true)
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return

  event.preventDefault()
  const items = [...tabContextMenuElement.value.querySelectorAll('button:not(:disabled)')]
  if (!items.length) return
  const currentIndex = items.indexOf(document.activeElement)
  const nextIndex = getNextMenuItemIndex(currentIndex, items.length, event.key)
  items[nextIndex].focus()
}

function handleGlobalPointerDown(event) {
  if (tabContextMenu.value && !tabContextMenuElement.value?.contains(event.target)) {
    closeTabContextMenu()
  }
}

function setAllExpanded(expanded) {
  if (!canControlExpansion.value) return
  collapsedDirectoryPaths.value = expanded ? new Set() : collectDirectoryPaths(tree.value)
}

function setFileDirectoryExpansion({ path, expanded }) {
  collapsedDirectoryPaths.value = setDirectoryExpanded(
    collapsedDirectoryPaths.value,
    path,
    expanded,
  )
}

function isMobileViewport() {
  return window.matchMedia('(max-width: 760px)').matches
}

function persistSidebarState() {
  writeWorkspaceStorage(SIDEBAR_COLLAPSED_STORAGE_KEY, String(sidebarCollapsed.value))
  writeWorkspaceStorage(SIDEBAR_WIDTH_STORAGE_KEY, String(sidebarWidth.value))
}

function setSidebarWidth(width) {
  sidebarWidth.value = clampSidebarWidth(width, window.innerWidth)
}

function stopSidebarResize() {
  if (!resizingSidebar.value) return
  resizingSidebar.value = false
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
  if (resizePointerMoveHandler) window.removeEventListener('pointermove', resizePointerMoveHandler)
  window.removeEventListener('pointerup', stopSidebarResize)
  window.removeEventListener('pointercancel', stopSidebarResize)
  window.removeEventListener('blur', stopSidebarResize)
  resizePointerMoveHandler = null
  persistSidebarState()
}

function startSidebarResize(event) {
  if (isMobileViewport() || sidebarCollapsed.value || event.button !== 0) return

  event.preventDefault()
  resizingSidebar.value = true
  document.body.style.cursor = 'col-resize'
  document.body.style.userSelect = 'none'
  resizePointerMoveHandler = (moveEvent) => {
    moveEvent.preventDefault()
    setSidebarWidth(moveEvent.clientX)
  }
  window.addEventListener('pointermove', resizePointerMoveHandler)
  window.addEventListener('pointerup', stopSidebarResize)
  window.addEventListener('pointercancel', stopSidebarResize)
  window.addEventListener('blur', stopSidebarResize)
}

function handleSidebarResizeKeydown(event) {
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    setSidebarWidth(sidebarWidth.value - 16)
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    setSidebarWidth(sidebarWidth.value + 16)
  } else if (event.key === 'Home') {
    event.preventDefault()
    setSidebarWidth(SIDEBAR_MIN_WIDTH)
  } else if (event.key === 'End') {
    event.preventDefault()
    setSidebarWidth(window.innerWidth)
  } else {
    return
  }

  persistSidebarState()
}

async function openMobileSidebar() {
  sidebarOpen.value = true
  await nextTick()
  mobileSidebarCloseButton.value?.focus({ preventScroll: true })
}

function closeMobileSidebar() {
  sidebarOpen.value = false
  mobileSidebarTrigger.value?.focus({ preventScroll: true })
}

function toggleSidebarCollapsed() {
  stopSidebarResize()
  sidebarCollapsed.value = !sidebarCollapsed.value
  persistSidebarState()
}

function toggleReadingMode() {
  readingMode.value = !readingMode.value
  if (readingMode.value) {
    sidebarOpen.value = false
    stopSidebarResize()
  }
}

async function setFocusMode(enabled) {
  if (enabled && !activeTabPath.value) return

  captureActiveScrollPosition()
  focusMode.value = enabled
  if (enabled) {
    closeTabContextMenu()
    sidebarOpen.value = false
    stopSidebarResize()
  }

  await nextTick()
  const activeViewer = viewerElements.get(activeTabPath.value)
  activeViewer?.restoreReadingPosition?.()
  captureActiveScrollPosition()
}

function toggleFocusMode() {
  void setFocusMode(!focusMode.value)
}

function restoreReadingMode() {
  readingMode.value = readWorkspaceStorage(READING_MODE_STORAGE_KEY) === 'true'
}

function persistReadingMode() {
  writeWorkspaceStorage(READING_MODE_STORAGE_KEY, String(readingMode.value))
}

function restoreFocusMode() {
  focusMode.value = readWorkspaceStorage(FOCUS_MODE_STORAGE_KEY) === 'true'
}

function persistFocusMode() {
  writeWorkspaceStorage(FOCUS_MODE_STORAGE_KEY, String(focusMode.value))
}

function handleGlobalKeydown(event) {
  if (screenBlocked.value) return
  if (event.key === 'Escape' && tabContextMenu.value) {
    event.preventDefault()
    closeTabContextMenu(true)
    return
  }
  if (event.key === 'Escape' && sidebarOpen.value) {
    event.preventDefault()
    closeMobileSidebar()
    return
  }
  const targetTagName = String(event.target?.tagName || '').toUpperCase()
  const isEditing = event.target?.isContentEditable
    || ['INPUT', 'TEXTAREA', 'SELECT'].includes(targetTagName)
  if (!isEditing && isFocusModeShortcut(event)) {
    event.preventDefault()
    toggleFocusMode()
    return
  }
  if (event.key === 'Escape' && focusMode.value) {
    event.preventDefault()
    void setFocusMode(false)
    return
  }
  if (event.key === 'Escape' && readingMode.value) {
    readingMode.value = false
  }
}

function restoreSidebarState() {
  if (isMobileViewport()) return

  sidebarCollapsed.value = readWorkspaceStorage(SIDEBAR_COLLAPSED_STORAGE_KEY) === 'true'
  const storedWidth = readWorkspaceStorage(SIDEBAR_WIDTH_STORAGE_KEY)
  if (storedWidth) setSidebarWidth(storedWidth)
}

function handleViewportResize() {
  closeTabContextMenu()
  viewportWidth.value = window.innerWidth
  if (isMobileViewport()) return
  sidebarOpen.value = false
  setSidebarWidth(sidebarWidth.value)
}

function handleTabKeydown(event, index, path) {
  const lastIndex = openTabs.value.length - 1
  let nextIndex = null

  if (event.key === 'ArrowRight') nextIndex = index === lastIndex ? 0 : index + 1
  else if (event.key === 'ArrowLeft') nextIndex = index === 0 ? lastIndex : index - 1
  else if (event.key === 'Home') nextIndex = 0
  else if (event.key === 'End') nextIndex = lastIndex
  else if (event.key === 'Delete') {
    event.preventDefault()
    closeTab(path, true)
    return
  } else {
    return
  }

  event.preventDefault()
  activateTab(openTabs.value[nextIndex].path, true)
}

function createRestoredTab(path) {
  return {
    type: 'file',
    name: path.split('/').pop() || path,
    path,
  }
}

function handleTabScroll(path, position) {
  const numericScrollTop = Number(position?.scrollTop ?? position)
  if (!Number.isFinite(numericScrollTop) || numericScrollTop < 0) return
  const normalizedScrollTop = Math.round(numericScrollTop * 1000) / 1000
  const pageNumber = Number(position?.scrollAnchor?.pageNumber)
  const offsetRatio = Number(position?.scrollAnchor?.offsetRatio)
  const scrollAnchor = Number.isInteger(pageNumber) && pageNumber > 0 && Number.isFinite(offsetRatio)
    ? { pageNumber, offsetRatio }
    : null
  const previousAnchor = tabScrollAnchors.value.get(path)
  const anchorUnchanged = (!scrollAnchor && !previousAnchor) || (
    scrollAnchor
    && previousAnchor?.pageNumber === scrollAnchor.pageNumber
    && previousAnchor?.offsetRatio === scrollAnchor.offsetRatio
  )
  if (tabScrollPositions.value.get(path) === normalizedScrollTop && anchorUnchanged) return

  const nextScrollPositions = new Map(tabScrollPositions.value)
  nextScrollPositions.set(path, normalizedScrollTop)
  tabScrollPositions.value = nextScrollPositions
  const nextScrollAnchors = new Map(tabScrollAnchors.value)
  if (scrollAnchor) nextScrollAnchors.set(path, scrollAnchor)
  else nextScrollAnchors.delete(path)
  tabScrollAnchors.value = nextScrollAnchors
  schedulePersistTabs()
}

function captureActiveScrollPosition() {
  if (!activeTabPath.value) return
  const viewer = viewerElements.get(activeTabPath.value)
  const position = viewer?.getReadingPosition?.() ?? viewer?.getScrollTop?.()
  if (position !== undefined) handleTabScroll(activeTabPath.value, position)
}

function persistTabs() {
  // A refresh during the initial scan must not overwrite the saved tabs with an empty list.
  if (!treeInitialized.value) return

  captureActiveScrollPosition()
  writeWorkspaceStorage(
    TABS_STORAGE_KEY,
    serializeDocumentTabs(
      openTabs.value,
      activeTabPath.value,
      tabScrollPositions.value,
      tabScrollAnchors.value,
    ),
  )
}

function schedulePersistTabs() {
  if (persistTimer !== null) return
  persistTimer = window.setTimeout(() => {
    persistTimer = null
    persistTabs()
  }, 150)
}

function restoreTabs() {
  const parsed = parsePersistedTabs(readWorkspaceStorage(TABS_STORAGE_KEY))
  if (!parsed) return

  restoredTabs = {
    tabs: parsed.paths.map(createRestoredTab),
    activePath: parsed.activePath,
    scrollPositions: parsed.scrollPositions,
    scrollAnchors: parsed.scrollAnchors,
  }
}

function restoreFavorites() {
  favoritePaths.value = parsePersistedFavorites(readWorkspaceStorage(FAVORITES_STORAGE_KEY))
}

function persistFavorites() {
  writeWorkspaceStorage(FAVORITES_STORAGE_KEY, serializeFavorites(favoritePaths.value))
}

function restoreTreeExpansionState() {
  collapsedDirectoryPaths.value = parsePersistedCollapsedDirectoryPaths(
    readWorkspaceStorage(TREE_EXPANSION_STORAGE_KEY),
  )
}

function persistTreeExpansionState() {
  writeWorkspaceStorage(
    TREE_EXPANSION_STORAGE_KEY,
    serializeCollapsedDirectoryPaths(collapsedDirectoryPaths.value),
  )
}

watch([activeFile, focusMode, screenBlocked, language], ([file, focused, blocked]) => {
  if (typeof document === 'undefined') return
  document.title = blocked ? '—' : resolveDocumentTitle(file?.name, focused, language.value)
}, { immediate: true })
watch(language, (value) => {
  if (typeof document === 'undefined') return
  document.documentElement.lang = value === 'zh' ? 'zh-CN' : 'en'
  const description = document.querySelector('meta[name="description"]')
  if (description) description.content = t('Read PDFs from the current directory in your browser.')
}, { immediate: true })
watch(screenBlocked, (blocked) => {
  if (!blocked) return
  closeTabContextMenu()
  sidebarOpen.value = false
  stopSidebarResize()
  unlockError.value = ''
})
watch(readingMode, persistReadingMode)
watch(focusMode, persistFocusMode)
watch(favoritePaths, persistFavorites, { deep: true })
watch(collapsedDirectoryPaths, persistTreeExpansionState)
// Restore tab labels immediately, but don't start PDF workers for background tabs
// until they have been visited in this session. Keep visited viewers mounted.
watch([openTabs, activeTabPath], ([tabs, activePath]) => {
  visitedTabPaths.value = new Set(tabs.filter(({ path }) => (
    path === activePath || visitedTabPaths.value.has(path)
  )).map(({ path }) => path))
})
watch([openTabs, activeTabPath, tabScrollPositions, tabScrollAnchors], schedulePersistTabs, { deep: true })

onMounted(() => {
  blurLock = createBlurLock({
    windowObject: window,
    documentObject: document,
    onChange: (locked) => { screenLocked.value = locked },
  })
  viewportWidth.value = window.innerWidth
  window.addEventListener('resize', handleViewportResize)
  window.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('pointerdown', handleGlobalPointerDown)
  window.addEventListener('blur', closeTabContextMenu)
  window.addEventListener('beforeunload', persistTabs)
  loadLockConfig()
})

onBeforeUnmount(() => {
  blurLock?.dispose()
  blurLock = null
  if (persistTimer !== null) window.clearTimeout(persistTimer)
  persistTimer = null
  stopSidebarResize()
  window.removeEventListener('resize', handleViewportResize)
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('pointerdown', handleGlobalPointerDown)
  window.removeEventListener('blur', closeTabContextMenu)
  window.removeEventListener('beforeunload', persistTabs)
})
</script>

<template>
  <div
    v-show="configReady"
    class="app-shell"
    :inert="screenBlocked"
    :aria-hidden="screenBlocked ? 'true' : undefined"
    :class="{
      'app-shell--locked': screenBlocked,
      'app-shell--reading-mode': readingMode,
      'app-shell--focus-mode': focusMode,
    }"
  >
    <div
      class="workspace"
      :class="{
        'workspace--sidebar-collapsed': sidebarCollapsed,
        'workspace--sidebar-resizing': resizingSidebar,
      }"
      :style="{ '--sidebar-width': `${sidebarWidth}px` }"
    >
      <button
        v-if="sidebarOpen"
        class="sidebar-scrim"
        type="button"
        :aria-label="t('Close file browser')"
        @click="closeMobileSidebar"
      />

      <aside
        id="pdf-sidebar"
        class="sidebar"
        :aria-label="t('File browser')"
        :class="{ 'sidebar--open': sidebarOpen, 'sidebar--collapsed': sidebarCollapsed }"
      >
        <div class="sidebar-toolbar">
          <div class="sidebar-toolbar-summary">
            <span class="sidebar-toolbar-title">{{ t('Files') }}</span>
            <span class="sidebar-toolbar-label" :title="sidebarToolbarLabel">{{ sidebarToolbarLabel }}</span>
          </div>
          <div class="sidebar-toolbar-actions">
            <div class="sidebar-expansion-actions" role="group" :aria-label="t('Expand or collapse navigation')">
              <button
                class="sidebar-tool-button"
                type="button"
                :disabled="!canControlExpansion"
                :title="t('Collapse all')"
                :aria-label="t('Collapse all')"
                @click="setAllExpanded(false)"
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="m6 4 4 4 4-4M6 16l4-4 4 4" />
                </svg>
              </button>
              <button
                class="sidebar-tool-button"
                type="button"
                :disabled="!canControlExpansion"
                :title="t('Expand all')"
                :aria-label="t('Expand all')"
                @click="setAllExpanded(true)"
              >
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="m6 8 4-4 4 4m-8 4 4 4 4-4" />
                </svg>
              </button>
            </div>
            <button class="sidebar-tool-button" type="button" :title="t('Rescan directory')" :aria-label="t('Rescan directory')" @click="loadTree">
              <svg :class="{ spinning: loading }" viewBox="0 0 20 20" aria-hidden="true">
                <path d="M16 8a6 6 0 1 0 0 4m0-8v4h-4" />
              </svg>
            </button>
            <button
              class="sidebar-tool-button sidebar-collapse-button"
              type="button"
              :title="t('Collapse file browser')"
              :aria-label="t('Collapse file browser')"
              :aria-expanded="!sidebarCollapsed"
              aria-controls="pdf-sidebar"
              @click="toggleSidebarCollapsed"
            >
              <svg viewBox="0 0 20 20" aria-hidden="true">
                <rect x="3" y="4" width="14" height="12" rx="2" />
                <path d="M7 4v12m6.5-8.5L11 10l2.5 2.5" />
              </svg>
            </button>
            <button
              ref="mobileSidebarCloseButton"
              class="sidebar-tool-button sidebar-close-button"
              type="button"
              :title="t('Close file browser')"
              :aria-label="t('Close file browser')"
              @click="closeMobileSidebar"
            >
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" /></svg>
            </button>
          </div>
        </div>

        <div class="tree-panel">
          <div v-if="loading" class="nav-state" aria-live="polite">
            <span class="state-spinner" />
            <span>{{ t("Scanning directory…") }}</span>
          </div>

          <div v-else-if="errorMessage" class="nav-state nav-state--error">
            <strong>{{ t("Unable to load directory") }}</strong>
            <span>{{ errorMessage }}</span>
            <button class="text-button" type="button" @click="loadTree">{{ t("Try again") }}</button>
          </div>

          <div v-else-if="tree.length === 0" class="nav-state">
            <svg class="empty-folder-icon" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            </svg>
            <strong>{{ t("No PDFs found") }}</strong>
            <span>{{ t("Add PDFs to this directory or its subfolders, then rescan.") }}</span>
          </div>

          <template v-else>
            <section v-if="favoriteFiles.length" class="favorites-section" :aria-label="t('Favorite shortcuts')">
              <div class="favorites-heading">
                <span>
                  <svg viewBox="0 0 20 20" aria-hidden="true">
                    <path d="m10 2.7 2.2 4.45 4.9.71-3.55 3.46.84 4.88L10 13.9 5.61 16.2l.84-4.88L2.9 7.86l4.9-.71z" />
                  </svg>
                  {{ t('Favorites') }}
                </span>
                <span>{{ favoriteFiles.length }}</span>
              </div>
              <ul class="favorites-list">
                <li v-for="file in favoriteFiles" :key="file.path" class="favorite-entry">
                  <button
                    class="favorite-open-button"
                    :class="{ 'favorite-open-button--selected': file.path === activeTabPath }"
                    type="button"
                    :title="file.path"
                    @click="selectFile(file)"
                  >
                    <span class="favorite-name">{{ file.name }}</span>
                    <span class="favorite-location">{{ favoriteParentPath(file) }}</span>
                  </button>
                  <button
                    class="favorite-remove-button"
                    type="button"
                    :title="t('Remove {name} from favorites', { name: file.name })"
                    :aria-label="t('Remove {name} from favorites', { name: file.name })"
                    @click="toggleFavorite(file)"
                  >
                    <svg viewBox="0 0 20 20" aria-hidden="true">
                      <path d="m10 2.7 2.2 4.45 4.9.71-3.55 3.46.84 4.88L10 13.9 5.61 16.2l.84-4.88L2.9 7.86l4.9-.71z" />
                    </svg>
                  </button>
                </li>
              </ul>
            </section>

            <ul class="tree-root" :aria-label="t('PDF file browser')">
              <TreeNode
                v-for="node in tree"
                :key="node.path"
                :node="node"
                :selected-path="activeTabPath"
                :collapsed-paths="collapsedDirectoryPaths"
                :favorite-paths="favoritePaths"
                @select="selectFile"
                @toggle-directory="setFileDirectoryExpansion"
                @toggle-favorite="toggleFavorite"
              />
            </ul>
          </template>
        </div>

        <div class="sidebar-footer">
          <span class="sidebar-footer-directory" :title="t('Current directory: {name}', { name: displayRootName })">
            {{ displayRootName }}
          </span>
          <span class="sidebar-footer-status">
            <span class="status-dot" aria-hidden="true" />
            {{ t("Server running") }}
          </span>
        </div>
      </aside>

      <div
        v-if="!sidebarCollapsed"
        class="sidebar-resizer"
        :class="{ 'sidebar-resizer--active': resizingSidebar }"
        role="separator"
        aria-orientation="vertical"
        :aria-label="t('Resize sidebar')"
        :aria-valuemin="SIDEBAR_MIN_WIDTH"
        :aria-valuenow="sidebarWidth"
        :aria-valuemax="sidebarMaxWidth"
        tabindex="0"
        @pointerdown="startSidebarResize"
        @keydown="handleSidebarResizeKeydown"
      />

      <main class="reader-stage">
        <button
          v-if="sidebarCollapsed"
          class="icon-button sidebar-expand-button"
          type="button"
          :title="t('Expand file browser')"
          :aria-label="t('Expand file browser')"
          :aria-expanded="!sidebarCollapsed"
          aria-controls="pdf-sidebar"
          @click="toggleSidebarCollapsed"
        >
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="m8 4 6 6-6 6" /></svg>
        </button>
        <section v-if="openTabs.length" class="reader-workspace" :aria-label="t('Open PDF documents')">
          <nav class="document-tabs" :aria-label="t('Document tabs')">
            <button
              ref="mobileSidebarTrigger"
              class="icon-button mobile-menu-button"
              type="button"
              :title="t('Open file browser')"
              :aria-label="t('Open file browser')"
              :aria-expanded="sidebarOpen"
              aria-controls="pdf-sidebar"
              @click="openMobileSidebar"
            >
              <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 5h14M3 10h14M3 15h14" /></svg>
            </button>
            <div
              class="document-tab-list"
              role="tablist"
              :aria-label="t('Open PDFs')"
              @dragover="handleTabDragOver"
              @dragleave="handleTabDragLeave"
              @drop="handleTabDrop"
            >
              <div
                v-for="(tab, index) in openTabs"
                :key="tab.path"
                class="document-tab"
                :class="{
                  'document-tab--active': tab.path === activeTabPath,
                  'document-tab--dragging': tab.path === draggedTabPath,
                  'document-tab--drop-before': tab.path === tabDropTarget?.path && tabDropTarget.side === 'before',
                  'document-tab--drop-after': tab.path === tabDropTarget?.path && tabDropTarget.side === 'after',
                }"
                :data-tab-path="tab.path"
                @contextmenu="openTabContextMenu($event, tab.path)"
              >
                <button
                  :id="`document-tab-${getDocumentId(tab.path)}`"
                  class="document-tab-main"
                  type="button"
                  role="tab"
                  aria-haspopup="menu"
                  :aria-selected="tab.path === activeTabPath"
                  :aria-controls="`document-panel-${getDocumentId(tab.path)}`"
                  :tabindex="tab.path === activeTabPath ? 0 : -1"
                  :title="tab.path"
                  :draggable="openTabs.length > 1"
                  :ref="(element) => setTabButton(tab.path, element)"
                  @click="activateTab(tab.path)"
                  @keydown="handleTabKeydown($event, index, tab.path)"
                  @dragstart="startTabDrag($event, tab.path)"
                  @dragend="finishTabDrag"
                >
                  <span class="document-tab-badge" aria-hidden="true">PDF</span>
                  <span class="document-tab-name">{{ tab.name }}</span>
                </button>
                <button
                  class="document-tab-close"
                  type="button"
                  :aria-label="t('Close {name}', { name: tab.name })"
                  :title="t('Close {name}', { name: tab.name })"
                  @click="closeTab(tab.path, true)"
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7" /></svg>
                </button>
              </div>
            </div>
            <DocumentTabPicker
              :tabs="openTabs"
              :active-path="activeTabPath"
              :disabled="readingMode || focusMode"
              @open="closeTabContextMenu"
              @select="activateTab($event, true)"
              @close="closeTab($event, openTabs.length === 1)"
            />
          </nav>

          <Teleport to="body">
            <div
              v-if="tabContextMenu"
              ref="tabContextMenuElement"
              class="tab-context-menu"
              role="menu"
              :aria-label="t('Tab actions')"
              :style="{ left: `${tabContextMenu.x}px`, top: `${tabContextMenu.y}px` }"
              @contextmenu.prevent
              @keydown="handleContextMenuKeydown"
            >
              <button role="menuitem" type="button" @click="toggleContextTabFavorite">
                {{ t(isFavorite(tabContextMenu.path) ? 'Remove from favorites' : 'Add to favorites') }}
              </button>
              <span class="tab-context-menu-separator" role="separator" />
              <button role="menuitem" type="button" :disabled="!canCloseTabs('left')" @click="closeTabsFromContext('left')">
                {{ t('Close tabs to the left') }}
              </button>
              <button role="menuitem" type="button" :disabled="!canCloseTabs('right')" @click="closeTabsFromContext('right')">
                {{ t('Close tabs to the right') }}
              </button>
              <button role="menuitem" type="button" :disabled="!canCloseTabs('others')" @click="closeTabsFromContext('others')">
                {{ t('Close other tabs') }}
              </button>
              <span class="tab-context-menu-separator" role="separator" />
              <button role="menuitem" type="button" @click="closeTabsFromContext('all')">
                {{ t('Close all tabs') }}
              </button>
            </div>
          </Teleport>

          <div ref="readerPanelsElement" class="reader-panels">
            <div
              v-for="tab in readerTabs"
              v-show="tab.path === activeTabPath"
              :id="`document-panel-${getDocumentId(tab.path)}`"
              :key="tab.path"
              class="reader-panel"
              role="tabpanel"
              :aria-labelledby="`document-tab-${getDocumentId(tab.path)}`"
            >
              <PdfViewer
                v-if="visitedTabPaths.has(tab.path)"
                :ref="(instance) => setViewer(tab.path, instance)"
                :src="pdfUrl(tab)"
                :file-name="tab.name"
                :fullscreen-target="readerPanelsElement"
                :active="tab.path === activeTabPath"
                :reading-mode="readingMode"
                :focus-mode="focusMode"
                :suppress-resize-render="resizingSidebar"
                :initial-scroll-top="tabScrollPositions.get(tab.path) || 0"
                :initial-scroll-anchor="tabScrollAnchors.get(tab.path) || null"
                @toggle-reading-mode="toggleReadingMode"
                @toggle-focus-mode="toggleFocusMode"
                @scroll-change="handleTabScroll(tab.path, $event)"
              />
            </div>
            <DocumentTabPicker
              v-if="(focusMode || readingMode) && openTabs.length > 1"
              edge
              :tabs="openTabs"
              :active-path="activeTabPath"
              @select="switchReadingTab"
            />
          </div>
        </section>

        <div v-else ref="emptyReaderElement" class="reader-empty" tabindex="-1">
          <div class="empty-monogram" aria-hidden="true">PDF</div>
          <span class="section-kicker">{{ t("LOCAL READER") }}</span>
          <h2>{{ t("Ready for a document") }}</h2>
          <p>{{ t("Select a PDF from the sidebar to start reading.") }}</p>
          <button
            ref="mobileSidebarTrigger"
            class="text-button mobile-directory-button"
            type="button"
            :aria-expanded="sidebarOpen"
            aria-controls="pdf-sidebar"
            @click="openMobileSidebar"
          >
            {{ t("Open file browser") }}
          </button>
        </div>
      </main>
    </div>
  </div>
  <LockScreen
    v-if="screenBlocked"
    :ready="configReady"
    :loading="configLoading"
    :config-error="configError"
    :error="unlockError"
    :busy="unlockPending"
    :password-required="passwordRequired"
    @unlock="unlockScreen"
    @retry="loadLockConfig"
  />
</template>

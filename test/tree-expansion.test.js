import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createServer } from 'vite'

let vite

test.before(async () => {
  vite = await createServer({
    appType: 'custom',
    logLevel: 'silent',
    server: { middlewareMode: true },
  })
})

test.after(async () => {
  await vite?.close()
})

async function renderComponent(modulePath, props, language = 'en') {
  const { default: component } = await vite.ssrLoadModule(modulePath)
  const { createI18n, I18N_KEY } = await vite.ssrLoadModule('/src/i18n.js')
  const app = createSSRApp(component, props)
  app.provide(I18N_KEY, createI18n(language))
  const context = {}
  const html = await renderToString(app, context)
  return html + Object.values(context.teleports || {}).join('')
}

test('document tab picker exposes its count and an accessible collapsed trigger', async () => {
  const tabs = Array.from({ length: 16 }, (_, index) => ({
    path: `资料/文档${index + 1}.pdf`,
    name: `文档${index + 1}.pdf`,
  }))
  const html = await renderComponent('/src/components/DocumentTabPicker.vue', {
    tabs,
    activePath: tabs[8].path,
  })

  assert.match(html, /aria-label="View 16 open documents"/)
  assert.match(html, /aria-haspopup="dialog"/)
  assert.match(html, /aria-expanded="false"/)
  assert.match(html, /aria-controls="document-tab-picker-v-[\w-]+"/)
  assert.doesNotMatch(html, /role="dialog"/)
})

test('document tab picker can be disabled while the tab bar is hidden', async () => {
  const html = await renderComponent('/src/components/DocumentTabPicker.vue', {
    tabs: [{ path: '文档.pdf', name: '文档.pdf' }],
    activePath: '文档.pdf',
    disabled: true,
  })

  const trigger = html.match(/<button[^>]*>/)?.[0]
  assert.ok(trigger)
  assert.match(trigger, /disabled/)
  assert.match(trigger, /aria-expanded="false"/)
})

test('edge picker explicitly labels the document-switching action in both languages', async () => {
  const tabs = [
    { path: '题目/文档.pdf', name: '文档.pdf' },
    { path: '答案/文档.pdf', name: '文档.pdf' },
  ]
  for (const [language, label] of [['en', 'Switch document'], ['zh', '切换文档']]) {
    const html = await renderComponent('/src/components/DocumentTabPicker.vue', {
      tabs,
      activePath: tabs[0].path,
      edge: true,
    }, language)
    assert.match(html, /document-tab-picker--edge/)
    assert.match(html, new RegExp(`aria-label="${label}"`))
    assert.ok(html.includes(`>${label}</span>`))
    assert.doesNotMatch(html, />2<\/span>/)
    assert.doesNotMatch(html, /role="dialog"|focus-tab-switcher-button/)
  }
})

test('file tree mounts nested folders from controlled collapsed paths', async () => {
  const node = {
    type: 'directory',
    name: '一级目录',
    path: '一级目录',
    children: [{
      type: 'directory',
      name: '二级目录',
      path: '一级目录/二级目录',
      children: [{ type: 'file', name: '文档.pdf', path: '一级目录/二级目录/文档.pdf' }],
    }],
  }

  const expandedHtml = await renderComponent('/src/components/TreeNode.vue', { node })
  assert.match(expandedHtml, /二级目录/)

  const collapsedHtml = await renderComponent('/src/components/TreeNode.vue', {
    node,
    collapsedPaths: new Set(['一级目录']),
  })
  assert.match(collapsedHtml, /一级目录/)
  assert.doesNotMatch(collapsedHtml, /二级目录/)
})

test('file tree renders persisted collapsed paths without collapsing sibling branches', async () => {
  const node = {
    type: 'directory',
    name: '资料',
    path: '资料',
    children: [{
      type: 'directory',
      name: '真题',
      path: '资料/真题',
      children: [{ type: 'file', name: '试卷.pdf', path: '资料/真题/试卷.pdf' }],
    }, {
      type: 'directory',
      name: '答案',
      path: '资料/答案',
      children: [{ type: 'file', name: '答案.pdf', path: '资料/答案/答案.pdf' }],
    }],
  }

  const html = await renderComponent('/src/components/TreeNode.vue', {
    node,
    collapsedPaths: new Set(['资料/真题']),
  })

  assert.match(html, /真题/)
  assert.doesNotMatch(html, /试卷\.pdf/)
  assert.match(html, /答案\.pdf/)
})

test('app renders the sidebar collapse and resize controls', async () => {
  const html = await renderComponent('/src/App.vue', {})

  assert.match(html, /Collapse file browser/)
  assert.match(html, /Resize sidebar/)
  assert.match(html, /aria-valuemin="220"/)
})

test('file rows render an accessible favorite toggle without removing the file action', async () => {
  const file = { type: 'file', name: '文档.pdf', path: '资料/文档.pdf' }
  const html = await renderComponent('/src/components/TreeNode.vue', {
    node: file,
    favoritePaths: [file.path],
  })

  assert.match(html, /Remove 文档\.pdf from favorites/)
  assert.match(html, /aria-pressed="true"/)
  assert.match(html, />文档\.pdf</)
})

test('pdf viewer exposes the mobile landscape reading control', async () => {
  const html = await renderComponent('/src/components/PdfViewer.vue', {
    src: '/api/pdf?path=文档.pdf',
    fileName: '文档.pdf',
  })

  assert.match(html, /Enter landscape reading/)
  assert.match(html, /aria-pressed="false"/)

  const activeHtml = await renderComponent('/src/components/PdfViewer.vue', {
    src: '/api/pdf?path=文档.pdf',
    fileName: '文档.pdf',
    readingMode: true,
  })

  assert.match(activeHtml, /Exit landscape reading/)
  assert.match(activeHtml, /aria-pressed="true"/)
})

test('the edge picker appears for multiple tabs in either reading mode and preserves landscape when switching', async () => {
  const appSource = await readFile(new URL('../src/App.vue', import.meta.url), 'utf8')
  const viewerSource = (await readFile(new URL('../src/components/PdfViewer.vue', import.meta.url), 'utf8')).replaceAll('\r\n', '\n')

  assert.match(appSource, /const shouldRestoreLandscape = readingMode\.value/)
  assert.match(appSource, /nextViewer\?\.restoreLandscapeReading\?\./)
  assert.match(viewerSource, /restoreLandscapeReading: \(\) => enterLandscapeReading\(\{ fit: false \}\)/)
  assert.match(viewerSource, /if \(props\.readingMode\) void enterLandscapeReading\(\{ fit: false \}\)/)
  assert.match(appSource, /ref="readerPanelsElement" class="reader-panels"/)
  assert.match(appSource, /:fullscreen-target="readerPanelsElement"/)
  const readerPanels = appSource.match(/<div ref="readerPanelsElement"[\s\S]*?<\/section>/)?.[0]
  assert.ok(readerPanels)
  assert.match(readerPanels, /<DocumentTabPicker\s+v-if="\(focusMode \|\| readingMode\) && openTabs.length > 1"\s+edge[\s\S]*?@select="switchReadingTab"/)
  assert.match(viewerSource, /prepareForTabSwitch: \(\) => leaveLandscapeReading\(\{ preserveFullscreen: true \}\)/)
  assert.match(viewerSource, /if \(document\.fullscreenElement !== fullscreenElement\)/)
})

test('landscape entry reuses one transition when the click and reading-mode watcher overlap', async () => {
  const viewerSource = (await readFile(new URL('../src/components/PdfViewer.vue', import.meta.url), 'utf8')).replaceAll('\r\n', '\n')

  assert.match(viewerSource, /let landscapeEnterPromise = null/)
  assert.match(viewerSource, /if \(landscapeEnterPromise\) return landscapeEnterPromise/)
  assert.match(viewerSource, /const transition = enterLandscapeReadingInternal\(options\)/)
  assert.match(viewerSource, /landscapeEnterPromise = null\n  landscapeAttempt \+= 1/)
})

test('tab-switch fullscreen preservation only tracks a pending landscape transition', async () => {
  const viewerSource = (await readFile(new URL('../src/components/PdfViewer.vue', import.meta.url), 'utf8')).replaceAll('\r\n', '\n')

  assert.match(viewerSource, /const hadPendingLandscapeRequest = Boolean\(landscapeEnterPromise\)/)
  assert.match(viewerSource, /if \(preserveFullscreen && hadPendingLandscapeRequest\) \{\n    preservedFullscreenAttempts\.add\(cancelledAttempt\)/)
})

test('pdf viewer exposes the non-destructive focus mode control', async () => {
  const html = await renderComponent('/src/components/PdfViewer.vue', {
    src: '/api/pdf?path=文档.pdf',
    fileName: '文档.pdf',
  })

  assert.match(html, /Enter focus mode/)
  assert.match(html, /Ctrl\+Shift\+F/)

  const focusHtml = await renderComponent('/src/components/PdfViewer.vue', {
    src: '/api/pdf?path=文档.pdf',
    fileName: '文档.pdf',
    focusMode: true,
  })

  assert.match(focusHtml, /class="focus-mode-exit-button"/)
  assert.match(focusHtml, /aria-label="Exit focus mode"/)
  const focusExitOpeningTag = focusHtml.match(/<button class="focus-mode-exit-button"[^>]*>/)?.[0]
  assert.ok(focusExitOpeningTag)
  assert.doesNotMatch(focusExitOpeningTag, /aria-hidden="true"/)
  assert.doesNotMatch(focusExitOpeningTag, /tabindex="-1"/)
})

test('reader does not render an empty settings menu', async () => {
  for (const language of ['en', 'zh']) {
    const html = await renderComponent('/src/App.vue', {}, language)
    assert.doesNotMatch(html, /app-settings|pdf-reader-settings|Open reader settings|打开阅读设置/)
  }
})

test('Chinese reader renders localized sidebar and empty states without a language control', async () => {
  const html = await renderComponent('/src/App.vue', {}, 'zh')
  assert.match(html, /<aside id="pdf-sidebar" aria-label="文件目录"/)
  assert.match(html, /class="sidebar-toolbar-label" title="0 份 PDF">0 份 PDF<\/span>/)
  assert.doesNotMatch(html, /aria-label="PDF 文档目录"/)
  assert.match(html, /aria-label="收起所有层级"/)
  assert.match(html, /等待一份文档/)
  assert.match(html, /正在整理目录/)
  assert.doesNotMatch(html, /File browser|Ready for a document/)
  assert.doesNotMatch(html, /<select|language-select|language-switch/)
})

test('Chinese document controls and accessible labels preserve file names', async () => {
  const file = { type: 'file', name: '文档.pdf', path: '资料/文档.pdf' }
  const viewer = await renderComponent('/src/components/PdfViewer.vue', { src: '/api/pdf?path=fixture.pdf', fileName: file.name }, 'zh')
  assert.match(viewer, /aria-label="正在阅读 文档.pdf"/)
  assert.match(viewer, /aria-label="翻页工具"/)
  assert.match(viewer, /title="下一页"/)
  assert.match(viewer, /aria-label="进入专注模式"/)
  assert.match(viewer, /正在打开文档/)

  const tree = await renderComponent('/src/components/TreeNode.vue', { node: file, favoritePaths: [file.path] }, 'zh')
  assert.match(tree, /aria-label="取消收藏 文档.pdf"/)
  assert.match(tree, />文档.pdf</)

  const picker = await renderComponent('/src/components/DocumentTabPicker.vue', { tabs: [file] }, 'zh')
  assert.match(picker, /aria-label="查看 1 个已打开文档"/)
})

test('lock-screen calendar and connection states follow the configured language', async () => {
  const props = { ready: false, configError: 'offline', loading: false }
  const chinese = await renderComponent('/src/components/LockScreen.vue', props, 'zh')
  assert.match(chinese, /aria-label="日期与时间"/)
  assert.match(chinese, /aria-label="本月日历"/)
  assert.match(chinese, /<span>一<\/span>/)
  assert.match(chinese, /暂时无法连接，请重试。/)
  assert.match(chinese, />重试</)
  assert.doesNotMatch(chinese, /Monthly calendar|Mon|Retry/)

  const english = await renderComponent('/src/components/LockScreen.vue', props)
  assert.match(english, /aria-label="Monthly calendar"/)
  assert.match(english, /<span>Mon<\/span>/)
  assert.match(english, />Retry</)
})
